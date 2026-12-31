import assert from 'assert/strict'
import mqtt from 'mqtt'
import WPubsubServer from '../src/WPubsubServer.mjs'
import WPubsubClient from '../src/WPubsubClient.mjs'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    guardPm,
    expectReject,
    captureLog,
    spyMqttConnect,
    getTmpDir,
    cleanDir,
    waitEvent,
    waitServerSubscribed,
    startServer,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'
import { getFreePort } from './tools/childCommon.mjs'


//整合測試(本機起broker與client, 不連外): 送出前之檢查——呼叫當下即取內容與判定、clear()後之固定拒絕值、opt.maxMessageBytes、字串格式、逾時之請求不發布
//對應規則帳本R-CLIENT-10、R-CLIENT-11、R-CLIENT-12、R-CLIENT-13、R-COMU-06; 埠以listen(0)取得之空埠, 只綁127.0.0.1
describe('api-publish-guard', function() {

    this.timeout(60000)

    let host = '127.0.0.1'
    let url = 'mqtt://127.0.0.1'
    let token = 'token-for-publish-guard'
    let dir = getTmpDir('api-publish-guard')
    let nStorage = 0
    let closers = []

    let msgForm = (name) => `invalid ${name}: must be a well-formed string`
    let msgSize = (name) => `invalid ${name}: must make a packet of at most opt.maxMessageBytes bytes`

    let newServer = async(opt = {}) => {
        let port = opt.port || await getFreePort()
        let srv = await startServer({ port, host, storage: `${dir}/db${++nStorage}`, tokens: [token], ...opt })
        closers.push(() => guardPm(srv.wps.clear(), 10000, 'server之clear'))
        return { ...srv, port }
    }

    let track = (c) => {
        closers.push(() => guardPm(c.clear(), 10000, 'client之clear'))
        return c
    }

    let newClient = async(port, clientId, opt = {}) => {
        let c = await startClientConnected({ url, port, token, clientId, timeReconnect: 100, ...opt })
        track(c.wpc)
        return c
    }

    //newOffline, 連不上之用戶端(埠無人監聽)
    let newOffline = async(C = WPubsubClient, ...args) => {
        let port = await getFreePort()
        let opt = { url, port, token, clientId: 'pg-off', timeReconnect: 100 }
        return track(C === WPubsubClientComu ? new C(...args, opt) : new C(opt))
    }

    //spyPublish, 記錄交給mqtt.js之發布(主題)
    let spyPublish = () => {
        let topics = []
        let orig = mqtt.MqttClient.prototype.publish
        mqtt.MqttClient.prototype.publish = function(topic, ...rest) {
            topics.push(topic)
            return orig.call(this, topic, ...rest)
        }
        closers.push(() => {
            mqtt.MqttClient.prototype.publish = orig
        })
        return topics
    }

    before(function() {
        cleanDir(dir)
    })

    after(function() {
        cleanDir(dir)
    })

    afterEach(async function() {
        for (let f of closers.splice(0).reverse()) {
            await f()
        }
    })

    //---- R-CLIENT-11: 內容取呼叫當下 ----

    it('T-PG-01: 離線期間發布, 送出者為各次呼叫當下之內容(其後改寫同一物件不影響)', async function() {
        let port = await getFreePort()
        let c = track(new WPubsubClient({ url, port, token, clientId: 'pg-01', timeReconnect: 100 }))
        let got = []
        c.on('message', (m) => got.push(m.message))
        let pmSub = c.subscribe('pg/01', 1)
        let msg = { seq: 1, sub: { list: [1] } }
        let pms = [c.publish('pg/01', msg, 1)]
        msg.seq = 2
        msg.sub.list.push(2)
        pms.push(c.publish('pg/01', msg, 1))
        msg.seq = 3
        await newServer({ port })
        await guardPm(Promise.all([pmSub, ...pms]), 15000, '上線後完成')
        let t = Date.now()
        while (got.length < 2 && Date.now() - t < 10000) {
            await new Promise((resolve) => setImmediate(resolve))
        }
        assert.deepStrictEqual(got.sort((a, b) => a.seq - b.seq), [{ seq: 1, sub: { list: [1] } }, { seq: 2, sub: { list: [1, 2] } }])
    })

    it('T-PG-02: 不可序列化之msg於離線期間亦立即reject(TypeError), 不等待上線; 檢查次序於topic、qos之後', async function() {
        let c = await newOffline()
        let loop = {}
        loop.self = loop
        for (let v of [loop, 1n]) {
            let err = await expectReject(c.publish('pg/02', v), 2000, '不可序列化')
            assert.ok(err instanceof TypeError, String(err))
        }
        assert.strictEqual(await expectReject(c.publish('a#', loop), 2000, 'topic'), 'invalid topic: must be a non-empty string without + or # of at most 65535 bytes')
        assert.strictEqual(await expectReject(c.publish('a', loop, 3), 2000, 'qos'), 'invalid qos: must be one of 0, 1, 2')
    })

    //---- R-CLIENT-10: clear()後之固定拒絕值 ----

    //badCalls, 引數無效之各呼叫
    let badCalls = [
        ['subscribe', (c) => c.subscribe('')],
        ['subscribe之qos', (c) => c.subscribe('a', 9)],
        ['unsubscribe', (c) => c.unsubscribe({})],
        ['publish之topic', (c) => c.publish('a#', 1)],
        ['publish之qos', (c) => c.publish('a', 1, 9)],
        ['publish之msg', (c) => c.publish('a', 1n)],
        ['有效之subscribe', (c) => c.subscribe('a')],
        ['有效之unsubscribe', (c) => c.unsubscribe('a')],
        ['有效之publish', (c) => c.publish('a', 1)],
    ]

    it('T-PG-03: clear()之後之呼叫不論引數是否有效皆得同一固定字串: 連線尚未關閉者client cleared, 已關閉或未曾上線者exceeded attemptNum', async function() {
        let srv = await newServer()
        let { wpc } = await newClient(srv.port, 'pg-03')
        let pmClear = wpc.clear()
        for (let [desc, f] of badCalls) {
            assert.strictEqual(await expectReject(f(wpc), 2000, desc), 'client cleared', desc)
        }
        await pmClear
        for (let [desc, f] of badCalls) {
            assert.strictEqual(await expectReject(f(wpc), 2000, desc), 'exceeded attemptNum', desc)
        }
        let off = await newOffline()
        await off.clear()
        for (let [desc, f] of badCalls) {
            assert.strictEqual(await expectReject(f(off), 2000, desc), 'exceeded attemptNum', desc)
        }
    })

    it('T-PG-20: 已連線者clear()後, 於其close監聽器內呼叫者屬連線已關閉: 皆reject exceeded attemptNum', async function() {
        let srv = await newServer()
        let { wpc } = await newClient(srv.port, 'pg-20')
        let pms = []
        wpc.once('close', () => {
            pms = badCalls.map(([desc, f]) => expectReject(f(wpc), 2000, desc))
        })
        await wpc.clear()
        assert.ok(pms.length > 0, '前提: close監聽器已被呼叫')
        assert.deepStrictEqual(await Promise.all(pms), badCalls.map(() => 'exceeded attemptNum'))
    })

    it('T-PG-04: 服務調用用戶端clear()之後, reqServiceFunc不論引數是否有效皆reject client cleared; 不讀取optReq、不編碼input', async function() {
        let c = await newOffline(WPubsubClientComu, 'pg-svc', [])
        await c.clear()
        let nRead = 0
        let optReq = {
            get timeout() {
                nRead++
                return 1
            },
        }
        let input = {
            toJSON: () => {
                nRead++
                return 1
            }
        }
        for (let args of [['', 'f', 1], ['wpubsub/x', 'f', 1], ['s', '', 1], ['s', 'f+', 1], ['s', 'f', 1n], ['s', 'f', input, optReq], ['s', 'x'.repeat(70000), 1]]) {
            assert.strictEqual(await expectReject(c.reqServiceFunc(...args), 2000, 'clear後之請求'), 'client cleared')
        }
        assert.strictEqual(nRead, 0)
    })

    it('T-PG-05: 編碼input時呼叫clear()者, 該次請求以client cleared拒絕, 不發布', async function() {
        let topics = spyPublish()
        let srv = await newServer()
        let c = track(new WPubsubClientComu('', [], { url, port: srv.port, token, clientId: 'pg-05', timeReconnect: 100 }))
        await waitEvent(c, 'connect')
        let input = {
            toJSON: () => {
                c.clear()
                return 1
            }
        }
        assert.strictEqual(await expectReject(c.reqServiceFunc('s', 'f', input, { timeout: 5000 }), 3000, '請求'), 'client cleared')
        assert.deepStrictEqual(topics, [])
    })

    it('T-PG-06: 序列化msg時呼叫clear()者, 該次發布以client cleared拒絕, 不送出', async function() {
        let topics = spyPublish()
        let srv = await newServer()
        let { wpc } = await newClient(srv.port, 'pg-06')
        let msg = {
            toJSON: () => {
                wpc.clear()
                return 1
            }
        }
        assert.strictEqual(await expectReject(wpc.publish('pg/06', msg), 3000, '發布'), 'client cleared')
        assert.deepStrictEqual(topics, [])
    })

    //clearOnRead, 讀取鍵k時呼叫clear()之物件或陣列
    let clearOnRead = (target, k, v, f) => Object.defineProperty(target, k, {
        enumerable: true,
        get: () => {
            f()
            return v
        }
    })

    //toJsonWith, 序列化時先呼叫f再得v之物件
    let toJsonWith = (v, f) => ({
        toJSON: () => {
            f()
            return v
        }
    })

    for (let bOnline of [true, false]) {
        it(`T-PG-21[${bOnline ? '已上線' : '離線'}]: 讀取引數或序列化期間呼叫clear()者, 不論內容是否有效、是否超過大小上限皆以client cleared拒絕, 不送出: 發布、訂閱、取消訂閱、服務調用`, async function() {
            let topics = spyPublish()
            let subs = []
            for (let k of ['subscribe', 'unsubscribe']) {
                let orig = mqtt.MqttClient.prototype[k]
                mqtt.MqttClient.prototype[k] = function(...args) {
                    subs.push(k)
                    return orig.apply(this, args)
                }
                closers.push(() => {
                    mqtt.MqttClient.prototype[k] = orig
                })
            }
            let port = bOnline ? (await newServer()).port : await getFreePort()
            let n = 0
            let big = 'x'.repeat(200)
            for (let [name, C, run] of [
                ['發布, 大小未超過', WPubsubClient, (c, f) => c.publish('pg/21', toJsonWith(1, f))],
                ['發布, 大小超過', WPubsubClient, (c, f) => c.publish('pg/21', toJsonWith(big, f), 0)],
                ['發布, 存取器', WPubsubClient, (c, f) => c.publish('pg/21', clearOnRead({}, 'a', 1, f))],
                ['訂閱, 物件', WPubsubClient, (c, f) => c.subscribe({ 'pg/21': clearOnRead({}, 'qos', 1, f) })],
                ['訂閱, 物件而無效', WPubsubClient, (c, f) => c.subscribe({ 'pg/21': clearOnRead({}, 'qos', 3, f) })],
                ['訂閱, 陣列', WPubsubClient, (c, f) => c.subscribe(clearOnRead([], 0, 'pg/21', f))],
                ['取消訂閱, 陣列', WPubsubClient, (c, f) => c.unsubscribe(clearOnRead([], 0, 'pg/21', f))],
                ['取消訂閱, 陣列而無效', WPubsubClient, (c, f) => c.unsubscribe(clearOnRead([], 0, '', f))],
                ['服務調用, 大小未超過', WPubsubClientComu, (c, f) => c.reqServiceFunc('s', 'f', toJsonWith(1, f))],
                ['服務調用, 大小超過', WPubsubClientComu, (c, f) => c.reqServiceFunc('s', 'f', toJsonWith(big, f))],
            ]) {
                let optClient = { url, port, token, clientId: `pg-21-${++n}`, timeReconnect: 60000, maxMessageBytes: 150 }
                let c = track(C === WPubsubClientComu ? new C('', [], optClient) : new C(optClient))
                c.on('error', () => {})
                if (bOnline) {
                    await waitEvent(c, 'connect')
                }
                let nCall = 0
                let pm = run(c, () => {
                    nCall++
                    c.clear()
                })
                assert.strictEqual(await expectReject(pm, 3000, name), 'client cleared', name)
                assert.ok(nCall > 0, `前提: ${name}已呼叫clear()`)
            }
            assert.deepStrictEqual([topics, subs], [[], []])
        })
    }

    //---- R-CLIENT-12: opt.maxMessageBytes ----

    //wireSize, PUBLISH封包之線上大小(MQTT 3.1.1 §2.2.3、§3.3): 另行計算, 不取自實作
    let wireSize = (topic, payload, qos) => {
        let n = 2 + Buffer.byteLength(topic) + (qos > 0 ? 2 : 0) + Buffer.byteLength(payload)
        return 1 + (n < 128 ? 1 : n < 16384 ? 2 : n < 2097152 ? 3 : 4) + n
    }

    //fill, 使{"__msg__":"xxx"}封包恰為size位元組之訊息
    let fill = (topic, qos, size) => {
        for (let nLen of [1, 2, 3, 4]) {
            let n = size - 1 - nLen - 2 - Buffer.byteLength(topic) - (qos > 0 ? 2 : 0) - Buffer.byteLength('{"__msg__":""}')
            let s = 'x'.repeat(Math.max(n, 0))
            if (n >= 0 && wireSize(topic, JSON.stringify({ __msg__: s }), qos) === size) {
                return s
            }
        }
        throw new Error('GUARD(無此大小)')
    }

    for (let [qos, size] of [[0, 129], [1, 129], [2, 129], [1, 131], [0, 16386], [2, 16388], [1, 2097155], [2, 2097157]]) {
        it(`T-PG-07[QoS ${qos}, ${size}位元組]: 封包恰為opt.maxMessageBytes者送達(伺服器端以同一上限照收), 多1位元組者以固定訊息拒絕、不送出, 連線仍在`, async function() {
            let topic = 'pg/主題'
            let srv = await newServer({ maxMessageBytes: Math.max(size, 200) })
            let sub = await newClient(srv.port, 'pg-07-sub')
            await sub.wpc.subscribe(topic, qos)
            let topics = spyPublish()
            let pub = await newClient(srv.port, 'pg-07-pub', { maxMessageBytes: size })
            let nClose = 0
            pub.wpc.on('close', () => nClose++)
            let s = fill(topic, qos, size)
            assert.strictEqual(await guardPm(pub.wpc.publish(topic, s, qos), 10000, '恰為上限'), 'done')
            assert.strictEqual(await expectReject(pub.wpc.publish(topic, `${s}x`, qos), 5000, '多1位元組'), msgSize('msg'))
            assert.strictEqual(await guardPm(pub.wpc.publish(topic, 'after', qos), 10000, '其後之發布'), 'done')
            let msgs = await sub.inbox.waitCount(2, 15000)
            assert.deepStrictEqual(msgs.map((m) => m.message.length).sort((a, b) => a - b), [5, s.length].sort((a, b) => a - b))
            assert.strictEqual(topics.length, 2, '逾上限者不交給mqtt.js')
            assert.strictEqual(nClose, 0)
            assert.deepStrictEqual(srv.errors, [])
        })
    }

    it('T-PG-08: 逾上限者於離線期間亦立即拒絕; 大小以UTF-8位元組計', async function() {
        let port = await getFreePort()
        let topic = 'pg/08'
        let size = wireSize(topic, JSON.stringify({ __msg__: '中文' }), 2)
        let c = track(new WPubsubClient({ url, port, token, clientId: 'pg-08', maxMessageBytes: String(size) }))
        assert.strictEqual(await expectReject(c.publish(topic, '中文字'), 2000, '逾上限'), msgSize('msg'))
        assert.strictEqual(await expectReject(c.publish(topic, '中文xxxx'), 2000, '逾上限'), msgSize('msg'))
        let pm = c.publish(topic, '中文')
        await newServer({ port })
        assert.strictEqual(await guardPm(pm, 15000, '恰為上限'), 'done')
    })

    it('T-PG-09: opt.maxMessageBytes給了而無效(含讀取拋錯)即拒絕建構, 訊息固定不帶值, 不連線; 兩類別皆同; 1與2147483647照用', async function() {
        let port = await getFreePort()
        let spy = spyMqttConnect()
        try {
            let bads = [0, -1, 1.5, 2147483648, NaN, Infinity, '', 'abc', 'SECRET', true, [], {}, () => 1].map((v) => ({ maxMessageBytes: v }))
            bads.push({
                get maxMessageBytes() {
                    throw new Error('SECRET')
                },
            })
            for (let bad of bads) {
                let opt = Object.defineProperties({ url, port, token }, Object.getOwnPropertyDescriptors(bad))
                for (let f of [() => new WPubsubClient(opt), () => new WPubsubClientComu('s', [], opt)]) {
                    assert.throws(f, { message: 'invalid opt.maxMessageBytes: must be an integer from 1 to 2147483647' })
                }
            }
            assert.strictEqual(spy.calls, 0)
        }
        finally {
            spy.restore()
        }
        for (let v of [1, 2147483647]) {
            let c = track(new WPubsubClient({ url, port, token, maxMessageBytes: v }))
            if (v === 1) {
                assert.strictEqual(await expectReject(c.publish('a', 1), 2000, '上限1'), msgSize('msg'))
            }
        }
    })

    it('T-PG-10: 未給、undefined、null之opt.maxMessageBytes為104857600: 恰為上限者不拒絕, 多1位元組者拒絕', async function() {
        let port = await getFreePort()
        let s = fill('a', 0, 104857600)
        for (let extra of [{}, { maxMessageBytes: undefined }, { maxMessageBytes: null }]) {
            let c = new WPubsubClient({ url, port, token, timeReconnect: 60000, ...extra })
            let err = null
            let pm = c.publish('a', s, 0).catch((e) => {
                err = e
            })
            assert.strictEqual(await expectReject(c.publish('a', `${s}x`, 0), 10000, '多1位元組'), msgSize('msg'))
            assert.strictEqual(err, null, '恰為上限者等待上線')
            await guardPm(c.clear(), 10000, 'clear')
            await pm
            assert.strictEqual(err, 'exceeded attemptNum')
        }
    })

    it('T-PG-11: 服務調用: 請求逾上限者立即以固定訊息拒絕(先於訂閱收件主題); 回應逾提供者之上限者呼叫端得固定訊息而不待逾時', async function() {
        let srv = await newServer()
        let onProc = ({ input, pm }) => (input === 'bad' ? pm.reject('r'.repeat(2000)) : pm.resolve('r'.repeat(input)))
        let svc = track(new WPubsubClientComu('pg-svc', ['f'], { url, port: srv.port, token, clientId: 'pg-11-svc', timeReconnect: 100, maxMessageBytes: 1000 }))
        svc.on('procFun', onProc)
        await waitServerSubscribed(srv, 'pg-11-svc', 'pg-svc:f')
        let req = track(new WPubsubClientComu('', [], { url, port: srv.port, token, clientId: 'pg-11-req', timeReconnect: 100, maxMessageBytes: 1000 }))
        await waitEvent(req, 'connect')
        assert.strictEqual(await expectReject(req.reqServiceFunc('pg-svc', 'f', 'x'.repeat(2000)), 5000, '請求逾上限'), msgSize('input'))
        assert.ok(!srv.events.some((e) => e.type === 'subscribe' && e.clientId === 'pg-11-req'))
        assert.strictEqual(await guardPm(req.reqServiceFunc('pg-svc', 'f', 10), 10000, '一般請求'), 'r'.repeat(10))
        assert.strictEqual(await expectReject(req.reqServiceFunc('pg-svc', 'f', 2000), 10000, '成功值逾上限'), msgSize('result'))
        assert.strictEqual(await expectReject(req.reqServiceFunc('pg-svc', 'f', 'bad'), 10000, '拒絕值逾上限'), msgSize('reason'))
        assert.deepStrictEqual(srv.errors, [])
    })

    //spySizes, 記錄交給mqtt.js之各發布之線上大小(依wireSize另行計算); 回傳取某主題最後一則大小之函數
    let spySizes = () => {
        let rs = []
        let orig = mqtt.MqttClient.prototype.publish
        mqtt.MqttClient.prototype.publish = function(topic, payload, o, ...rest) {
            rs.push({ topic, size: wireSize(topic, payload, o.qos) })
            return orig.call(this, topic, payload, o, ...rest)
        }
        closers.push(() => {
            mqtt.MqttClient.prototype.publish = orig
        })
        return (topic) => rs.filter((r) => r.topic === topic).at(-1).size
    }

    it('T-PG-19: 服務調用之大小界線: 請求與回應之封包恰為上限者送達, 多1位元組者得固定訊息; 固定訊息之封包恰為上限者回覆, 多1位元組者不送出', async function() {
        let srv = await newServer()
        let sizeOf = spySizes()
        let base = { url, port: srv.port, token, timeReconnect: 100 }
        let newSvc = async(k, maxMessageBytes) => { //服務名稱與clientId皆等長, 使封包大小只隨內容而變
            let svc = track(new WPubsubClientComu(`pg-19${k}`, ['f'], { ...base, clientId: `pg-19-s${k}`, maxMessageBytes }))
            svc.on('procFun', ({ input, pm }) => pm.resolve('r'.repeat(typeof input === 'string' ? input.length : input)))
            await waitServerSubscribed(srv, `pg-19-s${k}`, `pg-19${k}:f`)
        }
        let newReq = (k, maxMessageBytes) => track(new WPubsubClientComu('', [], { ...base, clientId: `pg-19-r${k}`, maxMessageBytes }))
        let call = (req, k, input, o = {}) => guardPm(req.reqServiceFunc(`pg-19${k}`, 'f', input, { timeout: 20000, ...o }).catch((err) => `reject ${err}`), 15000, '請求')

        //量得內容以外之大小(id等長)
        await newSvc('a')
        let req = newReq('0')
        assert.strictEqual(await call(req, 'a', 'x'.repeat(200)), 'r'.repeat(200))
        let nIn = 1000 - (sizeOf('pg-19a:f') - 200)
        let nOut = 1000 - (sizeOf('wpubsub/res/pg-19-r0') - 200)

        //請求
        let reqLimit = newReq('1', 1000)
        assert.strictEqual(await call(reqLimit, 'a', 'x'.repeat(nIn)), 'r'.repeat(nIn))
        assert.strictEqual(sizeOf('pg-19a:f'), 1000, '前提: 請求恰為上限')
        assert.strictEqual(await call(reqLimit, 'a', 'x'.repeat(nIn + 1)), `reject ${msgSize('input')}`)

        //回應
        await newSvc('b', 1000)
        assert.strictEqual(await call(req, 'b', nOut), 'r'.repeat(nOut))
        assert.strictEqual(sizeOf('wpubsub/res/pg-19-r0'), 1000, '前提: 回應恰為上限')
        assert.strictEqual(await call(req, 'b', nOut + 1), `reject ${msgSize('result')}`)

        //固定訊息
        let sizeMsg = sizeOf('wpubsub/res/pg-19-r0')
        await newSvc('c', sizeMsg)
        assert.strictEqual(await call(req, 'c', 2000), `reject ${msgSize('result')}`)
        await newSvc('d', sizeMsg - 1)
        let cap = captureLog()
        try {
            assert.strictEqual(await call(req, 'd', 2000, { timeout: 1000 }), 'reject request timeout')
            await cap.waitText(msgSize('msg'))
        }
        finally {
            cap.restore()
        }
        assert.deepStrictEqual(srv.errors, [])
    })

    //spyEncode, 記錄本套件封裝之序列化(次數)、編碼所得之位元組、交給mqtt.js之payload
    let spyEncode = () => {
        let r = { nJson: 0, encoded: [], sent: [] }
        let origJson = JSON.stringify
        let origEncode = TextEncoder.prototype.encode
        let origPub = mqtt.MqttClient.prototype.publish
        JSON.stringify = function(v, ...rest) {
            if (v !== null && typeof v === 'object' && Object.hasOwn(v, '__msg__')) {
                r.nJson++
            }
            return origJson.call(this, v, ...rest)
        }
        TextEncoder.prototype.encode = function(s) {
            let u8 = origEncode.call(this, s)
            if (String(s).startsWith('{"__msg__"')) {
                r.encoded.push(u8)
            }
            return u8
        }
        mqtt.MqttClient.prototype.publish = function(topic, payload, ...rest) {
            r.sent.push(payload)
            return origPub.call(this, topic, payload, ...rest)
        }
        r.restore = () => {
            JSON.stringify = origJson
            TextEncoder.prototype.encode = origEncode
            mqtt.MqttClient.prototype.publish = origPub
        }
        return r
    }

    it('T-PG-17: 每則訊息只序列化與編碼一次, 判定大小與交給mqtt.js者為同一份位元組: 發布、請求、回應皆同', async function() {
        let srv = await newServer()
        let svc = track(new WPubsubClientComu('pg-svc17', ['f'], { url, port: srv.port, token, clientId: 'pg-17-svc', timeReconnect: 100 }))
        svc.on('procFun', ({ input, pm }) => pm.resolve(input))
        await waitServerSubscribed(srv, 'pg-17-svc', 'pg-svc17:f')
        let req = track(new WPubsubClientComu('', [], { url, port: srv.port, token, clientId: 'pg-17-req', timeReconnect: 100 }))
        await waitEvent(req, 'connect')
        for (let [desc, f, n] of [
            ['發布', () => req.publish('pg/17', { a: '中文' }, 1), 1],
            ['請求與回應', () => req.reqServiceFunc('pg-svc17', 'f', { a: '中文' }), 2],
        ]) {
            let spy = spyEncode()
            try {
                await guardPm(f(), 10000, desc)
            }
            finally {
                spy.restore()
            }
            assert.deepStrictEqual([spy.nJson, spy.encoded.length, spy.sent.length], [n, n, n], desc)
            assert.ok(spy.sent.every((u8, i) => u8 === spy.encoded[i]), `${desc}: 送出者須為編碼所得之同一份`)
        }
    })

    it('T-PG-18: 回應逾提供者之上限而固定訊息亦逾者不送出, 只記錄固定訊息, 連線仍在; 呼叫端依逾時了結', async function() {
        let srv = await newServer()
        let svc = track(new WPubsubClientComu('pg-svc18', ['f'], { url, port: srv.port, token, clientId: 'pg-18-svc', timeReconnect: 100, maxMessageBytes: 100 }))
        let nClose = 0
        svc.on('close', () => nClose++)
        svc.on('procFun', ({ pm }) => pm.resolve('SECRET'.repeat(100)))
        await waitServerSubscribed(srv, 'pg-18-svc', 'pg-svc18:f')
        let req = track(new WPubsubClientComu('', [], { url, port: srv.port, token, clientId: 'pg-18-req', timeReconnect: 100 }))
        let topics = spyPublish()
        let cap = captureLog()
        try {
            let pm = expectReject(req.reqServiceFunc('pg-svc18', 'f', 1, { timeout: 1000 }), 10000, '回應逾上限')
            await cap.waitText(msgSize('msg'))
            assert.strictEqual(await pm, 'request timeout')
        }
        finally {
            cap.restore()
        }
        assert.ok(!cap.texts.some((s) => s.includes('SECRET')))
        assert.deepStrictEqual(topics, ['pg-svc18:f'])
        assert.strictEqual(await guardPm(svc.publish('pg/18', 1), 10000, '其後之發布'), 'done')
        assert.strictEqual(nClose, 0)
    })

    //---- R-CLIENT-13: 字串格式 ----

    //lones, 含未配對代理碼元之字串; pairs, 格式正確之對照(成對之代理碼元)
    let lones = ['\ud800', 'a\udc00b', 'x\ud83d', '\udc00\ud800']
    let good = 'ok\ud83d\ude00'

    it('T-PG-12: opt.token、opt.clientId、伺服器端opt.tokens含未配對之代理碼元者拒絕建構, 訊息固定不帶值; 成對者照用並驗證通過', async function() {
        let port = await getFreePort()
        let spy = spyMqttConnect()
        try {
            for (let s of lones) {
                for (let key of ['token', 'clientId']) {
                    let opt = { url, port, [key]: s }
                    assert.throws(() => new WPubsubClient(opt), { message: msgForm(`opt.${key}`) })
                    assert.throws(() => new WPubsubClientComu('s', [], opt), { message: msgForm(`opt.${key}`) })
                }
                for (let [tokens, i] of [[[s], 0], [['t', s], 1]]) {
                    assert.throws(() => new WPubsubServer({ port, host, storage: `${dir}/none`, tokens }), { message: msgForm(`opt.tokens[${i}]`) })
                }
            }
            assert.strictEqual(spy.calls, 0)
        }
        finally {
            spy.restore()
        }
        let srv = await newServer({ tokens: [good] })
        let c = await newClient(srv.port, `id-${good}`, { token: good })
        assert.deepStrictEqual(srv.events.filter((e) => e.type === 'client-in').map((e) => e.clientId), [`id-${good}`])
        assert.strictEqual(await guardPm(c.wpc.publish(good, 1), 10000, '成對者之發布'), 'done')
    })

    it('T-PG-13: subscribe、unsubscribe、publish、reqServiceFunc之主題含未配對之代理碼元者以固定訊息拒絕(離線期間亦立即), 不帶值; 型別、超長之檢查在前', async function() {
        let c = await newOffline(WPubsubClientComu, 'pg-svc', [])
        for (let s of lones) {
            for (let [f, name] of [
                [() => c.subscribe(s), 'topic'],
                [() => c.subscribe(['a', s]), 'topic[1]'],
                [() => c.subscribe({ a: { qos: 1 }, [s]: { qos: 1 } }), 'topic'],
                [() => c.subscribe(s, 9), 'topic'],
                [() => c.unsubscribe(s), 'topic'],
                [() => c.unsubscribe([s, 'a']), 'topic[0]'],
                [() => c.publish(s, 1), 'topic'],
                [() => c.publish(s, 1, 9), 'topic'],
                [() => c.reqServiceFunc(s, 'f', 1), 'topic'],
                [() => c.reqServiceFunc('s', s, 1), 'topic'],
            ]) {
                assert.strictEqual(await expectReject(f(), 2000, '格式不正確'), msgForm(name))
            }
        }
        let long = `\ud800${'x'.repeat(65535)}`
        assert.strictEqual(await expectReject(c.subscribe([long]), 2000, '超長'), 'invalid topic[0]: must be a string of at most 65535 bytes')
        assert.strictEqual(await expectReject(c.publish(long, 1), 2000, '超長'), 'invalid topic: must be a non-empty string without + or # of at most 65535 bytes')
    })

    it('T-PG-14: 提供服務者之服務名稱或函數名稱含未配對之代理碼元者, 該主題不訂閱(其餘照常), 記錄固定詞彙而不帶主題', async function() {
        let srv = await newServer()
        let cap = captureLog()
        try {
            let svc = track(new WPubsubClientComu('pg-svc14', ['bad\ud800', 'ok'], { url, port: srv.port, token, clientId: 'pg-14', timeReconnect: 100 }))
            assert.ok(svc)
            await waitServerSubscribed(srv, 'pg-14', 'pg-svc14:ok')
        }
        finally {
            cap.restore()
        }
        assert.deepStrictEqual(cap.texts, [`subscribe topic catch ${msgForm('topic')}`])
        assert.deepStrictEqual(srv.events.filter((e) => e.type === 'subscribe').map((e) => e.subscriptions.map((s) => s.topic)), [['pg-svc14:ok']])
    })

    it('T-PG-15: 請求之replyTo含未配對之代理碼元者不執行服務, 只記錄invalid replyTo', async function() {
        let srv = await newServer()
        let svc = track(new WPubsubClientComu('pg-svc15', ['f'], { url, port: srv.port, token, clientId: 'pg-15', timeReconnect: 100 }))
        let inputs = []
        svc.on('procFun', ({ input, pm }) => {
            inputs.push(input)
            pm.resolve(1)
        })
        await waitServerSubscribed(srv, 'pg-15', 'pg-svc15:f')
        let c = await newClient(srv.port, 'pg-15-raw')
        let cap = captureLog()
        try {
            await c.wpc.publish('pg-svc15:f', { func: 'f', id: 'x1', mode: 'input', input: 'bad', replyTo: 'wpubsub/res/a\ud800' }, 1)
            await cap.waitText('invalid replyTo')
        }
        finally {
            cap.restore()
        }
        await c.wpc.subscribe('wpubsub/res/pg-ok', 1)
        await c.wpc.publish('pg-svc15:f', { func: 'f', id: 'x2', mode: 'input', input: 'good', replyTo: 'wpubsub/res/pg-ok' }, 1)
        await c.inbox.waitCount(1, 10000)
        assert.deepStrictEqual(inputs, ['good'])
    })

    //---- R-COMU-06: 逾時之請求不發布 ----

    it('T-PG-16: 收件主題已訂閱而目前離線: 逾時後才上線者不發布該請求, 未逾時者照常發布', async function() {
        let port = await getFreePort()
        let storage = `${dir}/db-16`
        let srv = await newServer({ port, storage })
        let svc = track(new WPubsubClientComu('pg-svc16', ['f'], { url, port, token, clientId: 'pg-16-svc', timeReconnect: 100 }))
        let inputs = []
        svc.on('procFun', ({ input, pm }) => {
            inputs.push(input)
            pm.resolve(input)
        })
        await waitServerSubscribed(srv, 'pg-16-svc', 'pg-svc16:f')
        let req = track(new WPubsubClientComu('', [], { url, port, token, clientId: 'pg-16-req', timeReconnect: 100 }))
        assert.strictEqual(await guardPm(req.reqServiceFunc('pg-svc16', 'f', 'first'), 10000, '第1次請求'), 'first')

        let pmClose = waitEvent(req, 'close', { ms: 10000 })
        await guardPm(srv.wps.clear(), 10000, 'server之clear')
        await pmClose
        assert.strictEqual(await expectReject(req.reqServiceFunc('pg-svc16', 'f', 'late', { timeout: 150 }), 5000, '離線逾時'), 'request timeout')
        let pmKeep = req.reqServiceFunc('pg-svc16', 'f', 'keep', { timeout: 30000 })
        await newServer({ port, storage })
        assert.strictEqual(await guardPm(pmKeep, 20000, '未逾時者'), 'keep')
        assert.strictEqual(await guardPm(req.reqServiceFunc('pg-svc16', 'f', 'last'), 10000, '屏障'), 'last')
        assert.deepStrictEqual(inputs, ['first', 'keep', 'last'])
    })

})
