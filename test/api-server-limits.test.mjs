import assert from 'assert/strict'
import fs from 'fs'
import net from 'net'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import WPubsubServer from '../src/WPubsubServer.mjs'
import WPubsubClient from '../src/WPubsubClient.mjs'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    guardPm,
    getTmpDir,
    cleanDir,
    captureBroker,
    waitEvent,
    startServer,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'
import { getFreePort } from './tools/childCommon.mjs'
import { encPacket, encRemLen, encField, encConnect, encPublish1, encPublish1Size, splitPackets, openRaw } from './tools/mqttRaw.mjs'


//整合測試(本機起broker與client, 不連外): 未設驗證之啟動提示、未宣告之選項鍵、單一封包大小上限與通過驗證前之收取量上限
//對應規則帳本R-AUTH-02(提示)、R-OPT-07(未宣告之鍵)、R-BROKER-11(大小上限); 埠一律以listen(0)取得之空埠, 只綁127.0.0.1
describe('api-server-limits', function() {

    this.timeout(60000)

    let host = '127.0.0.1'
    let url = 'mqtt://127.0.0.1'
    let token = 'token-for-limits'
    let dir = getTmpDir('api-server-limits')
    let nStorage = 0
    let newStorage = () => `${dir}/db${++nStorage}`

    let label = '[w-pubsub WPubsubServer] no verification is set, anyone who can connect can use this service; set opt.tokens to require it'
    let info = { fn: 'w-pubsub WPubsubServer', reason: 'noAuthenticate' }

    //closers, 各案所建之資源, 於afterEach依建立之相反順序關閉
    let closers = []

    //captureConsole, 攔截console五種輸出並原樣記錄引數
    let captureConsole = () => {
        let calls = []
        let names = ['log', 'warn', 'error', 'info', 'debug']
        let origs = names.map((n) => console[n])
        for (let n of names) {
            console[n] = (...args) => {
                calls.push([n, ...args])
            }
        }
        return {
            calls,
            restore: () => names.forEach((n, i) => {
                console[n] = origs[i]
            }),
        }
    }

    //newServer, 啟動伺服端並取得其broker
    let newServer = async(opt = {}) => {
        let port = await getFreePort()
        let cap = captureBroker()
        let srv = null
        try {
            srv = await startServer({ port, host, storage: newStorage(), funLog: () => {}, ...opt })
            closers.push(() => guardPm(srv.wps.clear(), 15000, 'server之clear'))
            await cap.ready()
        }
        finally {
            cap.restore()
        }
        return { ...srv, port, broker: cap.get() }
    }

    //watchConns, 記錄其後交給broker.handle之連線與authenticate之呼叫次數
    let watchConns = (broker) => {
        let st = { conns: [], nAuth: 0 }
        let handle = broker.handle
        broker.handle = (conn, req) => {
            st.conns.push(conn)
            return handle.call(broker, conn, req)
        }
        let authenticate = broker.authenticate
        broker.authenticate = function(...args) {
            st.nAuth++
            return authenticate.apply(this, args)
        }
        return st
    }

    //openTcp, 原始TCP連線(案末關閉)
    let openTcp = async(port) => {
        let r = await openRaw(port)
        closers.push(() => r.sock.destroy())
        return r
    }

    //until, 以事件迴圈逐輪檢查直到成立(逾15秒即拋錯, 僅防懸置)
    let until = async(f, desc) => {
        let t = Date.now()
        while (!f()) {
            assert.ok(Date.now() - t < 15000, `GUARD(${desc})`)
            await new Promise((resolve) => setImmediate(resolve))
        }
    }

    let connackOk = Buffer.from([0x20, 2, 0, 0])

    before(function() {
        cleanDir(dir)
        fs.mkdirSync(dir, { recursive: true })
    })

    after(function() {
        cleanDir(dir)
    })

    afterEach(async function() {
        for (let f of closers.splice(0).reverse()) {
            await f()
        }
    })

    //---- R-AUTH-02: 未設驗證之啟動提示 ----

    //startNotice, 建立伺服端並記錄其funLog引數與console輸出, 至server-listen(或server-error)為止; 另記錄net.Server.listen被呼叫當下已提示之次數
    let startNotice = async(opt, { port = null, name = 'server-listen' } = {}) => {
        let logs = []
        let nAtListen = null
        let cap = captureConsole()
        let origListen = net.Server.prototype.listen
        let p = port === null ? await getFreePort() : port
        let o = { port: p, host, storage: newStorage(), ...opt(logs) }
        net.Server.prototype.listen = function(...args) {
            nAtListen = logs.length + cap.calls.length
            return origListen.apply(this, args)
        }
        let wps = null
        let ev = null
        try {
            wps = new WPubsubServer(o)
            ev = await waitEvent(wps, name)
        }
        finally {
            net.Server.prototype.listen = origListen
            cap.restore()
            if (wps) {
                await guardPm(wps.clear(), 15000, 'server之clear')
            }
        }
        return { logs, con: cap.calls, nAtListen, ev }
    }

    for (let [desc, extra] of [
        ['未給', {}],
        ['undefined', { tokens: undefined }],
        ['null', { tokens: null }],
        ['空陣列', { tokens: [] }],
    ]) {
        it(`T-NOTICE-01[${desc}]: 沒有任何token時, 於開始監聽前固定提示恰一次(不受opt.debug控制), 交給opt.funLog恰2個引數, 不寫console`, async function() {
            let r = await startNotice((logs) => ({ ...extra, funLog: (...args) => logs.push(args) }))
            assert.deepStrictEqual(r.logs, [[label, info]])
            assert.deepStrictEqual(r.con, [])
            assert.strictEqual(r.nAtListen, 1, '提示須先於監聽')
        })
    }

    it('T-NOTICE-02: 未給opt.funLog(或非函數)者以console.warn輸出同一標籤與摘要恰一次', async function() {
        for (let extra of [{}, { funLog: 'x' }, { funLog: null }, { debug: true }]) {
            let r = await startNotice(() => extra)
            assert.deepStrictEqual(r.con, [['warn', label, info]], JSON.stringify(extra))
            assert.strictEqual(r.nAtListen, 1)
        }
    })

    it('T-NOTICE-03: 有給opt.tokens者不提示(含opt.debug為true)', async function() {
        for (let debug of [false, true]) {
            let r = await startNotice((logs) => ({ tokens: [token], debug, funLog: (...args) => logs.push(args) }))
            assert.deepStrictEqual(r.logs, [])
            assert.deepStrictEqual(r.con, [])
            let r2 = await startNotice(() => ({ tokens: [token], debug }))
            assert.deepStrictEqual(r2.con, [])
        }
    })

    it('T-NOTICE-04: opt.funLog於提示時拋錯或回傳被reject, 伺服端照常開始監聽, 無未處理之拒絕', async function() {
        let unhandled = []
        let on = (err) => unhandled.push(err)
        process.on('unhandledRejection', on)
        try {
            for (let bAsync of [false, true]) {
                let n = 0
                let r = await startNotice(() => ({
                    funLog: () => {
                        n++
                        if (bAsync) {
                            return Promise.reject(new Error('log-reject'))
                        }
                        throw new Error('log-throw')
                    }
                }))
                assert.strictEqual(n, 1)
                assert.strictEqual(typeof r.ev[0].port, 'number', '須已監聽')
                assert.deepStrictEqual(r.con, [])
            }
            await new Promise((resolve) => setImmediate(resolve))
            assert.deepStrictEqual(unhandled, [])
        }
        finally {
            process.off('unhandledRejection', on)
        }
    })

    it('T-NOTICE-05: 選項無效而拒絕建構者不提示; 選項有效而埠被占用者仍提示一次', async function() {
        let port = await getFreePort()
        for (let [bad, msg] of [
            [{ maxMessageBytes: 0 }, 'invalid opt.maxMessageBytes: must be an integer from 1 to 2147483647'],
            [{ maxSubscriptions: -1 }, 'invalid opt.maxSubscriptions: must be a non-negative integer'],
        ]) {
            let logs = []
            assert.throws(() => new WPubsubServer({ port, host, storage: newStorage(), funLog: (...args) => logs.push(args), ...bad }), { message: msg })
            assert.deepStrictEqual(logs, [])
        }

        let blocker = net.createServer()
        await new Promise((resolve) => blocker.listen(0, host, resolve))
        try {
            let r = await startNotice((logs) => ({ funLog: (...args) => logs.push(args) }), { port: blocker.address().port, name: 'server-error' })
            assert.strictEqual(r.ev[0].code, 'EADDRINUSE')
            assert.deepStrictEqual(r.logs, [[label, info]])
        }
        finally {
            await new Promise((resolve) => blocker.close(resolve))
        }
    })

    //---- R-OPT-07: 未宣告之選項鍵 ----

    //unknownOf, 未宣告鍵之提示(funLog之2引數)
    let unknownOf = (tag, ...keys) => keys.map((key) => [`[${tag}] invalid opt.${key}: unknown option, ignored`, { fn: tag, reason: 'unknown', key }])

    //optsAll, 三個建構子各自宣告之全部鍵(值皆有效); 對照README與JSDoc
    let optServerAll = (port) => ({ port, host, storage: newStorage(), tokens: [token], maxSubscriptions: 1000, maxMessageBytes: 104857600, stallTimeoutMs: 20000, debug: true })
    let optClientAll = (port) => ({ url, port, token, clientId: 'lim-known', timeReconnect: 300, maxMessageBytes: 104857600, handleMessage: () => {}, debug: true })

    it('T-KNOWN-01: opt.debug為true時, 伺服端對未宣告之鍵(如拼錯之token)以固定訊息提示且照常啟動; 已宣告之鍵皆不提示', async function() {
        getOptReader.resetWarned()
        let logs = []
        let srv = await newServer({ ...optServerAll(await getFreePort()), funLog: (...args) => logs.push(args) })
        assert.deepStrictEqual(logs, [], '全部已宣告之鍵不提示')
        assert.strictEqual(srv.errors.length, 0)

        logs = []
        await newServer({ token: 'SECRET-VALUE', maxMessageByte: 5, debug: true, funLog: (...args) => logs.push(args) })
        assert.deepStrictEqual(logs, [...unknownOf('w-pubsub WPubsubServer', 'token', 'maxMessageByte'), [label, info]])
        assert.ok(!JSON.stringify(logs).includes('SECRET-VALUE'))

        //opt.debug非true者不提示未宣告之鍵
        getOptReader.resetWarned()
        logs = []
        await newServer({ tokens: [token], typo: 1, funLog: (...args) => logs.push(args) })
        assert.deepStrictEqual(logs, [])
    })

    it('T-KNOWN-02: opt.debug為true時, WPubsubClient對未宣告之鍵提示(opt.timeout不屬其鍵); 已宣告之鍵皆不提示', async function() {
        getOptReader.resetWarned()
        let srv = await newServer({ tokens: [token] })
        let logs = []
        let funLog = (...args) => logs.push(args)
        let make = async(opt) => {
            let c = await startClientConnected(opt)
            await guardPm(c.wpc.clear(), 10000, 'client之clear')
        }
        await make({ ...optClientAll(srv.port), funLog })
        assert.deepStrictEqual(logs, [])
        await make({ url, port: srv.port, token, tokens: ['SECRET-VALUE'], timeout: 5, debug: true, funLog })
        assert.deepStrictEqual(logs, unknownOf('w-pubsub WPubsubClient', 'tokens', 'timeout'))
    })

    it('T-KNOWN-03: WPubsubClientComu原樣轉交opt而未宣告之鍵只由本層提示一次, opt.timeout與WPubsubClient之各鍵不提示; 同一opt其後直接交給WPubsubClient者照常提示', async function() {
        getOptReader.resetWarned()
        let srv = await newServer({ tokens: [token] })
        let logs = []
        let funLog = (...args) => logs.push(args)
        let make = async(C, ...args) => {
            let c = new C(...args)
            await waitEvent(c, 'connect')
            await guardPm(c.clear(), 10000, 'client之clear')
        }
        let { handleMessage, ...optAll } = optClientAll(srv.port) //handleMessage不收(另行拒絕)
        assert.strictEqual(typeof handleMessage, 'function')
        await make(WPubsubClientComu, 'lim-svc', [], { ...optAll, timeout: 1000, funLog })
        assert.deepStrictEqual(logs, [])

        let opt = { url, port: srv.port, token, timeOut: 5, debug: true, funLog }
        await make(WPubsubClientComu, 'lim-svc', [], opt)
        assert.deepStrictEqual(logs, unknownOf('w-pubsub WPubsubClientComu', 'timeOut'))
        await make(WPubsubClient, opt)
        assert.deepStrictEqual(logs, [...unknownOf('w-pubsub WPubsubClientComu', 'timeOut'), ...unknownOf('w-pubsub WPubsubClient', 'timeOut')])

        //建構失敗者之登記亦須移除
        let optBad = { url: 'x', port: srv.port, typo: 1 }
        assert.throws(() => new WPubsubClientComu('lim-svc', [], optBad), { message: 'invalid opt.url: must be <protocol>://<host> without port, path, query or hash (use opt.port)' })
        getOptReader.resetWarned()
        logs = []
        optBad.debug = true
        optBad.funLog = funLog
        assert.throws(() => new WPubsubClient(optBad))
        assert.deepStrictEqual(logs, unknownOf('w-pubsub WPubsubClient', 'typo'))
    })

    it('T-KNOWN-04: reqServiceFunc之optReq於debug為true時提示未宣告之鍵, timeout與onTrace不提示', async function() {
        getOptReader.resetWarned()
        let srv = await newServer({ tokens: [token] })
        let c = new WPubsubClientComu('lim-svc4', ['f'], { url, port: srv.port, token, clientId: 'lim-k4', timeReconnect: 300 })
        closers.push(() => guardPm(c.clear(), 10000, 'client之clear'))
        c.on('procFun', ({ pm }) => pm.resolve('ok'))
        await waitEvent(c, 'connect')
        let logs = []
        let funLog = (...args) => logs.push(args)
        assert.strictEqual(await c.reqServiceFunc('lim-svc4', 'f', {}, { timeout: 9000, onTrace: () => {}, debug: true, funLog }), 'ok')
        assert.deepStrictEqual(logs, [])
        assert.strictEqual(await c.reqServiceFunc('lim-svc4', 'f', {}, { timeOut: 1, debug: true, funLog }), 'ok')
        assert.deepStrictEqual(logs, unknownOf('w-pubsub WPubsubClientComu reqServiceFunc', 'timeOut'))
    })

    //---- R-BROKER-11: 單一封包大小上限 ----

    it('T-MAXMSG-01: opt.maxMessageBytes未給、undefined、null為104857600; 1、數字字串、2147483647照用', async function() {
        for (let [desc, extra, expect] of [
            ['未給', {}, 104857600],
            ['undefined', { maxMessageBytes: undefined }, 104857600],
            ['null', { maxMessageBytes: null }, 104857600],
            ['1', { maxMessageBytes: 1 }, 1],
            ['字串4096', { maxMessageBytes: '4096' }, 4096],
            ['2147483647', { maxMessageBytes: 2147483647 }, 2147483647],
        ]) {
            let srv = await newServer(extra)
            assert.strictEqual(srv.broker.maximumPacketSize, expect, desc)
        }
    })

    it('T-MAXMSG-02: opt.maxMessageBytes給了而無效(含讀取拋錯)即拒絕建構, 訊息固定不帶值, 不監聽亦不建立storage', async function() {
        let port = await getFreePort()
        let thrower = Object.defineProperty({}, 'maxMessageBytes', {
            get() {
                throw new Error('boom')
            },
            enumerable: true,
        })
        let nListen = 0
        let orig = net.Server.prototype.listen
        net.Server.prototype.listen = function() {
            nListen++
            return this
        }
        try {
            for (let v of [0, -1, 1.5, 'x', '', 2147483648, 4294967297, Infinity, NaN, true, {}, [5], thrower]) {
                let storage = newStorage()
                let opt = v === thrower ? thrower : { maxMessageBytes: v }
                Object.assign(opt, { port, host, storage, tokens: [token] })
                assert.throws(() => new WPubsubServer(opt), { message: 'invalid opt.maxMessageBytes: must be an integer from 1 to 2147483647' }, String(typeof v))
                await new Promise((resolve) => setImmediate(resolve))
                assert.ok(!fs.existsSync(storage), '拋錯前不得建立storage')
            }
        }
        finally {
            net.Server.prototype.listen = orig
        }
        assert.strictEqual(nListen, 0)
    })

    it('T-MAXMSG-03: 發布封包之線上大小恰為上限者照收並派發, 多1位元組者中斷該連線、不派發、以client-error通知; 其他連線不受影響, 伺服端送出者不受限', async function() {
        let max = 1000
        let srv = await newServer({ tokens: [token], maxMessageBytes: max })
        let sub = await openTcp(srv.port)
        sub.write(encConnect({ clientId: 'lim-sub', username: token }))
        await sub.waitBytes(4)
        sub.write(encPacket(0x82, Buffer.from([0, 1, 0, 3, 0x6c, 0x2f, 0x74, 0]))) //SUBSCRIBE l/t, QoS 0
        await sub.waitBytes(9) //CONNACK 4 + SUBACK 5
        assert.deepStrictEqual(sub.bytes().subarray(4), Buffer.from([0x90, 3, 0, 1, 0]))

        //恰為上限
        let ok = await openTcp(srv.port)
        ok.write(encConnect({ clientId: 'lim-ok', username: token }))
        await ok.waitBytes(4)
        let pkt = encPublish1Size('l/t', 7, max)
        assert.strictEqual(pkt.length, 1000)
        ok.write(pkt)
        await ok.waitBytes(8)
        assert.deepStrictEqual(ok.bytes().subarray(4), Buffer.from([0x40, 2, 0, 7]), 'PUBACK')
        await sub.waitBytes(9 + 998) //轉送為QoS 0(少2位元組之封包識別碼)

        //多1位元組
        let bad = await openTcp(srv.port)
        bad.write(encConnect({ clientId: 'lim-bad', username: token }))
        await bad.waitBytes(4)
        let pkt2 = encPublish1Size('l/t', 8, max + 1)
        assert.strictEqual(pkt2.length, 1001)
        bad.write(pkt2)
        await bad.waitClose()
        assert.deepStrictEqual(bad.bytes(), connackOk, '不得有PUBACK')
        let errs = srv.errors.filter((e) => e.type === 'client-error')
        assert.deepStrictEqual(errs.map((e) => [e.clientId, e.err.message]), [['lim-bad', 'packet too large']])

        //其後同一伺服端照常: 由伺服端送出大於上限者(以broker直接發布)訂閱者照收, 且其前未收到被拒之訊息
        assert.ok(!ok.isClosed() && !sub.isClosed())
        srv.broker.publish({ topic: 'l/t', payload: Buffer.alloc(5000, 'b'), qos: 0, retain: false }, () => {})
        let all = await sub.waitBytes(9 + 998 + 5008)
        assert.strictEqual(all.length, 9 + 998 + 5008)
        assert.strictEqual(srv.events.filter((e) => e.type === 'publish').length, 1, '只派發未超過者')
    })

    it('T-MAXMSG-04: 於固定標頭宣告之長度超過上限即中斷, 不待收完', async function() {
        let srv = await newServer({ tokens: [token], maxMessageBytes: 1000 })
        let c = await openTcp(srv.port)
        c.write(encConnect({ clientId: 'lim-decl', username: token }))
        await c.waitBytes(4)
        c.write(Buffer.concat([Buffer.from([0x32]), encRemLen(5000), Buffer.from([0, 3, 0x6c])])) //只送出開頭
        await c.waitClose()
        assert.deepStrictEqual(srv.errors.map((e) => [e.type, e.err.message]), [['client-error', 'packet too large']])
    })

    it('T-MAXMSG-05: 上限亦適用於連線封包: 恰為上限者連上, 多1位元組者(帶有效token)連不上且不進行驗證', async function() {
        let pkt = encConnect({ clientId: 'lim-con', username: token })
        for (let [max, bOk] of [[pkt.length, true], [pkt.length - 1, false]]) {
            let srv = await newServer({ tokens: [token], maxMessageBytes: max })
            let st = watchConns(srv.broker)
            let c = await openTcp(srv.port)
            c.write(pkt)
            if (bOk) {
                assert.deepStrictEqual(await c.waitBytes(4), connackOk)
                assert.strictEqual(st.nAuth, 1)
            }
            else {
                await c.waitClose()
                assert.strictEqual(c.bytes().length, 0)
                assert.strictEqual(st.nAuth, 0)
            }
        }
    })

    //---- R-BROKER-11: 通過驗證前之收取量上限 ----

    for (let bToken of [true, false]) {
        it(`T-PREAUTH-01[${bToken ? '有' : '無'}tokens]: 未送完之連線封包累計恰524288位元組者不中斷, 多1位元組即中斷; 不回覆任何封包, 不進行驗證`, async function() {
            let srv = await newServer(bToken ? { tokens: [token] } : {})
            let st = watchConns(srv.broker)
            let c = await openTcp(srv.port)
            let head = Buffer.concat([Buffer.from([0x10]), encRemLen(2000000)]) //宣告之長度低於opt.maxMessageBytes
            c.write(Buffer.concat([head, Buffer.alloc(524288 - head.length)]))
            await until(() => st.conns.length === 1 && st.conns[0].bytesRead === 524288 && st.conns[0].readableLength === 0, '伺服端讀完524288位元組')
            await new Promise((resolve) => setImmediate(resolve))
            assert.strictEqual(st.conns[0].destroyed, false, '恰為上限者不得中斷')
            c.write(Buffer.alloc(1))
            await c.waitClose()
            assert.strictEqual(st.conns[0].destroyed, true)
            assert.strictEqual(c.bytes().length, 0)
            assert.strictEqual(st.nAuth, 0)
            assert.deepStrictEqual(srv.events, [])

            //其後之連線照常
            let ok = await startClientConnected({ url, port: srv.port, token, clientId: 'lim-after', timeReconnect: 300 })
            await guardPm(ok.wpc.clear(), 10000, 'client之clear')
        })
    }

    it('T-PREAUTH-02: 五個欄位皆達65535位元組之連線封包(共327,699位元組)通過; 通過後之收取量不受此上限', async function() {
        let long = (ch) => ch.repeat(65535)
        let srv = await newServer({ tokens: [long('u')] })
        let c = await openTcp(srv.port)
        let pkt = encConnect({ clientId: long('c'), username: long('u'), password: long('p'), will: { topic: long('w'), payload: long('m') } })
        assert.strictEqual(pkt.length, 327699)
        c.write(pkt)
        assert.deepStrictEqual(await c.waitBytes(4), connackOk)
        c.write(encPublish1('l/big', 9, Buffer.alloc(1048576, 'z')))
        assert.deepStrictEqual((await c.waitBytes(8)).subarray(4), Buffer.from([0x40, 2, 0, 9]))
        assert.ok(!c.isClosed())
        c.write(Buffer.from([0xe0, 0])) //DISCONNECT(不發布遺囑)
        await c.waitClose()
    })

    it('T-PREAUTH-04: 不等CONNACK, 與CONNECT同一次送出之大訊息不計入通過驗證前之上限, 每次皆得CONNACK與PUBACK', async function() {
        let srv = await newServer({ tokens: [token] })
        for (let [i, size] of [600000, 1048576, 5000000].entries()) {
            for (let j = 0; j < 6; j++) { //修前依讀取之時序約七成中斷, 故各送6次
                let c = await openTcp(srv.port)
                c.write(Buffer.concat([encConnect({ clientId: `lim-pipe-${i}-${j}`, username: token }), encPublish1('l/pipe', 9, Buffer.alloc(size, 'z'))]))
                assert.deepStrictEqual(await c.waitBytes(8), Buffer.concat([connackOk, Buffer.from([0x40, 2, 0, 9])]), `${size}[${j}]`)
                c.write(Buffer.from([0xe0, 0]))
                await c.waitClose()
            }
        }
    })

    it('T-PREAUTH-05: 通過驗證前取得資料恰4096次者不中斷, 再多1次即中斷; 通過後不受此限', async function() {
        let srv = await newServer({ tokens: [token] })
        let st = watchConns(srv.broker)
        let c = await openTcp(srv.port)
        c.sock.setNoDelay(true)

        //sendAt, 送出一段並等伺服端取走, 使每段各為一次
        let sum = 0
        let sendAt = async(b) => {
            sum += b.length
            c.write(b)
            let t = Date.now()
            while (!(st.conns.length === 1 && st.conns[0].bytesRead === sum && st.conns[0].readableLength === 0)) {
                assert.ok(Date.now() - t < 15000, `伺服端未取走第${sum}位元組`)
                await new Promise((resolve) => setImmediate(resolve))
            }
        }
        await sendAt(Buffer.concat([Buffer.from([0x10]), encRemLen(2000000)]))
        for (let i = 1; i < 4096; i++) {
            await sendAt(Buffer.alloc(1))
        }
        await new Promise((resolve) => setImmediate(resolve))
        assert.strictEqual(st.conns[0].destroyed, false, '恰為上限者不得中斷')
        c.write(Buffer.alloc(1))
        await c.waitClose()
        assert.strictEqual(c.bytes().length, 0)
        assert.strictEqual(st.nAuth, 0)
        assert.deepStrictEqual(srv.events, [])

        //通過後以小段送出者照收
        let c2 = await openTcp(srv.port)
        c2.sock.setNoDelay(true)
        c2.write(encConnect({ clientId: 'lim-small', username: token }))
        assert.deepStrictEqual(await c2.waitBytes(4), connackOk)
        let pkt = encPublish1('l/small', 9, Buffer.alloc(4300, 'z'))
        let base = st.conns[1].bytesRead
        for (let i = 0; i < pkt.length; i++) {
            c2.write(pkt.subarray(i, i + 1))
            while (st.conns[1].bytesRead < base + i + 1) {
                await new Promise((resolve) => setImmediate(resolve))
            }
        }
        assert.deepStrictEqual((await c2.waitBytes(8)).subarray(4), Buffer.from([0x40, 2, 0, 9]))
        c2.write(Buffer.from([0xe0, 0]))
        await c2.waitClose()
    })

    //encSubscribe1, 單一過濾式、QoS 1之SUBSCRIBE; encBatch, 不等CONNACK而與CONNECT同一次送出者: 訂閱自己之主題後發布n則QoS 1(識別碼1~n)
    let encSubscribe1 = (id, filter) => encPacket(0x82, Buffer.concat([Buffer.from([id >> 8, id & 255]), encField(filter), Buffer.from([1])]))
    let encBatch = (clientId, n, opt = {}) => Buffer.concat([
        encConnect({ clientId, username: token, ...opt }),
        encSubscribe1(60000, `${clientId}/#`),
        ...Array.from({ length: n }, (_, i) => encPublish1(`${clientId}/x`, i + 1, `m${i + 1}`)),
    ])
    let idsOf = (packets, first) => packets.filter((b) => b[0] === first).map((b) => b.readUInt16BE(2))

    it('T-PREAUTH-06: 不等CONNACK即接著送出之訂閱與40則發布, 通過驗證後依送出之順序全部執行: 先回CONNACK, 其後為SUBACK與各則之PUBACK, 自己之訂閱依序收到各則', async function() {
        let srv = await newServer({ tokens: [token] })
        let c = await openTcp(srv.port)
        c.write(encBatch('lim-order', 40))
        let get = () => splitPackets(c.bytes()).packets
        await until(() => idsOf(get(), 0x40).length === 40 && get().filter((b) => b[0] === 0x32).length === 40, '收齊40則PUBACK與訊息')
        let packets = get()
        assert.ok(packets[0].equals(connackOk), '首個封包為CONNACK')
        let ids = Array.from({ length: 40 }, (_, i) => i + 1)
        assert.deepStrictEqual(idsOf(packets, 0x90), [60000])
        assert.deepStrictEqual(idsOf(packets, 0x40), ids)
        let n = Buffer.byteLength('lim-order/x') + 2
        assert.deepStrictEqual(packets.filter((b) => b[0] === 0x32).map((b) => b.subarray(2 + n + 2).toString()), ids.map((i) => `m${i}`))
        assert.strictEqual(packets.length, 1 + 1 + 40 + 40)
        let nPub = () => srv.events.filter((e) => e.type === 'publish').length
        await until(() => nPub() >= 40, '40則之publish事件') //該事件於送達訂閱者之後才派發
        assert.strictEqual(nPub(), 40)
        assert.deepStrictEqual(srv.errors, [])
    })

    for (let [name, opt, code] of [
        ['token錯誤', { username: 'wrong' }, 4],
        ['未帶token', { username: undefined }, 4],
        ['遺囑未獲授權', { will: { topic: '$SYS/x', payload: 'w' } }, 5],
        ['遺囑主題無效', { will: { topic: '#', payload: 'w' } }, 5],
    ]) {
        it(`T-PREAUTH-07[${name}]: 被拒絕之連線於同一次送出之訂閱與發布一則都不執行, 只回CONNACK returnCode ${code}`, async function() {
            let srv = await newServer({ tokens: [token] })
            let cap = []
            srv.broker.mq.on('lim-deny/x', (packet, cb) => {
                cap.push(packet.topic)
                cb()
            })
            let c = await openTcp(srv.port)
            c.write(encBatch('lim-deny', 40, opt))
            await c.waitClose()
            assert.deepStrictEqual([...c.bytes()], [0x20, 2, 0, code])

            //屏障: 其後之連線照常發布並由上列監聽收到
            let ok = await openTcp(srv.port)
            ok.write(Buffer.concat([encConnect({ clientId: 'lim-fence', username: token }), encPublish1('lim-deny/x', 1, 'fence')]))
            await ok.waitBytes(8)
            await until(() => srv.events.some((e) => e.type === 'publish'), '屏障之publish事件')
            assert.strictEqual(cap.length, 1)
            assert.deepStrictEqual(srv.events.filter((e) => e.type !== 'client-out').map((e) => [e.type, e.clientId]), [['client-in', 'lim-fence'], ['publish', 'lim-fence']])
            assert.deepStrictEqual(await srv.broker.persistence.subscriptionsByClient({ id: 'lim-deny' }), [])
        })
    }

    it('T-PREAUTH-08: 與CONNECT同一次送達之其後封包至多42則: 恰42則者全部執行, 43則者不回CONNACK即中斷且一則都不執行', async function() {
        let srv = await newServer({ tokens: [token] })
        let ok = await openTcp(srv.port)
        ok.write(encBatch('lim-q42', 41)) //另有1則SUBSCRIBE
        await until(() => idsOf(splitPackets(ok.bytes()).packets, 0x40).length === 41, '收齊41則PUBACK')
        assert.strictEqual(ok.isClosed(), false)

        let bad = await openTcp(srv.port)
        bad.write(encBatch('lim-q43', 42))
        await bad.waitClose()
        assert.strictEqual(bad.bytes().length, 0)
        assert.deepStrictEqual(srv.events.filter((e) => e.clientId === 'lim-q43'), [])
        await until(() => srv.events.filter((e) => e.type === 'publish').length >= 41, '41則之publish事件')
        assert.strictEqual(srv.events.filter((e) => e.type === 'publish').length, 41)
    })

    it('T-PREAUTH-09: 驗證進行中不再讀取: 其間送來之2,000,000位元組至多取入傳輸層之緩衝(遠低於通過驗證前之上限), 通過後照常處理', async function() {
        let srv = await newServer({ tokens: [token] })
        let st = watchConns(srv.broker)
        let authenticate = srv.broker.authenticate
        let go = null
        srv.broker.authenticate = function(...args) {
            go = () => authenticate.apply(this, args)
        }
        let c = await openTcp(srv.port)
        c.write(encConnect({ clientId: 'lim-hold', username: token }))
        await until(() => go !== null, '開始驗證')
        c.write(encPublish1('l/hold', 9, Buffer.alloc(2000000, 'z')))
        let conn = st.conns[0]
        await until(() => conn.readableLength >= conn.readableHighWaterMark, '緩衝填滿')
        for (let i = 0; i < 200; i++) { //其後仍不再增加
            await new Promise((resolve) => setImmediate(resolve))
        }
        assert.ok(conn.bytesRead < 262144, `驗證期間已讀入${conn.bytesRead}位元組`)
        assert.strictEqual(c.isClosed(), false)
        go()
        assert.deepStrictEqual(await c.waitBytes(8), Buffer.concat([connackOk, Buffer.from([0x40, 2, 0, 9])]))
    })

    it('T-PREAUTH-03: 以錯誤token連線者照舊回returnCode 4並關閉(行為保持)', async function() {
        let srv = await newServer({ tokens: [token] })
        let c = await openTcp(srv.port)
        c.write(encConnect({ clientId: 'lim-wrong', username: 'wrong' }))
        await c.waitClose()
        assert.deepStrictEqual(c.bytes(), Buffer.from([0x20, 2, 0, 4]))
    })

})
