import assert from 'assert'
import mqtt from 'mqtt'
import WPubsubClient from '../src/WPubsubClient.mjs'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    guardPm,
    getTmpDir,
    cleanDir,
    captureLog,
    spyMqttConnect,
    captureBroker,
    capturePersistence,
    waitEvent,
    startServer
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): opt.handleMessage(處理函數了結且成功後才向broker確認), 對應規則帳本R-HANDLE-01
//規格條號(H-01~H-10)標於各案標題; 案號T-HM-01~13
//
//判定法: 「已確認」以broker之ack事件(收到PUBACK、PUBCOMP且清除持久化之排隊訊息後派發)為準;
//「未確認」以斷線後以同clientId再連而broker重送, 或持久化之排隊訊息數為準; 以事件與閘門同步, 不以固定延時同步
describe('api-handle-msg', function() {

    this.timeout(120000)

    let port = 8783 //各測試檔須使用不同port
    let host = '127.0.0.1'
    let dir = getTmpDir('api-handle-msg')
    let token = 'token-for-handle'
    let url = 'mqtt://127.0.0.1'

    let msgBadFun = 'invalid opt.handleMessage: must be a function'
    let msgNeedId = 'invalid opt.handleMessage: must be used with opt.clientId'
    let msgComu = 'invalid opt.handleMessage: must not be given to WPubsubClientComu'
    let msgBadId = 'invalid opt.clientId: must be a non-empty string without +, # or / of at most 65523 bytes'

    let servers = []
    let clients = []
    let raws = []
    let gates = []
    let capP = null
    let unhandled = []
    let onUnhandled = (err) => {
        unhandled.push(err)
    }

    //capPCount, broker持久化中某clientId之離線排隊訊息數
    let capPCount = (id) => capP.countOutgoing(id)

    //newServer, 以獨立之storage子夾啟動server(同名即沿用同一storage, 供重啟), 回傳{ wps, events, errors, broker, acks, waitAcks }
    //acks為broker已處理確認之紀錄(ack事件: 收到PUBACK或PUBCOMP且清除持久化之排隊訊息後派發)
    let newServer = async(name) => {
        let capB = captureBroker()
        let srv = null
        try {
            srv = await startServer({ port, host, storage: `${dir}/${name}`, tokens: [token] })
            await capB.ready()
        }
        finally {
            capB.restore()
        }
        let broker = capB.get()
        let acks = []
        let waiters = []
        broker.on('ack', (packet, client) => {
            acks.push({ id: client.id, payload: packet && packet.payload ? packet.payload.toString() : '' })
            waiters = waiters.filter((w) => {
                if (acks.filter((a) => a.id === w.id).length >= w.n) {
                    w.resolve()
                    return false
                }
                return true
            })
        })
        let waitAcks = (id, n) => {
            if (acks.filter((a) => a.id === id).length >= n) {
                return Promise.resolve()
            }
            return guardPm(new Promise((resolve) => {
                waiters.push({ id, n, resolve })
            }), 15000, `broker收到${id}之第${n}個確認`)
        }
        let x = { ...srv, broker, acks, waitAcks, bCleared: false }
        servers.push(x)
        return x
    }

    //stopServer, 結束server(冪等)
    let stopServer = async(x) => {
        if (x.bCleared) {
            return
        }
        x.bCleared = true
        await guardPm(x.wps.clear(), 15000, 'server之clear')
    }

    //makeGate, 閘門: 由測試決定何時了結
    let makeGate = () => {
        let resolve = null
        let reject = null
        let pm = new Promise((_resolve, _reject) => {
            resolve = _resolve
            reject = _reject
        })
        let g = { pm, resolve, reject }
        gates.push(g)
        return g
    }

    //makeRecorder, 記錄處理函數之各次呼叫; behave(arg, n)決定第n次呼叫之回傳(未給即同步回傳undefined)
    let makeRecorder = (behave) => {
        let calls = []
        let waiters = []
        let check = () => {
            waiters = waiters.filter((w) => {
                if (w.ok()) {
                    w.resolve()
                    return false
                }
                return true
            })
        }
        let handler = (arg) => {
            let n = calls.push(arg)
            check()
            return behave ? behave(arg, n) : undefined
        }
        let wait = (ok, desc) => {
            if (ok()) {
                return Promise.resolve()
            }
            return guardPm(new Promise((resolve) => {
                waiters.push({ ok, resolve })
            }), 15000, desc)
        }
        return {
            handler,
            calls,
            waitCalls: (n) => wait(() => calls.length >= n, `處理函數呼叫達${n}次`),
            waitMsg: (m, n = 1) => wait(() => calls.filter((c) => c.message === m).length >= n, `處理函數收到${m}達${n}次`),
        }
    }

    //newClient, 建立WPubsubClient並記錄事件與error, 等connect; 回傳{ c, evs, errors, msgs, mc(其內之mqtt.js用戶端) }
    let newClient = async(id, handler, extra = {}) => {
        let origConnect = mqtt.MqttClient.prototype.connect
        let mc = null
        mqtt.MqttClient.prototype.connect = function(...args) {
            mc = this
            return origConnect.apply(this, args)
        }
        let c = null
        try {
            c = new WPubsubClient({ url, port, token, clientId: id, timeReconnect: 200, ...(handler ? { handleMessage: handler } : {}), ...extra })
        }
        finally {
            mqtt.MqttClient.prototype.connect = origConnect
        }
        clients.push(c)
        let evs = []
        for (let n of ['connect', 'reconnect', 'offline', 'close', 'end']) {
            c.on(n, () => evs.push(n))
        }
        let errors = []
        if (extra.noErrorListener !== true) {
            c.on('error', (err) => {
                evs.push('error')
                errors.push(err)
            })
        }
        let msgs = []
        c.on('message', (m) => msgs.push(m))
        await waitEvent(c, 'connect', { ms: 15000, desc: `${id}之connect` })
        return { c, evs, errors, msgs, mc }
    }

    //newPub, 建立發布端並等connect; 同一案內建第2個者須給不同clientId(同id者互踢)
    let newPub = async(id = 'h-pub') => {
        let p = await newClient(id, null)
        return (topic, msg, qos = 1) => guardPm(p.c.publish(topic, msg, qos), 10000, `發布${topic}`)
    }

    //newRawPub, 以mqtt.js直接發布任意位元組(不經本套件之封裝)
    let newRawPub = async() => {
        let r = mqtt.connect(`${url}:${port}`, { username: token, password: '', clientId: 'h-raw', reconnectPeriod: 0 })
        raws.push(r)
        await waitEvent(r, 'connect', { ms: 15000, desc: 'raw之connect' })
        return (topic, payload, qos = 1) => guardPm(new Promise((resolve, reject) => {
            r.publish(topic, payload, { qos }, (err) => {
                if (err) {
                    return reject(err)
                }
                resolve()
            })
        }), 10000, `raw發布${topic}`)
    }

    //keep, 先掛上接住器, 使前步失敗而未被await之等待不成為unhandledRejection; 回傳原promise, 仍以await驗其成敗
    let keep = (pm) => {
        pm.catch(() => {})
        return pm
    }

    //closeAndWaitOut, 結束client並等server之client-out(broker已處理完該連線之封包)
    let closeAndWaitOut = async(srv, x, id) => {
        let pOut = keep(waitEvent(srv.wps, 'client-out', { pred: (v) => v === id, ms: 15000, desc: `${id}之client-out` }))
        await guardPm(x.c.clear(), 8000, `${id}之clear`)
        await pOut
    }

    //waitData, 等到mqtt.js用戶端之stream累計收到之位元組符合pred(須於觸發前掛上; 累計以免封包跨資料區塊), 回傳後再讓一輪事件迴圈使已收到之封包被處理
    let waitData = (x, pred, desc) => {
        let stream = x.mc.stream
        let parts = []
        return keep(guardPm(new Promise((resolve) => {
            let h = (buf) => {
                parts.push(buf)
                if (pred(Buffer.concat(parts))) {
                    stream.off('data', h)
                    resolve()
                }
            }
            stream.on('data', h)
        }), 10000, desc).then(() => new Promise((resolve) => setImmediate(resolve))))
    }

    //barrier, 計時器屏障: Node之計時器依到期時間與建立順序觸發, 故先前所建且不長於ms之計時器必先觸發(用於斷言「其後沒有再斷線」)
    let barrier = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

    before(function() {
        cleanDir(dir)
        capP = capturePersistence()
        process.on('unhandledRejection', onUnhandled)
    })

    beforeEach(function() {
        unhandled.length = 0
    })

    afterEach(async function() {
        for (let r of raws.splice(0)) {
            r.end(true)
        }
        for (let c of clients.splice(0)) {
            try {
                await guardPm(c.clear(), 8000, 'clear')
            }
            catch (err) {
                //僅收尾: clear()不返回之行為由T-HM-12各案斷言
            }
        }
        for (let g of gates.splice(0)) {
            g.resolve()
        }
        for (let x of servers.splice(0)) {
            await stopServer(x)
        }
        assert.strict.deepStrictEqual(unhandled, [], '不得有unhandledRejection')
    })

    after(function() {
        process.off('unhandledRejection', onUnhandled)
        capP.restore()
        cleanDir(dir)
    })

    it('T-HM-01(H-01): 非函數與讀取拋錯即同步拒絕建構且不連線; undefined與null為未給; async與bound函數可建構', async function() {
        let bad = ['', 'x', 0, 1, true, false, 1n, Symbol('x'), {}, [], new (class A {})(), Promise.resolve(1)]
        let spy = spyMqttConnect()
        try {
            for (let v of bad) {
                assert.throws(
                    () => new WPubsubClient({ url, port, token, clientId: 'h-01', handleMessage: v }),
                    (err) => err instanceof Error && err.message === msgBadFun,
                    `值=${String(typeof v)}`,
                )
            }
            let o = { url, port, token, clientId: 'h-01' }
            Object.defineProperty(o, 'handleMessage', {
                enumerable: true,
                get() {
                    throw new Error('boom-accessor')
                },
            })
            assert.throws(() => new WPubsubClient(o), (err) => err instanceof Error && err.message === msgBadFun)
            assert.strictEqual(spy.calls, 0, '拒絕建構者不得連線')
        }
        finally {
            spy.restore()
        }

        await newServer('t01')
        for (let v of [undefined, null]) {
            let x = await newClient('h-01', null, { handleMessage: v })
            await guardPm(x.c.clear(), 8000, 'clear')
        }
        //未給者可不給clientId
        let x = new WPubsubClient({ url, port, token, handleMessage: null })
        clients.push(x)
        x.on('error', () => {})
        await waitEvent(x, 'connect', { ms: 15000 })

        class K {
            static h() {}
        }
        let i = 0
        let fnBound = function() {
            return this
        }.bind(null)
        for (let v of [async() => {}, fnBound, K.h]) {
            let y = await newClient(`h-01-${i++}`, v)
            await guardPm(y.c.clear(), 8000, 'clear')
        }
    })

    it('T-HM-02(H-01、H-02): 給了處理函數而未給clientId即拒絕建構; 檢查順序為url、port、token、clientId、處理函數之型別、clientId之要求', async function() {
        let f = () => {}
        let spy = spyMqttConnect()
        try {
            let need = (opt) => assert.throws(() => new WPubsubClient(opt), (err) => err instanceof Error && err.message === msgNeedId)
            need({ url, port, token, handleMessage: f })
            need({ url, port, token, clientId: undefined, handleMessage: f })
            need({ url, port, token, clientId: null, handleMessage: f })
            for (let id of ['', 'a/b', 'a+b', 123, {}]) {
                assert.throws(() => new WPubsubClient({ url, port, token, clientId: id, handleMessage: f }), { message: msgBadId })
            }
            //clientId與本鍵皆無效: 先拋clientId之訊息
            assert.throws(() => new WPubsubClient({ url, port, token, clientId: 'a/b', handleMessage: 1 }), { message: msgBadId })
            //本鍵無效且未給clientId: 先拋型別之訊息
            assert.throws(() => new WPubsubClient({ url, port, token, handleMessage: 1 }), { message: msgBadFun })
            //其前之嚴格鍵無效者先拋其訊息
            assert.throws(() => new WPubsubClient({ url: 'x', port, token, clientId: 'c', handleMessage: 1 }), (err) => err.message !== msgBadFun && err.message.includes('url'))
            assert.throws(() => new WPubsubClient({ url, port: 0, token, clientId: 'c', handleMessage: 1 }), { message: 'invalid opt.port: must be an integer from 1 to 65535' })
            assert.throws(() => new WPubsubClient({ url, port, token: 1, clientId: 'c', handleMessage: 1 }), { message: 'invalid opt.token: must be a string of at most 65535 bytes' })
            assert.strictEqual(spy.calls, 0, '拒絕建構者不得連線')
        }
        finally {
            spy.restore()
        }
    })

    it('T-HM-03(H-03): 未給處理函數者收到即確認, async之message監聽器未完成亦已確認, 再連不重送', async function() {
        let srv = await newServer('t03')
        let pub = await newPub()
        let id = 'h-03'
        let x = await newClient(id, null)
        x.c.on('message', () => new Promise(() => {})) //永不完成之async監聽器
        await x.c.subscribe('t/h03', 1)
        await pub('t/h03', 'm1')
        await srv.waitAcks(id, 1)
        await closeAndWaitOut(srv, x, id)
        assert.strictEqual(await capPCount(id), 0, '已確認, broker不再排隊')

        let y = await newClient(id, null)
        await pub('t/h03', 'sentinel')
        await waitEvent(y.c, 'message', { pred: (m) => m.message === 'sentinel', ms: 15000 })
        assert.strict.deepStrictEqual(y.msgs.map((m) => m.message), ['sentinel'])
    })

    for (let qos of [0, 1, 2]) {
        it(`T-HM-04(H-04): QoS ${qos} 各型訊息與非本套件格式之payload, 引數與同一則message事件之值相同, 且message事件先於處理函數`, async function() {
            await newServer(`t04-${qos}`)
            let pub = await newPub()
            let raw = await newRawPub()
            let log = []
            let rec = makeRecorder()
            let x = await newClient(`h-04-${qos}`, (arg) => {
                log.push(['handler', arg])
                return rec.handler(arg)
            })
            x.c.on('message', (m) => log.push(['event', m]))
            await x.c.subscribe('t/h04', qos)

            let msgs = ['abc', 42, { a: 1, b: [2, 'z'] }, null, '']
            //QoS1/2之送達順序不保證(broker回PUBACK後才發布, 下一則可超車, 見規則帳本R-BROKER-05), 故每則待處理函數收到後才發下一則, 以因果固定先後
            let sends = [
                ...msgs.map((m) => () => pub('t/h04', m, qos)),
                () => raw('t/h04', 'not json {', qos),
                () => raw('t/h04', '{"x":1}', qos),
            ]
            for (let i = 0; i < sends.length; i++) {
                await sends[i]()
                await rec.waitCalls(i + 1)
            }

            //非本套件格式者另帶raw(payload位元組之副本)
            let expected = [
                ...msgs.map((message) => ({ topic: 't/h04', message })),
                ...['not json {', '{"x":1}'].map((s) => ({ topic: 't/h04', message: '', raw: new Uint8Array(Buffer.from(s)) })),
            ]
            assert.strict.deepStrictEqual(rec.calls, expected)
            assert.strict.deepStrictEqual(x.msgs, expected)
            assert.strict.deepStrictEqual(log, expected.flatMap((v) => [['event', v], ['handler', v]]))
        })
    }

    for (let qos of [1, 2]) {
        it(`T-HM-05(H-05): QoS ${qos} 第1則之處理未了結前, 其後收到之封包不處理`, async function() {
            let srv = await newServer(`t05-${qos}`)
            let pub = await newPub()
            let gate = makeGate()
            let rec = makeRecorder((arg, n) => (n === 1 ? gate.pm : undefined))
            let x = await newClient(`h-05-${qos}`, rec.handler)
            await x.c.subscribe('t/h05', qos)

            await pub('t/h05', 'm1', qos)
            await rec.waitCalls(1)

            let pm2 = waitData(x, (all) => all.includes('"m2"'), '用戶端收到m2之位元組')
            await pub('t/h05', 'm2', qos)
            await pm2
            assert.strictEqual(rec.calls.length, 1, '處理中不得呼叫第2則')
            assert.strictEqual(x.msgs.length, 1, '處理中不得派發第2則之message事件')

            //本端自身訂閱之確認(SUBACK)亦在佇列中, 不處理
            let pSuback = waitData(x, (all) => all.includes(Buffer.from([0x90, 0x03])), '用戶端收到SUBACK之位元組')
            let done = false
            let pSub = keep(x.c.subscribe('t/h05-other', 1).then(() => {
                done = true
            }))
            await pSuback
            assert.strictEqual(done, false, '處理中不得處理SUBACK')

            gate.resolve()
            await rec.waitCalls(2)
            await guardPm(pSub, 10000, 'subscribe')
            assert.strict.deepStrictEqual(rec.calls.map((c) => c.message), ['m1', 'm2'])
            await srv.waitAcks(`h-05-${qos}`, 2)
        })
    }

    for (let kind of ['promise', 'thenable']) {
        it(`T-HM-06(H-06): QoS 1 處理中(${kind}未兌現)clear後再連即重送; 前次之後兌現不拋錯`, async function() {
            let srv = await newServer(`t06-${kind}`)
            let pub = await newPub()
            let id = `h-06-${kind}`
            let gate = makeGate()
            let fulfill = null
            let thenable = {
                then: (res) => {
                    fulfill = res
                },
            }
            let ret = kind === 'promise' ? gate.pm : thenable
            let rec = makeRecorder(() => ret)
            let x = await newClient(id, rec.handler)
            await x.c.subscribe('t/h06', 1)
            await pub('t/h06', 'm1')
            await rec.waitCalls(1)
            await closeAndWaitOut(srv, x, id)
            assert.strictEqual(await capPCount(id), 1, '未確認者仍在broker之持久化')

            let rec2 = makeRecorder()
            await newClient(id, rec2.handler)
            await rec2.waitCalls(1)
            assert.strict.deepStrictEqual(rec2.calls, [{ topic: 't/h06', message: 'm1' }])
            await srv.waitAcks(id, 1)

            //前次之呼叫其後兌現: 不拋錯、不再作用
            gate.resolve()
            if (fulfill) {
                fulfill()
            }
            await barrier(50)
            assert.strict.deepStrictEqual(x.errors, [])
        })
    }

    it('T-HM-06(H-06): 成功了結(同步回傳非thenable、回傳false、thenable兌現)即確認, 再連不重送', async function() {
        let srv = await newServer('t06-ok')
        let pub = await newPub()
        let id = 'h-06-ok'
        let rets = [undefined, false, 0, null, { then: (res) => res() }, Promise.resolve(false), 'str']
        let rec = makeRecorder((arg, n) => rets[n - 1])
        let x = await newClient(id, rec.handler)
        await x.c.subscribe('t/h06', 1)
        for (let i = 0; i < rets.length; i++) {
            await pub('t/h06', `m${i}`)
        }
        await srv.waitAcks(id, rets.length)
        assert.strictEqual(rec.calls.length, rets.length)
        assert.strict.deepStrictEqual(x.errors, [])
        await closeAndWaitOut(srv, x, id)
        assert.strictEqual(await capPCount(id), 0)

        let rec2 = makeRecorder()
        await newClient(id, rec2.handler)
        await pub('t/h06', 'sentinel')
        await rec2.waitMsg('sentinel')
        assert.strict.deepStrictEqual(rec2.calls.map((c) => c.message), ['sentinel'])
    })

    let kinds = {
        '同步拋錯': (err) => {
            throw err
        },
        '回傳被拒之Promise': (err) => Promise.reject(err),
        'async函數拋錯': async(err) => {
            throw err
        },
        '被拒之thenable': (err) => ({ then: (res, rej) => rej(err) }),
    }
    for (let [name, fail] of Object.entries(kinds)) {
        it(`T-HM-07(H-07): QoS 1 ${name} → 原值交error監聽者, 其後offline、close、reconnect、connect, 重送後成功即確認`, async function() {
            let srv = await newServer(`t07-${Object.keys(kinds).indexOf(name)}`)
            let pub = await newPub()
            let id = 'h-07'
            let errVal = new Error(`boom-07-${name}`)
            let rec = makeRecorder((arg, n) => (n === 1 ? fail(errVal) : undefined))
            let x = await newClient(id, rec.handler)
            await x.c.subscribe('t/h07', 1)
            x.evs.length = 0
            await pub('t/h07', { k: 1 })
            await rec.waitCalls(2)
            await srv.waitAcks(id, 1)
            assert.strictEqual(x.errors.length, 1)
            assert.strictEqual(x.errors[0], errVal, '原值(同一參照)')
            assert.strict.deepStrictEqual(x.evs, ['error', 'offline', 'close', 'reconnect', 'connect'])
            assert.strict.deepStrictEqual(rec.calls, [{ topic: 't/h07', message: { k: 1 } }, { topic: 't/h07', message: { k: 1 } }])
            assert.strict.deepStrictEqual(x.msgs, rec.calls, '重送之則其message事件亦再發一次, 值相同')
            await closeAndWaitOut(srv, x, id)
            assert.strictEqual(await capPCount(id), 0, '成功後無殘留')
        })
    }

    it('T-HM-07(H-07): 無error監聽者時經診斷出口, 不含拋出值之訊息, 仍重送', async function() {
        let srv = await newServer('t07-diag')
        let pub = await newPub()
        let id = 'h-07-diag'
        let cap = captureLog()
        try {
            let rec = makeRecorder((arg, n) => {
                if (n === 1) {
                    throw new Error('secret-07-diag')
                }
            })
            let x = await newClient(id, rec.handler, { noErrorListener: true })
            await x.c.subscribe('t/h07', 1)
            await pub('t/h07', 'm1')
            await rec.waitCalls(2)
            await srv.waitAcks(id, 1)
        }
        finally {
            cap.restore()
        }
        assert.ok(cap.texts.some((t) => t.includes('[wsemi w-pubsub WPubsubClient] listener threw')), cap.texts.join('\n'))
        assert.ok(!cap.texts.some((t) => t.includes('secret-07-diag')), '不得輸出拋出值之訊息')
    })

    it('T-HM-07(H-07): 非Error之拋出值(字串、undefined)原樣交給error監聽者', async function() {
        let srv = await newServer('t07-val')
        let pub = await newPub()
        let id = 'h-07-val'
        let vals = ['plain-reason', undefined]
        let rec = makeRecorder((arg, n) => (n <= vals.length ? Promise.reject(vals[n - 1]) : undefined))
        let x = await newClient(id, rec.handler)
        await x.c.subscribe('t/h07', 1)
        await pub('t/h07', 'm1')
        await rec.waitCalls(3)
        await srv.waitAcks(id, 1)
        assert.strict.deepStrictEqual(x.errors, vals)
    })

    it('T-HM-08(H-06、H-07): QoS 2 失敗後重連, 同一行程內再呼叫, 成功後確認', async function() {
        let srv = await newServer('t08-a')
        let pub = await newPub()
        let id = 'h-08a'
        let errVal = new Error('boom-08')
        let rec = makeRecorder((arg, n) => (n === 1 ? Promise.reject(errVal) : undefined))
        let x = await newClient(id, rec.handler)
        await x.c.subscribe('t/h08', 2)
        x.evs.length = 0
        await pub('t/h08', 'm1', 2)
        await rec.waitCalls(2)
        await srv.waitAcks(id, 1)
        assert.strictEqual(x.errors[0], errVal)
        assert.ok(x.evs.includes('offline') && x.evs.includes('connect'), JSON.stringify(x.evs))
        assert.strict.deepStrictEqual(rec.calls, [{ topic: 't/h08', message: 'm1' }, { topic: 't/h08', message: 'm1' }])
    })

    for (let when of ['處理中', '失敗後']) {
        it(`T-HM-08(H-06): QoS 2 ${when}clear()後以新用戶端同clientId再連, 不重送(PUBREC已送, 訊息只在原行程之記憶體)`, async function() {
            let srv = await newServer(`t08-${when === '處理中' ? 'b' : 'c'}`)
            let pub = await newPub()
            let id = 'h-08b'
            let gate = makeGate()
            let x = null
            let pClear = null
            let rec = makeRecorder(() => (when === '處理中' ? gate.pm : Promise.reject(new Error('boom-08c'))))
            x = await newClient(id, rec.handler)
            if (when === '失敗後') {
                //於error監聽器內clear(), 在斷線重連之前
                x.c.on('error', () => {
                    pClear = x.c.clear()
                })
            }
            await x.c.subscribe('t/h08', 2)
            let pOut = keep(waitEvent(srv.wps, 'client-out', { pred: (v) => v === id, ms: 15000 }))
            let pEnd = keep(waitEvent(x.c, 'end', { ms: 8000 }))
            await pub('t/h08', 'm1', 2)
            await rec.waitCalls(1)
            if (when === '處理中') {
                pClear = x.c.clear()
            }
            await pEnd
            assert.ok(pClear !== null, '前提: 已呼叫clear()')
            await guardPm(pClear, 8000, 'clear')
            await pOut

            let rec2 = makeRecorder()
            await newClient(id, rec2.handler)
            await srv.waitAcks(id, 1) //新用戶端對broker重送之PUBREL回PUBCOMP
            await pub('t/h08', 'sentinel', 2)
            await rec2.waitMsg('sentinel')
            assert.strict.deepStrictEqual(rec2.calls.map((c) => c.message), ['sentinel'])
        })
    }

    it('T-HM-09(H-07): QoS 0 失敗只通報, 不斷線、不重連、無重送', async function() {
        await newServer('t09')
        let pub = await newPub()
        let errVal = new Error('boom-09')
        let rec = makeRecorder((arg) => {
            if (arg.message === 'm1') {
                throw errVal
            }
        })
        let spy = spyMqttConnect()
        try {
            let x = await newClient('h-09', rec.handler)
            await x.c.subscribe('t/h09', 0)
            x.evs.length = 0
            let calls0 = spy.calls
            await pub('t/h09', 'm1', 0)
            await pub('t/h09', 'm2', 0)
            await rec.waitMsg('m2')
            await barrier(600) //超過失敗後斷線之寬限時間
            await pub('t/h09', 'm3', 0)
            await rec.waitMsg('m3')
            assert.strict.deepStrictEqual(rec.calls.map((c) => c.message), ['m1', 'm2', 'm3'])
            assert.strict.deepStrictEqual(x.errors, [errVal])
            assert.strict.deepStrictEqual(x.evs, ['error'])
            assert.strictEqual(spy.calls, calls0, '無重連')
        }
        finally {
            spy.restore()
        }
    })

    it('T-HM-10(H-07): 連發3則而第1則首次失敗: 3則各至少成功一次、無殘留', async function() {
        let srv = await newServer('t10-a')
        let pub = await newPub()
        let id = 'h-10a'
        let ok = []
        let failed = false
        let rec = makeRecorder((arg) => {
            if (arg.message === 'm1' && !failed) {
                failed = true
                throw new Error('boom-10a')
            }
            ok.push(arg.message)
        })
        let x = await newClient(id, rec.handler)
        await x.c.subscribe('t/h10', 1)
        await pub('t/h10', 'm1')
        await pub('t/h10', 'm2')
        await pub('t/h10', 'm3')
        for (let m of ['m1', 'm2', 'm3']) {
            await rec.waitMsg(m, m === 'm1' ? 2 : 1)
        }
        await srv.waitAcks(id, 3)
        await closeAndWaitOut(srv, x, id)
        assert.strict.deepStrictEqual([...new Set(ok)].sort(), ['m1', 'm2', 'm3'])
        assert.strictEqual(await capPCount(id), 0)
    })

    for (let poison of ['m1', 'm2']) {
        it(`T-HM-10(H-07): ${poison}恆失敗: 其餘仍被處理並確認, 結束後以成功之處理函數再連只重送該則`, async function() {
            let srv = await newServer(`t10-${poison}`)
            let pub = await newPub()
            let id = `h-10-${poison}`
            let rec = makeRecorder((arg) => {
                if (arg.message === poison) {
                    throw new Error('boom-10-poison')
                }
            })
            let x = await newClient(id, rec.handler)
            await x.c.subscribe('t/h10', 1)
            await pub('t/h10', 'm1')
            await pub('t/h10', 'm2')
            await pub('t/h10', 'm3')
            await srv.waitAcks(id, 2)
            await rec.waitMsg(poison, 2)
            await closeAndWaitOut(srv, x, id)
            let others = ['m1', 'm2', 'm3'].filter((m) => m !== poison)
            assert.strict.deepStrictEqual(srv.acks.filter((a) => a.id === id).map((a) => JSON.parse(a.payload).__msg__).sort(), others)
            assert.strictEqual(await capPCount(id), 1, '只餘恆失敗之則')

            let rec2 = makeRecorder()
            await newClient(id, rec2.handler)
            await rec2.waitMsg(poison)
            await pub('t/h10', 'sentinel')
            await rec2.waitMsg('sentinel')
            assert.strict.deepStrictEqual(rec2.calls.map((c) => c.message), [poison, 'sentinel'])
        })
    }

    it('T-HM-10(H-07): 持續收訊(佇列未空)時恆失敗之則仍於上限後重送, 其餘仍全數處理並確認', async function() {
        let srv = await newServer('t10-flow')
        let pub = await newPub()
        let id = 'h-10-flow'
        let n = 60
        let done = new Set()
        let doneAll = null
        let pDone = new Promise((resolve) => {
            doneAll = resolve
        })
        let atSecond = null
        let nBad = 0
        let gatePublished = makeGate() //g0之處理等到全部發布完成, 確保佇列持續不空
        let rec = makeRecorder(async(arg) => {
            if (arg.message === 'bad') {
                nBad++
                if (nBad === 2) {
                    atSecond = done.size
                }
                throw new Error('boom-10-flow')
            }
            if (arg.message === 'g0') {
                await gatePublished.pm
            }
            await barrier(50) //模擬處理耗時, 使佇列持續不空(上限為max(1000, 5×200)毫秒)
            done.add(arg.message)
            if (done.size === n) {
                doneAll()
            }
        })
        let x = await newClient(id, rec.handler)
        await x.c.subscribe('t/h10', 1)
        await pub('t/h10', 'bad')
        for (let i = 0; i < n; i++) {
            await pub('t/h10', `g${i}`)
        }
        gatePublished.resolve()
        await rec.waitMsg('bad', 2)
        assert.ok(atSecond < n, `恆失敗之則須於佇列處理完之前重送, 重送時已處理${atSecond}則`)
        await guardPm(pDone, 40000, `其餘${n}則全數處理`)
        let acked = () => new Set(srv.acks.filter((a) => a.id === id).map((a) => JSON.parse(a.payload).__msg__))
        for (let k = n; acked().size < n; k++) {
            await srv.waitAcks(id, k)
        }
        await closeAndWaitOut(srv, x, id)
        assert.ok(!acked().has('bad'))
    })

    for (let late of ['成功', '失敗']) {
        it(`T-HM-11(H-08): 處理中broker以同storage重啟, 重連後再呼叫; 前次其後${late}不使新連線斷開`, async function() {
            let name = `t11-${late === '成功' ? 'a' : 'b'}`
            let srv = await newServer(name)
            let pub = await newPub()
            let id = 'h-11'
            let gate = makeGate()
            let rec = makeRecorder((arg, n) => (n === 1 ? gate.pm : undefined))
            let x = await newClient(id, rec.handler)
            await x.c.subscribe('t/h11', 1)
            await pub('t/h11', 'm1')
            await rec.waitCalls(1)

            await stopServer(srv)
            let srv2 = await newServer(name)
            await rec.waitCalls(2) //前次未了結而再被呼叫
            await srv2.waitAcks(id, 1)
            assert.strict.deepStrictEqual(rec.calls[1], rec.calls[0])

            let errVal = new Error('boom-11')
            x.evs.length = 0
            let nErr = x.errors.length
            if (late === '成功') {
                gate.resolve()
            }
            else {
                gate.reject(errVal)
                await waitEvent(x.c, 'error', { pred: (e) => e === errVal, ms: 5000 })
            }
            await barrier(600) //超過失敗後斷線之寬限時間
            let pub2 = await newPub('h-pub-2')
            await pub2('t/h11', 'sentinel')
            await rec.waitMsg('sentinel')
            assert.strictEqual(x.errors.length, late === '成功' ? nErr : nErr + 1)
            assert.ok(!x.evs.includes('offline') && !x.evs.includes('close') && !x.evs.includes('reconnect'), JSON.stringify(x.evs))
        })
    }

    it('T-HM-12(H-09): 處理中clear()不等待處理函數; 其後失敗仍通報而不重連; 再連時重送', async function() {
        let srv = await newServer('t12')
        let pub = await newPub()
        let id = 'h-12'
        let gate = makeGate()
        let settled = false
        gate.pm.catch(() => {}).then(() => {
            settled = true
        })
        let rec = makeRecorder(() => gate.pm)
        let spy = spyMqttConnect()
        try {
            let x = await newClient(id, rec.handler)
            await x.c.subscribe('t/h12', 1)
            await pub('t/h12', 'm1')
            await rec.waitCalls(1)
            let calls0 = spy.calls
            await closeAndWaitOut(srv, x, id)
            assert.strictEqual(settled, false, 'clear須先於處理函數了結而返回')

            let errVal = new Error('boom-12')
            let pErr = keep(waitEvent(x.c, 'error', { pred: (e) => e === errVal, ms: 5000 }))
            gate.reject(errVal)
            await pErr
            await barrier(600)
            assert.strictEqual(spy.calls, calls0, '不重連')
        }
        finally {
            spy.restore()
        }

        let rec2 = makeRecorder()
        await newClient(id, rec2.handler)
        await rec2.waitMsg('m1')
    })

    it('T-HM-12(H-09): 處理中有在途之本端發布時clear()仍返回, 本則重送', async function() {
        let srv = await newServer('t12-out')
        let pub = await newPub()
        let id = 'h-12-out'
        let gate = makeGate()
        let rec = makeRecorder(() => gate.pm)
        let x = await newClient(id, rec.handler)
        await x.c.subscribe('t/h12', 1)
        await pub('t/h12', 'm1')
        await rec.waitCalls(1)
        //佇列中另有QoS 0訊息(排在本端發布之PUBACK之前): clear()後不得派發、不呼叫處理函數, 亦不得擋住佇列
        let pQ0 = waitData(x, (all) => all.includes('mark-q0'), '用戶端收到QoS 0之訊息')
        await pub('t/h12', 'mark-q0', 0)
        await pQ0
        //其PUBACK在佇列中不被處理, mqtt.js之end()須等在途者完成; 先確認PUBLISH已送出(publish()內先await等待上線)
        let pSent = new Promise((resolve) => {
            let origPublish = x.mc.publish
            x.mc.publish = function(...args) {
                let r = origPublish.apply(this, args)
                resolve()
                return r
            }
        })
        let pOwn = keep(x.c.publish('t/h12-own', 'own', 1))
        await guardPm(pSent, 5000, '在途發布已送出')
        assert.strictEqual(Object.keys(x.mc.outgoing).length, 1, '前提: 發布尚未得到確認')
        await closeAndWaitOut(srv, x, id)
        assert.strictEqual(await guardPm(pOwn, 5000, '在途發布之了結'), 'done', '在途發布完成')
        assert.strictEqual(rec.calls.length, 1, 'clear()後不得呼叫處理函數')
        assert.strictEqual(x.msgs.length, 1, 'clear()後不得派發message事件')

        let rec2 = makeRecorder()
        await newClient(id, rec2.handler)
        await rec2.waitMsg('m1')
    })

    for (let qos of [1, 2]) {
        it(`T-HM-12(H-09): QoS ${qos} 處理中佇列有大量積壓時clear()返回; 其後不派發、不呼叫處理函數, 積壓者無一遺失`, async function() {
            let srv = await newServer(`t12-back-${qos}`)
            let pub = await newPub()
            let id = `h-12-back-${qos}`
            let gate = makeGate()
            let rec = makeRecorder((arg, n) => (n === 1 ? gate.pm : undefined))
            let x = await newClient(id, rec.handler)
            await x.c.subscribe('t/h12', qos)
            await pub('t/h12', 'm0', qos)
            await rec.waitCalls(1)
            //積壓(每則100KB)使stream暫停; QoS 2之發布於broker派發完成前不回PUBCOMP, 故不逐一等待
            let n = 20
            let big = 'x'.repeat(100 * 1024)
            let pBig = waitData(x, (all) => all.length >= 32 * 1024, '用戶端收到積壓之位元組')
            let p = await newClient(`h-pub-big-${qos}`, null)
            let pubs = []
            for (let i = 1; i <= n; i++) {
                pubs.push(keep(p.c.publish('t/h12', `${i}:${big}`, qos)))
            }
            await pBig
            assert.ok(x.mc.stream.isPaused(), '前提: 積壓使stream暫停')
            await closeAndWaitOut(srv, x, id)
            await guardPm(Promise.all(pubs), 30000, '積壓之發布完成')
            assert.strictEqual(rec.calls.length, 1, 'clear()後不得呼叫處理函數')
            assert.strictEqual(x.msgs.length, 1, 'clear()後不得派發message事件')
            assert.strict.deepStrictEqual(x.errors, [])

            let rec2 = makeRecorder()
            await newClient(id, rec2.handler)
            let ids = () => rec2.calls.map((c) => c.message.split(':')[0])
            //QoS 2之m0其PUBREC已送, 訊息只在原行程之記憶體(H-06之限制), 不重送; 積壓之各則須全數重送
            for (let i = 1; i <= n; i++) {
                await rec2.waitMsg(`${i}:${big}`)
            }
            let got = [...new Set(ids())]
            assert.strictEqual(got.filter((v) => v !== 'm0').length, n)
            assert.strictEqual(got.includes('m0'), qos === 1)
        })
    }

    it('T-HM-12(H-04、H-09): message監聽器內呼叫clear()者, 本則仍呼叫處理函數而不確認', async function() {
        let srv = await newServer('t12-ev')
        let pub = await newPub()
        let id = 'h-12-ev'
        let rec = makeRecorder()
        let x = await newClient(id, rec.handler)
        let pClear = null
        x.c.on('message', () => {
            pClear = x.c.clear()
        })
        await x.c.subscribe('t/h12', 1)
        let pOut = keep(waitEvent(srv.wps, 'client-out', { pred: (v) => v === id, ms: 15000 }))
        await pub('t/h12', 'm1')
        await rec.waitCalls(1)
        await guardPm(pClear, 8000, 'clear')
        await pOut
        assert.strictEqual(await capPCount(id), 1, '未確認')
    })

    //watchIds, 記錄用戶端收到之QoS 1/2之PUBLISH其訊息與messageId
    let watchIds = (x) => {
        let ids = {}
        x.mc.on('packetreceive', (p) => {
            if (p.cmd === 'publish' && p.qos > 0) {
                ids[JSON.parse(p.payload.toString()).__msg__] = p.messageId
            }
        })
        return ids
    }

    for (let qos of [1, 2]) {
        it(`T-HM-14(H-07、H-08): QoS ${qos} 前次(舊連線)呼叫之其後成功, 不確認新連線上以同一messageId交付之另一則`, async function() {
            let srv = await newServer(`t14-${qos}`)
            let pub = await newPub()
            let id = `h-14-${qos}`
            let gateA = makeGate()
            let gateB = makeGate()
            let nA = 0
            let nB = 0
            let rec = makeRecorder((arg) => {
                if (arg.message === 'A') {
                    nA++
                    return nA === 1 ? gateA.pm : undefined
                }
                nB++
                return nB === 1 ? gateB.pm : undefined
            })
            let x = await newClient(id, rec.handler)
            let ids = watchIds(x)
            await x.c.subscribe('t/h14', qos)
            await pub('t/h14', 'A', qos)
            await rec.waitMsg('A')
            x.mc.stream.destroy() //中斷, 重連後broker重送A
            await rec.waitMsg('A', 2)
            await srv.waitAcks(id, 1)
            let idA = ids.A
            srv.broker.clients[id]._nextId = idA //使broker以A之messageId交付下一則
            await pub('t/h14', 'B', qos)
            await rec.waitMsg('B')
            assert.strictEqual(ids.B, idA, '前提: B以A之messageId交付')

            gateA.resolve() //舊呼叫其後成功
            await new Promise((resolve) => setImmediate(resolve))
            gateB.reject(new Error('boom-14'))
            await rec.waitMsg('B', 2) //B未被確認, 重連後重送
            await srv.waitAcks(id, 2)
            await closeAndWaitOut(srv, x, id)
            assert.strictEqual(await capPCount(id), 0)
        })

        it(`T-HM-14(H-08): QoS ${qos} 重送之同一則處理中時, 前次之成功仍送出確認(處理時間逾連線存續者不致一再重送)`, async function() {
            let srv = await newServer(`t14-slow-${qos}`)
            let pub = await newPub()
            let id = `h-14-slow-${qos}`
            let gate1 = makeGate()
            let gate2 = makeGate()
            let rec = makeRecorder((arg, n) => (n === 1 ? gate1.pm : gate2.pm))
            let x = await newClient(id, rec.handler)
            await x.c.subscribe('t/h14', qos)
            await pub('t/h14', 'A', qos)
            await rec.waitCalls(1)
            x.mc.stream.destroy()
            await rec.waitCalls(2)
            gate1.resolve()
            await srv.waitAcks(id, 1) //前次之成功即確認, 重送之呼叫尚未了結
            gate2.resolve()
            await closeAndWaitOut(srv, x, id)
            assert.strictEqual(await capPCount(id), 0)
            assert.strict.deepStrictEqual(x.errors, [])
        })

        it(`T-HM-14(H-07、H-08): QoS ${qos} 前次之成功已確認者, 重送之呼叫了結時不再送第二次確認(該messageId可能已交付另一則)`, async function() {
            let srv = await newServer(`t14-dup-${qos}`)
            let pub = await newPub()
            let id = `h-14-dup-${qos}`
            let gate1 = makeGate()
            let gate2 = makeGate()
            let nA = 0
            let nC = 0
            let rec = makeRecorder((arg) => {
                if (arg.message === 'A') {
                    nA++
                    return nA === 1 ? gate1.pm : gate2.pm
                }
                nC++
                return nC === 1 ? Promise.reject(new Error('boom-14-dup')) : undefined
            })
            let x = await newClient(id, rec.handler)
            let ids = watchIds(x)
            await x.c.subscribe('t/h14', qos)
            await pub('t/h14', 'A', qos)
            await rec.waitMsg('A')
            x.mc.stream.destroy()
            await rec.waitMsg('A', 2)
            gate1.resolve()
            await srv.waitAcks(id, 1) //broker已移除A, 其messageId可再用
            let idA = ids.A
            srv.broker.clients[id]._nextId = idA
            let pmC = waitData(x, (all) => all.includes('"C"'), '用戶端收到C之位元組')
            await pub('t/h14', 'C', qos)
            await pmC
            gate2.resolve()
            await rec.waitMsg('C', 2) //C首次失敗而未確認, 重連後重送
            await srv.waitAcks(id, 2)
            assert.strictEqual(ids.C, idA, '前提: C以A之messageId交付')
            await closeAndWaitOut(srv, x, id)
            assert.strictEqual(await capPCount(id), 0)
        })

        //roundTrip, 本端送出SUBSCRIBE並收到其回覆之位元組: broker已處理完本端此前送出之封包(含確認); 回覆之處理可能排在處理中之訊息之後,
        //故回傳{ pSub }而不直接回傳訂閱之promise(async函數回傳之promise會被一併等待)
        let roundTrip = async(x) => {
            let pmSuback = waitData(x, (all) => all.includes(Buffer.from([0x90, 0x03])), '用戶端收到SUBACK之位元組')
            let pSub = keep(x.c.subscribe('t/h14-other', 1))
            await pmSuback
            return { pSub }
        }
        let countAcks = (srv, id) => srv.acks.filter((a) => a.id === id).length

        it(`T-HM-14(H-07、H-08): QoS ${qos} 重送之同一則尚未輪到處理時, 前次之成功不送確認, 由重送之呼叫確認`, async function() {
            let srv = await newServer(`t14-queued-${qos}`)
            let pub = await newPub()
            let id = `h-14-queued-${qos}`
            let gateA = makeGate()
            let gateP = makeGate()
            let n = { P: 0, A: 0 }
            let rec = makeRecorder((arg) => {
                let k = ++n[arg.message]
                if (arg.message === 'P') {
                    return k === 1 ? Promise.reject(new Error('boom-14-p')) : gateP.pm
                }
                return k === 1 ? gateA.pm : undefined
            })
            let x = await newClient(id, rec.handler)
            await x.c.subscribe('t/h14', qos)
            await pub('t/h14', 'P', qos)
            await pub('t/h14', 'A', qos)
            await rec.waitMsg('A') //P已失敗(未確認), A之呼叫不了結
            x.mc.stream.destroy()
            await rec.waitMsg('P', 2) //重連後先重送P, A排在其後
            gateA.resolve() //舊呼叫其後成功, 此時新連線尚未處理到A
            let { pSub } = await roundTrip(x)
            assert.strictEqual(countAcks(srv, id), 0, '前次呼叫之成功未確認')
            gateP.resolve()
            await rec.waitMsg('A', 2) //A未被確認, 仍呼叫處理函數
            await guardPm(pSub, 5000, '訂閱了結')
            await srv.waitAcks(id, 2) //P與A各一
            await closeAndWaitOut(srv, x, id)
            assert.strictEqual(await capPCount(id), 0)
        })

        for (let when of ['連線剛中斷(尚未通知)', '尚未重連']) {
            it(`T-HM-14(H-08): QoS ${qos} 前次之呼叫於${when}時成功者不送確認, 由重送之呼叫確認`, async function() {
                let name = `t14-down-${qos}-${when === '尚未重連' ? 'b' : 'a'}`
                let srv = await newServer(name)
                let pub = await newPub()
                let id = `h-14-down-${qos}-${when === '尚未重連' ? 'b' : 'a'}`
                let gate1 = makeGate()
                let gate2 = makeGate()
                let rec = makeRecorder((arg, n) => (n === 1 ? gate1.pm : gate2.pm))
                let x = await newClient(id, rec.handler)
                await x.c.subscribe('t/h14', qos)
                await pub('t/h14', 'A', qos)
                await rec.waitCalls(1)
                let pmClose = keep(waitEvent(x.c, 'close', { ms: 8000 }))
                x.mc.stream.destroy()
                if (when === '尚未重連') {
                    await pmClose
                }
                gate1.resolve()
                await rec.waitCalls(2)
                let { pSub } = await roundTrip(x)
                assert.strictEqual(countAcks(srv, id), 0, '前次呼叫之成功未確認')
                gate2.resolve()
                await guardPm(pSub, 5000, '訂閱了結')
                await srv.waitAcks(id, 1)
                await closeAndWaitOut(srv, x, id)
                assert.strictEqual(await capPCount(id), 0)
                assert.strict.deepStrictEqual(x.errors, [])
            })
        }
    }

    //fakeClientTimers, 攔截src/WPubsubClient.mjs所建之計時器(不排入實際時間)由測試決定何時觸發; 其餘呼叫端(mqtt.js、wsemi、本測試)照舊
    let fakeClientTimers = () => {
        let realSet = globalThis.setTimeout
        let realClear = globalThis.clearTimeout
        let list = []
        globalThis.setTimeout = function(fn, ms, ...args) {
            let from = new Error().stack.split('\n')[2] || ''
            if (!from.includes('/src/WPubsubClient.mjs')) {
                return realSet.call(this, fn, ms, ...args)
            }
            let t = { fn, ms, cleared: false, fired: false }
            list.push(t)
            return t
        }
        globalThis.clearTimeout = function(t) {
            if (list.includes(t)) {
                t.cleared = true
                return
            }
            realClear.call(this, t)
        }
        let live = () => list.filter((t) => !t.cleared && !t.fired)
        return {
            times: () => live().map((t) => t.ms).sort((a, b) => a - b),
            fire: (ms) => {
                for (let t of live().filter((v) => v.ms === ms)) {
                    t.fired = true
                    t.fn()
                }
            },
            restore: () => {
                globalThis.setTimeout = realSet
                globalThis.clearTimeout = realClear
            },
        }
    }

    it('T-HM-15(H-07、H-08): 處理中連線中斷而重連前, 佇列中之QoS 1、2不交處理函數(重連後重送), QoS 0仍交處理函數', async function() {
        let srv = await newServer('t15')
        let pub = await newPub()
        let id = 'h-15'
        let gate = makeGate()
        let rec = makeRecorder((arg, n) => (n === 1 ? gate.pm : undefined))
        let x = await newClient(id, rec.handler, { timeReconnect: 3000 }) //放行須先於重連
        await x.c.subscribe('t/h15', 2)
        await pub('t/h15', 'mark-a', 1)
        await rec.waitCalls(1)
        let pData = waitData(x, (all) => all.includes('mark-b') && all.includes('mark-c') && all.includes('mark-d'), '用戶端收到b、c、d')
        await pub('t/h15', 'mark-b', 1)
        await pub('t/h15', 'mark-c', 2)
        await pub('t/h15', 'mark-d', 0)
        await pData
        let pClose = keep(waitEvent(x.c, 'close', { ms: 10000, desc: '用戶端之close' }))
        x.mc.stream.destroy()
        await pClose
        gate.resolve()
        await rec.waitMsg('mark-d')
        await barrier(20) //佇列之封包皆於此前處理完(只經nextTick與microtask)
        assert.strict.deepStrictEqual(rec.calls.map((c) => c.message), ['mark-a', 'mark-d'], '重連前只交QoS 0')
        assert.strict.deepStrictEqual(x.msgs.map((c) => c.message), ['mark-a', 'mark-d'], 'message事件亦只派發a與d')
        assert.strictEqual(x.evs.filter((e) => e === 'connect').length, 1, '前提: 尚未重連')
        await rec.waitMsg('mark-a', 2)
        await rec.waitMsg('mark-b')
        await rec.waitMsg('mark-c')
        await srv.waitAcks(id, 3)
        await closeAndWaitOut(srv, x, id)
        assert.strict.deepStrictEqual(rec.calls.map((c) => c.message).sort(), ['mark-a', 'mark-a', 'mark-b', 'mark-c', 'mark-d'])
        assert.strictEqual(await capPCount(id), 0)
        assert.strict.deepStrictEqual(x.errors, [])
    })

    for (let [timeReconnect, cap] of [[100, 1000], [400, 2000], [2147483647, 2147483647]]) {
        it(`T-HM-16(H-07): 失敗後之斷線計時(timeReconnect ${timeReconnect}): 佇列處理完後200ms無下一次呼叫即斷開, 持續收訊之上限為${cap}ms`, async function() {
            await newServer(`t16-${timeReconnect}`)
            let pub = await newPub()
            let id = `h-16-${timeReconnect}`
            let rec = makeRecorder(() => {
                throw new Error('boom-16')
            })
            let x = await newClient(id, rec.handler, { timeReconnect })
            await x.c.subscribe('t/h16', 1)
            let clk = fakeClientTimers()
            try {
                let pErr = keep(waitEvent(x.c, 'error', { ms: 8000, desc: '失敗之error' }))
                await pub('t/h16', 'bad')
                await pErr
                await barrier(20)
                assert.strict.deepStrictEqual(clk.times(), [200, cap])
                assert.ok(!x.evs.includes('close'), '計時器到期前不斷開')
            }
            finally {
                clk.restore()
            }
        })
    }

    it('T-HM-17(H-07): 持續收訊中: 下一次呼叫處理中不因200ms斷開; 上限到達後於目前呼叫了結時停止交付其後之QoS 1, 稍後才斷開使成功者之確認送達', async function() {
        let srv = await newServer('t17')
        let pub = await newPub()
        let id = 'h-17'
        let gate0 = makeGate()
        let gate1 = makeGate()
        let rec = makeRecorder((arg, n) => {
            if (n === 1) {
                return gate0.pm
            }
            return n === 2 ? gate1.pm : undefined
        })
        let x = await newClient(id, rec.handler, { timeReconnect: 400 })
        await x.c.subscribe('t/h17', 1)
        await pub('t/h17', 'mark-bad')
        await rec.waitCalls(1)
        let pData = waitData(x, (all) => all.includes('mark-g1') && all.includes('mark-g2'), '用戶端收到g1、g2')
        await pub('t/h17', 'mark-g1')
        await pub('t/h17', 'mark-g2')
        await pData
        let clk = fakeClientTimers()
        try {
            gate0.reject(new Error('boom-17'))
            await rec.waitCalls(2) //g1處理中
            clk.fire(200)
            await barrier(20)
            assert.ok(!x.evs.includes('close'), '下一次呼叫處理中, 不因200ms到期而斷開')
            clk.fire(2000)
            await barrier(20)
            clk.fire(200)
            await barrier(20)
            assert.ok(!x.evs.includes('close'), '上限到達而目前呼叫未了結, 不斷開')
            gate1.resolve()
            await barrier(50) //小於timeReconnect(400), 尚不重連
            assert.strict.deepStrictEqual(srv.acks.filter((a) => a.id === id).map((a) => JSON.parse(a.payload).__msg__), ['mark-g1'], 'g1之確認須送達broker')
            assert.strictEqual(rec.calls.length, 2, '其後之g2不交付')
            assert.ok(!x.evs.includes('close'), '斷開之前先讓確認寫出')
            let pClose = keep(waitEvent(x.c, 'close', { ms: 8000, desc: '用戶端之close' }))
            clk.fire(200)
            await pClose
        }
        finally {
            clk.restore()
        }
        await rec.waitMsg('mark-bad', 2)
        await rec.waitMsg('mark-g2')
        await srv.waitAcks(id, 3)
        await closeAndWaitOut(srv, x, id)
        assert.strict.deepStrictEqual(rec.calls.map((c) => c.message).sort(), ['mark-bad', 'mark-bad', 'mark-g1', 'mark-g2'])
        assert.strictEqual(await capPCount(id), 0)
    })

    //failOnce, 建立訂閱QoS 1之用戶端, 其處理函數對mark-bad一律拋錯, 回傳{ srv, pub, x, rec, topic, clk, id }; 呼叫端須clk.restore()
    let setupFail = async(name, id, timeReconnect, behave) => {
        let srv = await newServer(name)
        let pub = await newPub(`h-pub-${name}`)
        let topic = `t/${name}`
        let rec = makeRecorder((arg) => {
            if (arg.message === 'mark-bad') {
                throw new Error(`boom-${name}`)
            }
            return behave ? behave(arg) : undefined
        })
        let x = await newClient(id, rec.handler, { timeReconnect })
        await x.c.subscribe(topic, 1)
        let clk = fakeClientTimers()
        try {
            let pErr = keep(waitEvent(x.c, 'error', { ms: 8000, desc: '失敗之error' }))
            await pub(topic, 'mark-bad')
            await pErr
            await barrier(20)
        }
        catch (err) {
            clk.restore()
            throw err
        }
        return { srv, pub, x, rec, topic, clk, id }
    }

    it('T-HM-18(H-07): 失敗後佇列已空, 其後到達之訊息處理中, 200ms與上限到期皆不斷開, 了結且確認送達後才斷開', async function() {
        let gate = makeGate()
        let f = await setupFail('t18', 'h-18', 100, (arg) => (arg.message === 'mark-late' ? gate.pm : undefined))
        try {
            assert.strict.deepStrictEqual(f.clk.times(), [200, 1000])
            await f.pub(f.topic, 'mark-late')
            await f.rec.waitMsg('mark-late')
            for (let ms of [200, 1000, 200]) {
                f.clk.fire(ms)
                await barrier(20)
            }
            assert.ok(!f.x.evs.includes('close'), '呼叫處理中不斷開')
            gate.resolve()
            await f.srv.waitAcks(f.id, 1)
            let pClose = keep(waitEvent(f.x.c, 'close', { ms: 8000, desc: '用戶端之close' }))
            f.clk.fire(200)
            await pClose
        }
        finally {
            f.clk.restore()
        }
    })

    it('T-HM-19(H-07): 上限到達時無呼叫進行: 停止交付其後之QoS 1, 稍後斷開', async function() {
        let f = await setupFail('t19', 'h-19', 100)
        try {
            f.clk.fire(1000)
            let pData = waitData(f.x, (all) => all.includes('mark-late'), '用戶端收到late')
            await f.pub(f.topic, 'mark-late')
            await pData
            await barrier(20)
            assert.strictEqual(f.rec.calls.length, 1, '其後之QoS 1不交付')
            let pClose = keep(waitEvent(f.x.c, 'close', { ms: 8000, desc: '用戶端之close' }))
            f.clk.fire(200)
            await pClose
        }
        finally {
            f.clk.restore()
        }
    })

    it('T-HM-20(H-08、H-09): 連線結束或clear()即撤銷待斷之計時', async function() {
        let a = await setupFail('t20a', 'h-20a', 3000)
        try {
            assert.strict.deepStrictEqual(a.clk.times(), [200, 15000])
            let pClose = keep(waitEvent(a.x.c, 'close', { ms: 8000, desc: '用戶端之close' }))
            a.x.mc.stream.destroy()
            await pClose
            assert.strict.deepStrictEqual(a.clk.times(), [], '連線結束後無待斷之計時')
        }
        finally {
            a.clk.restore()
        }
        await guardPm(a.x.c.clear(), 8000, 'a之clear')
        await stopServer(a.srv) //同埠, 前一個server須先結束
        let b = await setupFail('t20b', 'h-20b', 3000)
        try {
            assert.strict.deepStrictEqual(b.clk.times(), [200, 15000])
            let pClear = keep(b.x.c.clear())
            assert.strict.deepStrictEqual(b.clk.times(), [], 'clear()即撤銷')
            await guardPm(pClear, 8000, 'clear')
        }
        finally {
            b.clk.restore()
        }
    })

    it('T-HM-21(H-07、H-08): 連線中斷時仍在佇列之PUBREL(QoS 2)不回PUBCOMP, 重連後重送才交處理函數', async function() {
        let srv = await newServer('t21')
        let pub = await newPub()
        let id = 'h-21'
        let gateX = makeGate()
        let gateA = makeGate()
        let rec = makeRecorder((arg) => {
            if (arg.message === 'mark-x') {
                return gateX.pm
            }
            return arg.message === 'mark-a' ? gateA.pm : undefined
        })
        let x = await newClient(id, rec.handler, { timeReconnect: 3000 }) //放行須先於重連
        await x.c.subscribe('t/h21', 2)
        await pub('t/h21', 'mark-x', 1)
        await rec.waitCalls(1)
        //q(QoS 2)與a(QoS 1)排於x之後: 放行x後q之PUBLISH被處理(回PUBREC), a交處理函數而卡住, q之PUBREL其後到達而排在佇列
        let pData = waitData(x, (all) => all.includes('mark-q') && all.includes('mark-a'), '用戶端收到q與a')
        await pub('t/h21', 'mark-q', 2)
        await pub('t/h21', 'mark-a', 1)
        await pData
        let pRel = waitData(x, (all) => all.includes(Buffer.from([0x62, 0x02])), '用戶端收到PUBREL')
        gateX.resolve()
        await rec.waitMsg('mark-a')
        await pRel
        let pClose = keep(waitEvent(x.c, 'close', { ms: 10000, desc: '用戶端之close' }))
        x.mc.stream.destroy()
        await pClose
        gateA.resolve()
        await barrier(20)
        assert.strict.deepStrictEqual(rec.calls.map((c) => c.message), ['mark-x', 'mark-a'], '中斷之連線上不交q')
        await rec.waitMsg('mark-q')
        await rec.waitMsg('mark-a', 2)
        await closeAndWaitOut(srv, x, id)
    })

    it('T-HM-22(H-07、H-08): 曾失敗之QoS 2訊息其PUBREL排在已銷毀之連線上者, 不再交處理函數', async function() {
        let srv = await newServer('t22')
        let pub = await newPub()
        let id = 'h-22'
        let gate = makeGate()
        let rec = makeRecorder((arg) => {
            if (arg.message === 'mark-q') {
                throw new Error('boom-22')
            }
            return arg.message === 'mark-b' ? gate.pm : undefined
        })
        let x = await newClient(id, rec.handler, { timeReconnect: 3000 }) //放行須先於重連
        let ids = watchIds(x)
        await x.c.subscribe('t/h22', 2)
        let clk = fakeClientTimers() //凍結待斷之計時, 使q之失敗不斷線
        try {
            let pErr = keep(waitEvent(x.c, 'error', { ms: 8000, desc: '失敗之error' }))
            await pub('t/h22', 'mark-q', 2)
            await pErr
            await pub('t/h22', 'mark-b', 1)
            await rec.waitMsg('mark-b')
            //b處理中, 由broker端再送一次q之PUBREL, 使其排在佇列
            let pRel = waitData(x, (all) => all.includes(Buffer.from([0x62, 0x02])), '用戶端收到PUBREL')
            srv.broker.clients[id].conn.write(Buffer.from([0x62, 0x02, ids['mark-q'] >> 8, ids['mark-q'] & 0xff]))
            await pRel
            let pClose = keep(waitEvent(x.c, 'close', { ms: 10000, desc: '用戶端之close' }))
            x.mc.stream.destroy()
            await pClose
            gate.resolve()
            await barrier(20) //佇列之封包皆於此前處理完(只經nextTick與microtask)
            assert.strict.deepStrictEqual(rec.calls.map((c) => c.message), ['mark-q', 'mark-b'], '已銷毀之連線上不再交q')
        }
        finally {
            clk.restore()
        }
    })

    it('T-HM-23(H-07、H-08): 重送之呼叫失敗而同一連線其後又交付他則, 前次(舊連線)呼叫之成功仍確認原則', async function() {
        let srv = await newServer('t23')
        let pub = await newPub()
        let id = 'h-23'
        let gate = makeGate()
        let nA = 0
        let rec = makeRecorder((arg) => {
            if (arg.message !== 'mark-a') {
                return undefined
            }
            nA++
            return nA === 1 ? gate.pm : Promise.reject(new Error('boom-23'))
        })
        let x = await newClient(id, rec.handler)
        await x.c.subscribe('t/h23', 1)
        let clk = fakeClientTimers() //凍結待斷之計時, 使重送之失敗不斷線(mqtt.js之重連計時器不受影響)
        try {
            await pub('t/h23', 'mark-a', 1)
            await rec.waitMsg('mark-a')
            let pErr = keep(waitEvent(x.c, 'error', { ms: 8000, desc: '重送之呼叫失敗' }))
            x.mc.stream.destroy()
            await pErr
            await pub('t/h23', 'mark-b', 1)
            await srv.waitAcks(id, 1)
            gate.resolve()
            await srv.waitAcks(id, 2)
        }
        finally {
            clk.restore()
        }
        assert.strict.deepStrictEqual(srv.acks.filter((a) => a.id === id).map((a) => JSON.parse(a.payload).__msg__).sort(), ['mark-a', 'mark-b'])
        await closeAndWaitOut(srv, x, id)
        assert.strictEqual(await capPCount(id), 0)
    })

    it('T-HM-24(H-07): 各則確認後即移除其交付紀錄, 同一連線持續收訊時紀錄不累積(QoS 1、2)', async function() {
        let srv = await newServer('t24')
        let pub = await newPub()
        let id = 'h-24'
        let gate = makeGate()
        let rec = makeRecorder((arg) => (arg.message === 'mark-hold' ? gate.pm : undefined))
        let x = await newClient(id, rec.handler)
        await x.c.subscribe('t/h24', 2)
        //取得本連線之交付紀錄: 以連線之stream為鍵存入WeakMap之Map
        let ids = null
        let proto = WeakMap.prototype
        let origSet = proto.set
        proto.set = function(k, v) {
            if (k === x.mc.stream && v instanceof Map) {
                ids = v
            }
            return origSet.call(this, k, v)
        }
        try {
            await pub('t/h24', 'm-0', 1)
            await srv.waitAcks(id, 1)
        }
        finally {
            proto.set = origSet
        }
        assert.ok(ids instanceof Map, '須取得交付紀錄')
        for (let i = 1; i <= 6; i++) {
            await pub('t/h24', `m-${i}`, i % 2 === 0 ? 1 : 2)
        }
        await srv.waitAcks(id, 7)
        assert.strictEqual(ids.size, 0, '確認後不留紀錄')
        //對照: 尚未確認者留有紀錄, 確認後移除
        await pub('t/h24', 'mark-hold', 1)
        await rec.waitMsg('mark-hold')
        assert.strictEqual(ids.size, 1, '未確認者留有紀錄')
        gate.resolve()
        await srv.waitAcks(id, 8)
        assert.strictEqual(ids.size, 0)
        assert.deepStrictEqual(rec.calls.map((c) => c.message), ['m-0', 'm-1', 'm-2', 'm-3', 'm-4', 'm-5', 'm-6', 'mark-hold'])
        await closeAndWaitOut(srv, x, id)
    })

    it('T-HM-12(H-09): message監聽器內clear()且有在途之本端發布時, clear()不待處理函數了結即返回', async function() {
        await newServer('t12-ev-out')
        let pub = await newPub()
        let id = 'h-12-ev-out'
        let gate0 = makeGate()
        let gate1 = makeGate()
        let rec = makeRecorder((arg) => (arg.message === 'mark-a' ? gate0.pm : gate1.pm))
        let x = await newClient(id, rec.handler)
        let pClear = null
        let listened = makeGate()
        x.c.on('message', (m) => {
            if (m.message === 'mark-target') {
                pClear = keep(x.c.clear())
                listened.resolve()
            }
        })
        await x.c.subscribe('t/h12', 1)
        await pub('t/h12', 'mark-a')
        await rec.waitCalls(1)
        let pData = waitData(x, (all) => all.includes('mark-target'), '用戶端收到target')
        await pub('t/h12', 'mark-target')
        await pData
        let pSent = new Promise((resolve) => {
            let origPublish = x.mc.publish
            x.mc.publish = function(...args) {
                let r = origPublish.apply(this, args)
                resolve()
                return r
            }
        })
        let pOwn = keep(x.c.publish('t/h12-own', 'own', 1))
        await guardPm(pSent, 5000, '在途發布已送出')
        gate0.resolve()
        await guardPm(listened.pm, 5000, 'message監聽器已呼叫clear')
        await guardPm(pClear, 8000, 'clear須不待處理函數了結')
        assert.strictEqual(rec.calls.length, 2, '本則仍呼叫處理函數')
        assert.strictEqual(await guardPm(pOwn, 5000, '在途發布之了結'), 'done')
    })

    it('T-HM-13(H-10): WPubsubClientComu不收handleMessage, 給了即拒絕建構且不連線; 未給與null照常', async function() {
        let spy = spyMqttConnect()
        try {
            let bad = [() => {}, async() => {}, 'x', 1, {}, false, 0, '']
            for (let v of bad) {
                assert.throws(
                    () => new WPubsubClientComu('svc', [], { url, port, token, handleMessage: v }),
                    (err) => err instanceof Error && err.message === msgComu,
                    `值=${typeof v}`,
                )
            }
            let o = { url, port, token }
            Object.defineProperty(o, 'handleMessage', {
                enumerable: true,
                get() {
                    throw new Error('boom-accessor')
                },
            })
            assert.throws(() => new WPubsubClientComu('svc', [], o), { message: msgComu })
            //先於WPubsubClient之檢查
            assert.throws(() => new WPubsubClientComu('svc', [], { url: 'x', handleMessage: () => {} }), { message: msgComu })
            //serviceName之保留前綴檢查在前
            assert.throws(
                () => new WPubsubClientComu('wpubsub/x', [], { url, port, token, handleMessage: () => {} }),
                { message: 'invalid serviceName: must be a string not starting with wpubsub/' },
            )
            assert.strictEqual(spy.calls, 0, '拒絕建構者不得連線')
        }
        finally {
            spy.restore()
        }

        await newServer('t13')
        for (let v of [undefined, null]) {
            let c = new WPubsubClientComu('svc', [], { url, port, token, handleMessage: v })
            clients.push(c)
            c.on('error', () => {})
            await waitEvent(c, 'connect', { ms: 15000 })
        }
    })

})
