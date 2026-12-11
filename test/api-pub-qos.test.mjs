import assert from 'assert'
import net from 'net'
import WPubsubClient from '../src/WPubsubClient.mjs'
import {
    guardPm,
    expectReject,
    getTmpDir,
    cleanDir,
    waitEvent,
    makeInbox,
    startServer
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): publish之qos引數只收0、1、2(未給為2), 其餘於送出前拒絕且連線不中斷, 對應規則帳本R-CLIENT-08
//規格: publish(topic, msg, qos)之qos(第3引數, 未給或undefined為2)須為數字0、1或2(與subscribe之qos同一判定); 否則於等待上線前reject固定訊息'invalid qos: must be one of 0, 1, 2'(不含引數之值),
//不送出任何封包、連線不中斷; topic之檢查先於qos; qos之檢查先於msg之處理(msg無法序列化而qos無效者報qos)
//修前mqtt.js對qos為3、-1、1.5、true、{}、函數、字串'x'與'3'等者以原生TypeError(Cannot read properties of undefined)reject; 對null、''、NaN、false、0n以qos 0送出, 對'1'、'2'、[1]、[2]、new Number(1)、new Number(2)、1n、2n以該qos送出(皆resolve, 不報錯);
//'0'、[0]、new Number(0)亦resolve但封包畸形(未送達, 同一連線上之下一個封包被broker誤判而斷線重連); 與subscribe之qos檢查不一致
describe('api-pub-qos', function() {

    this.timeout(120000)

    let port = 8782 //各測試檔須使用不同port
    let host = '127.0.0.1'
    let dir = getTmpDir('api-pub-qos')
    let url = 'mqtt://127.0.0.1'

    let mQos = 'invalid qos: must be one of 0, 1, 2'
    let mTopic = 'invalid topic: must be a non-empty string without + or # of at most 65535 bytes'

    let srv = null
    let clients = []
    let seq = 0

    let track = (c) => {
        clients.push(c)
        return c
    }

    //拒絕值之簡述(僅供斷言訊息, 不對不可讀之值做inspect)
    let brief = (e) => {
        return typeof e === 'string' ? e : String(e && e.message).slice(0, 200)
    }

    //pubs, server端收到該client之PUBLISH事件(依序; payload為msg, qos為封包之qos)
    let pubs = (c) => srv.events.filter((e) => e.type === 'publish' && e.clientId === c.id)

    //servedPub, 等到server端已收到該client發布之msg(先查紀錄, 無才等事件; 查與掛監聽之間無await, 不會漏), 回傳{ topic, payload, qos }
    //aedes於分送給訂閱者(emitPacket)之後才發出publish事件(callPublished, 各qos皆然), 故收到訂閱訊息時server端之紀錄可能尚未含該筆
    let servedPub = async(c, m) => {
        let has = pubs(c).find((e) => e.payload === m)
        if (has) {
            return has
        }
        let [, topic, payload, qos] = await waitEvent(srv.wps, 'publish', { pred: (id, tp, pl) => id === c.id && pl === m, ms: 5000, desc: `server端收到${m}` })
        return { topic, payload, qos }
    }

    //newClient, 建立WPubsubClient並等connect, 訂閱其專屬之keep主題(其後之發布皆至此主題, 以收件匣驗證往返); 回傳{ wpc, inbox, id, keep, st }
    //st為連線事件之計數: 連線不中斷即connect恆為1、close與offline恆為0
    let newClient = async() => {
        let id = `pq-${++seq}`
        let wpc = track(new WPubsubClient({ url, port, clientId: id, timeReconnect: 200 }))
        let st = { connect: 0, close: 0, offline: 0 }
        wpc.on('connect', () => {
            st.connect++
        })
        wpc.on('close', () => {
            st.close++
        })
        wpc.on('offline', () => {
            st.offline++
        })
        let inbox = makeInbox(wpc)
        await waitEvent(wpc, 'connect')
        let keep = `pq/keep/${id}`
        await guardPm(wpc.subscribe(keep, 1), 5000, 'keep之訂閱')
        return { wpc, inbox, id, keep, st }
    }

    //intact, 斷言連線未被中斷(事件計數、server端無該client之client-out)且既有訂閱照常(同一連線有效發布至keep主題並收到); 回傳該有效發布之payload
    //收到keep訊息時, 先前於同一連線送出之封包皆已由broker處理, 故其後之server端紀錄含先前送出之全部發布
    let intact = async(c, label) => {
        let payload = `intact-${++seq}`
        await guardPm(c.wpc.publish(c.keep, payload, 1), 5000, `${label}: 其後之發布`)
        await c.inbox.waitMatch((m) => m.topic === c.keep && m.message === payload, 5000)
        assert.deepStrictEqual(c.st, { connect: 1, close: 0, offline: 0 }, `${label}: 連線不得被中斷(connect/close/offline計數)`)
        assert.ok(!srv.events.some((e) => e.type === 'client-out' && e.clientId === c.id), `${label}: server端不得記錄該client斷線`)
        return payload
    }

    //reject, 斷言呼叫以固定訊息reject(訊息不含引數之值), 不同步拋出, 不送出(server端自此client新增之PUBLISH只有其後之兩筆有效發布); 其後連線仍完好
    //同一段socket資料內之封包, aedes並行處理, qos 2者須先持久化才發出publish事件而可晚於其後qos 1之有效發布,
    //故於intact(qos 1)之後再發一筆qos 2之有效發布並等其收尾(PUBCOMP, 先前之持久化操作依序完成), 才數筆數, 使以qos 2誤送出之錯誤實作(如'2'、[2]、2n)亦被抓到
    let reject = async(c, make, msg, label) => {
        let before = pubs(c).map((e) => e.payload)
        let pm = null
        try {
            pm = make()
        }
        catch (e) {
            assert.fail(`${label}: 不得同步拋出(${brief(e)})`)
        }
        let e = await expectReject(pm, 5000, label)
        assert.ok(e === msg, `${label}: 應reject「${msg}」, 實得「${brief(e)}」`)
        let ok = await intact(c, label)
        let bar = `bar-${++seq}`
        await guardPm(c.wpc.publish(c.keep, bar, 2), 5000, `${label}: qos 2之收尾發布`)
        await c.inbox.waitMatch((m) => m.topic === c.keep && m.message === bar, 5000)
        await servedPub(c, bar)
        let added = pubs(c).map((x) => x.payload).slice(before.length)
        assert.ok(added.length === 2 && added.includes(ok) && added.includes(bar), `${label}: 無效之qos不得送出任何發布(server端新增${added.length}筆, 應僅有其後之兩筆有效發布)`)
    }

    before(async function() {
        cleanDir(dir)
        srv = await startServer({ port, host, storage: `${dir}/db` })
    })

    afterEach(async function() {
        for (let c of clients.splice(0)) {
            await guardPm(c.clear(), 5000, 'clear').catch(() => {})
        }
    })

    after(async function() {
        await srv.wps.clear()
        cleanDir(dir)
    })

    it('T-PUBQ-01: qos為0、1、2(含-0)與未給(省略、undefined為2)照常發布且確已送出並收到(行為保持)', async function() {
        let c = await newClient()
        let cases = [
            ['qos 0', (t, m) => c.wpc.publish(t, m, 0), 0],
            ['qos 1', (t, m) => c.wpc.publish(t, m, 1), 1],
            ['qos 2', (t, m) => c.wpc.publish(t, m, 2), 2],
            ['qos -0(視同0)', (t, m) => c.wpc.publish(t, m, -0), 0],
            ['省略(預設2)', (t, m) => c.wpc.publish(t, m), 2],
            ['undefined(預設2)', (t, m) => c.wpc.publish(t, m, undefined), 2],
        ]
        for (let [name, run, qosSent] of cases) {
            let m = `ok-${++seq}`
            let res = await guardPm(run(c.keep, m), 5000, name)
            assert.ok(res === 'done', `${name}: 應resolve「done」, 實得「${brief(res)}」`)
            await c.inbox.waitMatch((x) => x.topic === c.keep && x.message === m, 5000)
            let e = await servedPub(c, m)
            assert.ok(e.qos === qosSent, `${name}: server端應收到qos ${qosSent}之發布, 實得qos ${e.qos}`)
            await intact(c, name) //其後之有效發布(qos 1)確認前列發布皆已由broker處理, 才數筆數
            let n = pubs(c).filter((x) => x.payload === m).length
            assert.ok(n === 1, `${name}: server端應只收到一筆, 實得${n}筆`)
        }
        await intact(c, '有效之qos')
    })

    //無效之qos: 修前為原生TypeError(3、'x'、'3'、-1、1.5、true、{}、函數等)或靜默resolve(null、''、NaN、false、0n以qos 0送出, '1'、'2'、[1]、[2]、包裝數字、bigint以該qos送出, '0'、[0]、new Number(0)則封包畸形), 本版一律於送出前reject固定訊息
    let bad = [
        ['null', () => null],
        ['字串"1"', () => '1'],
        ['字串"2"', () => '2'],
        ['字串"0"', () => '0'],
        ['字串"3"', () => '3'],
        ['字串"00"', () => '00'],
        ['字串"x"', () => 'x'],
        ['空字串', () => ''],
        ['3', () => 3],
        ['-1', () => -1],
        ['1.5', () => 1.5],
        ['NaN', () => NaN],
        ['Infinity', () => Infinity],
        ['-Infinity', () => -Infinity],
        ['true', () => true],
        ['false', () => false],
        ['空物件', () => ({})],
        ['空陣列', () => []],
        ['陣列[1]', () => [1]],
        ['陣列[0]', () => [0]],
        ['陣列[2]', () => [2]],
        ['陣列[1,2]', () => [1, 2]],
        ['包裝數字', () => new Number(1)], // eslint-disable-line no-new-wrappers
        ['包裝數字0', () => new Number(0)], // eslint-disable-line no-new-wrappers
        ['包裝數字2', () => new Number(2)], // eslint-disable-line no-new-wrappers
        ['包裝數字3', () => new Number(3)], // eslint-disable-line no-new-wrappers
        ['bigint 1n', () => 1n],
        ['bigint 0n', () => 0n],
        ['bigint 2n', () => 2n],
        ['bigint 3n', () => 3n],
        ['symbol', () => Symbol('q')],
        ['函數', () => () => {}],
        ['valueOf回1之物件', () => ({ valueOf: () => 1 })],
    ]
    for (let [name, make] of bad) {
        it(`T-PUBQ-02[${name}]: qos為${name}時reject固定訊息, 不送出, 連線不中斷`, async function() {
            let c = await newClient()
            await reject(c, () => c.wpc.publish(c.keep, `bad-${++seq}`, make()), mQos, name)
        })
    }

    it('T-PUBQ-03: 讀取即拋錯之qos(已撤銷之Proxy、取值或比對陷阱拋錯之Proxy、valueOf/toString/Symbol.toPrimitive拋錯之物件)亦以固定訊息reject(判定不轉型、不讀屬性), 連線不中斷', async function() {
        let c = await newClient()
        let boom = () => {
            throw new Error('boom')
        }
        let r = Proxy.revocable({}, {})
        r.revoke()
        let cases = [
            ['已撤銷之Proxy', () => r.proxy],
            ['各陷阱拋錯之Proxy', () => new Proxy({}, { get: boom, has: boom, getPrototypeOf: boom, ownKeys: boom })],
            ['轉型拋錯之物件', () => ({ valueOf: boom, toString: boom, [Symbol.toPrimitive]: boom })],
        ]
        for (let [name, make] of cases) {
            await reject(c, () => c.wpc.publish(c.keep, `bad-${++seq}`, make()), mQos, name)
        }
    })

    it('T-PUBQ-04: topic之檢查先於qos(topic無效且qos無效報topic); qos之檢查先於msg之處理(msg無法序列化而qos無效報qos, qos有效則維持原生TypeError)', async function() {
        let c = await newClient()
        for (let [name, make] of [
            ['空字串', () => ''],
            ['含+', () => 'pq/a/+'],
            ['含#', () => 'pq/#'],
            ['超長', () => 'z'.repeat(65536)],
            ['數字', () => 1],
            ['null', () => null],
            ['undefined', () => undefined],
        ]) {
            await reject(c, () => c.wpc.publish(make(), `bad-${++seq}`, 3), mTopic, `topic為${name}且qos為3`)
            await reject(c, () => c.wpc.publish(make(), `bad-${++seq}`, null), mTopic, `topic為${name}且qos為null`)
        }
        //msg無法序列化(循環參考): qos無效者先報qos且不送出
        let loop = {}
        loop.self = loop
        await reject(c, () => c.wpc.publish(c.keep, loop, 3), mQos, 'msg為循環參考且qos為3')
        await reject(c, () => c.wpc.publish(c.keep, loop, '1'), mQos, 'msg為循環參考且qos為字串')
        //qos有效而msg無法序列化: 維持原生TypeError(行為保持, 本版不處理msg), 不送出, 連線不中斷
        let before = pubs(c).length
        let e = await expectReject(c.wpc.publish(c.keep, loop, 1), 5000, 'msg為循環參考且qos為1')
        assert.ok(e instanceof TypeError, `msg為循環參考且qos為1: 應以原生TypeError reject, 實得「${brief(e)}」`)
        await intact(c, 'msg為循環參考且qos為1')
        assert.ok(pubs(c).length === before + 1, 'msg無法序列化不得送出任何發布(僅有其後之有效發布)')
    })

    //newLate, 取一個未被監聽之埠並建立連該埠之client(尚未上線); 回傳{ wpc, inbox, id, start }, start()於同一埠起broker(只起一次)
    let newLate = async(id, name) => {
        let p = await new Promise((resolve) => {
            let s = net.createServer()
            s.listen(0, host, () => {
                let n = s.address().port
                s.close(() => resolve(n))
            })
        })
        let wpc = track(new WPubsubClient({ url, port: p, clientId: id, timeReconnect: 100 }))
        let inbox = makeInbox(wpc)
        let late = null
        return {
            wpc,
            inbox,
            id,
            get srv() {
                return late
            },
            start: async() => {
                late = late || await startServer({ port: p, host, storage: `${dir}/${name}` })
                return late
            },
        }
    }

    it('T-PUBQ-05: 尚未上線時無效之qos即reject(不等待上線, 不於其後上線時送出)', async function() {
        let L = await newLate('pq-late', 'db-late')
        let keep = 'pq/late/keep'
        try {
            for (let [name, make] of [['null', () => null], ['3', () => 3], ['字串"1"', () => '1'], ['NaN', () => NaN], ['空物件', () => ({})], ['函數', () => () => {}]]) {
                let e = await expectReject(L.wpc.publish(keep, `late-bad-${name}`, make()), 3000, `尚未上線之qos為${name}`)
                assert.ok(e === mQos, `尚未上線之qos為${name}: 應reject「${mQos}」, 實得「${brief(e)}」`)
            }
            //topic無效而qos亦無效: 報topic
            let et = await expectReject(L.wpc.publish('', 'late-bad-topic', 3), 3000, '尚未上線之topic與qos皆無效')
            assert.ok(et === mTopic, `尚未上線之topic與qos皆無效: 應reject「${mTopic}」, 實得「${brief(et)}」`)

            //不於其後上線時送出: 於同一埠起broker使之上線, 其後之訂閱與發布照常往返, server端所收之PUBLISH只有上線後之那一個有效發布
            let online = waitEvent(L.wpc, 'connect', { desc: '其後上線', ms: 15000 })
            online.catch(() => {})
            let late = await L.start()
            await online
            await guardPm(L.wpc.subscribe(keep, 1), 5000, '上線後之訂閱')
            await guardPm(L.wpc.publish(keep, 'late-ok', 1), 5000, '上線後之發布')
            await L.inbox.waitMatch((m) => m.topic === keep && m.message === 'late-ok', 5000)
            assert.ok(!late.events.some((e) => e.type === 'client-out' && e.clientId === L.id), 'server端不得記錄該client斷線')
            let got = late.events.filter((e) => e.type === 'publish' && e.clientId === L.id).map((e) => e.payload)
            assert.deepStrictEqual(got, ['late-ok'], 'server端只應收到上線後之有效發布')
        }
        finally {
            let late = await L.start() //斷言失敗時仍啟動, 使等待上線之呼叫得以了結
            clients.splice(clients.indexOf(L.wpc), 1)
            await guardPm(L.wpc.clear(), 5000, 'clear').catch(() => {})
            await late.wps.clear()
        }
    })

    it('T-PUBQ-06: qos無效而被拒後, 同一client之其餘有效發布(qos 0、1、2、省略)與訂閱照常且順序不變(行為保持)', async function() {
        let c = await newClient()
        let n = 0
        let order = []
        for (let [name, make] of [['3', () => 3], ['字串"2"', () => '2'], ['null', () => null]]) {
            await reject(c, () => c.wpc.publish(c.keep, `bad-${++seq}`, make()), mQos, name)
            for (let q of [0, 1, 2, undefined]) {
                let m = `seq-${++n}`
                order.push(m)
                let res = q === undefined ? await guardPm(c.wpc.publish(c.keep, m), 5000, `其後之發布${m}`) : await guardPm(c.wpc.publish(c.keep, m, q), 5000, `其後之發布${m}`)
                assert.ok(res === 'done', `其後之發布${m}: 應resolve「done」, 實得「${brief(res)}」`)
            }
        }
        await c.inbox.waitMatch((x) => order.every((m) => c.inbox.msgs.some((y) => y.topic === c.keep && y.message === m)), 10000)
        let sent = pubs(c).map((e) => e.payload).filter((p) => String(p).startsWith('seq-'))
        assert.deepStrictEqual(sent, order, 'server端收到之有效發布應依呼叫順序且各一筆')
        await intact(c, '被拒之後')
    })

})
