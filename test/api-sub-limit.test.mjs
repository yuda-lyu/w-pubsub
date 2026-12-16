import assert from 'assert'
import fs from 'fs'
import { finished } from 'stream/promises'
import mqtt from 'mqtt'
import WPubsubServer from '../src/WPubsubServer.mjs'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    guardPm,
    getTmpDir,
    cleanDir,
    captureBroker,
    capturePersistence,
    waitEvent,
    startServer,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): 每一連線之訂閱數上限opt.maxSubscriptions(GHSA-7rcr-g932-x8pv)、授權與連線檢查各路徑皆回呼、只接受MQTT 3.1.1
//對應規則帳本R-BROKER-06(上限)、R-BROKER-07(MQTT版本)
describe('api-sub-limit', function() {

    this.timeout(60000)

    let port = 8785 //各測試檔須使用不同port
    let host = '127.0.0.1'
    let dir = getTmpDir('api-sub-limit')
    let token = 'token-for-sublimit'
    let url = 'mqtt://127.0.0.1'
    let msgBad = 'invalid opt.maxSubscriptions: must be a non-negative integer'

    let servers = []
    let clients = []
    let raws = []
    let restores = []

    //newServer, 以storage子夾啟動server(同名即沿用同一storage, 供重啟), 回傳{ wps, events, errors, broker, capP }
    let newServer = async(name, opt = {}) => {
        let capB = captureBroker()
        let capP = capturePersistence()
        restores.push(() => capB.restore(), () => capP.restore())
        let srv = await startServer({ port, host, storage: `${dir}/${name}`, tokens: [token], ...opt })
        await capB.ready()
        let x = { ...srv, broker: capB.get(), capP, streams: [] }

        //記錄SUBSCRIBE之保留訊息查詢串流: broker於SUBACK之後才逐filter查詢, 查詢中關閉資料庫即uncaughtException(aedes之行為), 故關閉server前須待其結束
        let persistence = x.broker.persistence
        let origCombi = persistence.createRetainedStreamCombi
        persistence.createRetainedStreamCombi = function(...args) {
            let s = origCombi.apply(this, args)
            x.streams.push(s)
            return s
        }

        servers.push(x)
        return x
    }

    //waitRetained, 待各保留訊息查詢結束(訂閱者仍連線時)
    let waitRetained = async(x) => {
        await guardPm(Promise.all(x.streams.splice(0).map((s) => finished(s))), 30000, '保留訊息查詢結束')
    }

    //stopServer
    let stopServer = async(x) => {
        await waitRetained(x)
        servers.splice(servers.indexOf(x), 1)
        await guardPm(x.wps.clear(), 15000, 'server之clear')
    }

    //newClient, 建立已連線之WPubsubClient
    let newClient = async(clientId, extra = {}) => {
        let c = await startClientConnected({ url, port, token, clientId, timeReconnect: 300, ...extra })
        clients.push(c)
        return c
    }

    //newRaw, 建立mqtt.js用戶端(直接送單一SUBSCRIBE含大量filter), 回傳{ mc, subacks }
    let newRaw = async(clientId, extra = {}) => {
        let mc = mqtt.connect(`${url}:${port}`, { clientId, username: token, password: '', clean: false, reconnectPeriod: 0, ...extra })
        raws.push(mc)
        let subacks = []
        mc.on('packetreceive', (p) => {
            if (p.cmd === 'suback') {
                subacks.push(p.granted)
            }
        })
        await guardPm(new Promise((resolve, reject) => {
            mc.once('connect', resolve)
            mc.once('error', reject)
        }), 10000, `${clientId}連線`)
        return { mc, subacks }
    }

    //subRaw, 送出單一SUBSCRIBE(topics), 回傳SUBACK之granted陣列
    let subRaw = async(r, topics, qos = 1) => {
        let n = r.subacks.length
        await guardPm(new Promise((resolve) => {
            r.mc.subscribe(topics, { qos }, () => resolve())
        }), 30000, 'SUBACK')
        assert.strictEqual(r.subacks.length, n + 1, '每次訂閱恰一個SUBACK')
        return r.subacks[n]
    }

    let topicsOf = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}/${i}`)

    let nGranted = (granted) => granted.filter((q) => q < 128).length

    before(function() {
        cleanDir(dir)
    })

    after(function() {
        cleanDir(dir)
    })

    afterEach(async function() {
        for (let s of servers) {
            await waitRetained(s)
        }
        for (let mc of raws.splice(0)) {
            mc.end(true)
        }
        for (let c of clients.splice(0)) {
            await guardPm(c.wpc.clear(), 10000, 'client之clear')
        }
        for (let s of servers.splice(0)) {
            await guardPm(s.wps.clear(), 15000, 'server之clear')
        }
        for (let restore of restores.splice(0).reverse()) {
            restore()
        }
    })

    it('T-SUBMAX-01: 預設上限1000, 單一SUBSCRIBE含1500個filter時只接受前1000個, 其餘回128且不持久化, 連線其後之SUBSCRIBE照常處理', async function() {
        let srv = await newServer('m01')
        let r = await newRaw('m01')
        let topics = topicsOf('m01', 1500)

        let granted = await subRaw(r, topics)
        assert.strictEqual(granted.length, 1500)
        assert.deepStrictEqual(granted.slice(0, 1000), Array(1000).fill(1))
        assert.deepStrictEqual(granted.slice(1000), Array(500).fill(128))
        assert.strictEqual((await srv.capP.subsOf('m01')).length, 1000)

        //被拒之後, 同一連線之SUBSCRIBE照常處理: 既有filter重訂不計入上限; 退訂1個後可再訂1個
        assert.deepStrictEqual(await subRaw(r, ['m01/0']), [1])
        assert.deepStrictEqual(await subRaw(r, ['m01/new-1']), [128])
        await guardPm(new Promise((resolve) => r.mc.unsubscribe('m01/0', resolve)), 10000, 'UNSUBACK')
        assert.deepStrictEqual(await subRaw(r, ['m01/new-1', 'm01/new-2']), [1, 128])
        assert.strictEqual((await srv.capP.subsOf('m01')).length, 1000)
    })

    it('T-SUBMAX-02: 同一連線連發多個SUBSCRIBE(未等回應), 合計仍不超過上限', async function() {
        let srv = await newServer('m02')
        let r = await newRaw('m02')
        let pms = [0, 1, 2].map((i) => new Promise((resolve) => {
            r.mc.subscribe(topicsOf(`m02/${i}`, 600), { qos: 1 }, () => resolve())
        }))
        await guardPm(Promise.all(pms), 30000, 'SUBACK')
        assert.strictEqual(r.subacks.length, 3)
        assert.strictEqual(r.subacks.map(nGranted).reduce((a, b) => a + b, 0), 1000)
        assert.strictEqual((await srv.capP.subsOf('m02')).length, 1000)
    })

    it('T-SUBMAX-03: maxSubscriptions為0不限; 為數字字串者依其值', async function() {
        let srv = await newServer('m03a', { maxSubscriptions: 0 })
        let r = await newRaw('m03a')
        assert.strictEqual(nGranted(await subRaw(r, topicsOf('m03a', 1500))), 1500)
        await stopServer(srv)

        srv = await newServer('m03b', { maxSubscriptions: '2' })
        let r2 = await newRaw('m03b')
        assert.deepStrictEqual(await subRaw(r2, ['a', 'b', 'c']), [1, 1, 128])
    })

    it('T-SUBMAX-04: WPubsubClient之subscribe超過上限時reject(code 128), 同次其餘topic照常生效, server之subscribe事件含被拒者(qos 128)', async function() {
        let srv = await newServer('m04', { maxSubscriptions: 2 })
        let c = await newClient('m04')
        let err = await c.wpc.subscribe(['m04/a', 'm04/b', 'm04/c'], 1).then(() => null, (e) => e)
        assert.ok(err instanceof Error)
        assert.strictEqual(err.message, 'Subscribe error: Unspecified error')
        assert.deepStrictEqual(err.packet.granted, [1, 1, 128])

        let ev = srv.events.find((e) => e.type === 'subscribe' && e.clientId === 'm04')
        assert.deepStrictEqual(ev.subscriptions.map((s) => [s.topic, s.qos]), [['m04/a', 1], ['m04/b', 1], ['m04/c', 128]])

        let pub = await newClient('m04-pub')
        await pub.wpc.publish('m04/c', 'denied', 1)
        await pub.wpc.publish('m04/a', 'ok-a', 1)
        let msgs = await c.inbox.waitCount(1)
        assert.deepStrictEqual(msgs, [{ topic: 'm04/a', message: 'ok-a' }])
    })

    it('T-SUBMAX-05: 已持久化之訂閱於重連還原時不受上限限制(上限只限制新訂閱)', async function() {
        let srv = await newServer('m05', { maxSubscriptions: 0 })
        let r = await newRaw('m05')
        await subRaw(r, ['m05/1', 'm05/2', 'm05/3', 'm05/4'])
        await waitRetained(srv)
        r.mc.end(true)
        await stopServer(srv)

        let srv2 = await newServer('m05', { maxSubscriptions: 2 })
        let r2 = await newRaw('m05')
        let msgs = []
        r2.mc.on('message', (t) => msgs.push(t))
        let pub = await newClient('m05-pub')
        for (let i = 1; i <= 4; i++) {
            await pub.wpc.publish(`m05/${i}`, 'x', 1)
        }
        await guardPm((async() => {
            while (msgs.length < 4) {
                await new Promise((resolve) => setTimeout(resolve, 10))
            }
        })(), 10000, '收到4則')
        assert.deepStrictEqual(msgs.slice().sort(), ['m05/1', 'm05/2', 'm05/3', 'm05/4'])
        assert.strictEqual((await srv2.capP.subsOf('m05')).length, 4)
        assert.deepStrictEqual(await subRaw(r2, ['m05/1', 'm05/new']), [1, 128])
    })

    it('T-SUBMAX-06: WPubsubClientComu之每一連線訂閱數為funcs數加收件topic: 上限3可調用自身之2個funcs, 上限2則收件topic被拒而調用reject', async function() {
        let newComu = async(srv, clientId) => {
            let comu = new WPubsubClientComu('svc-m06', ['f1', 'f2'], { url, port, token, clientId, timeReconnect: 300 })
            comu.on('procFun', ({ func, input, pm }) => pm.resolve(`${func}:${input}`))
            clients.push({ wpc: comu })
            await waitEvent(comu, 'connect')
            await waitSub(srv, clientId, 'svc-m06:f1')
            await waitSub(srv, clientId, 'svc-m06:f2')
            return comu
        }

        let srv = await newServer('m06a', { maxSubscriptions: 3 })
        let comu = await newComu(srv, 'm06a')
        assert.strictEqual(await comu.reqServiceFunc('svc-m06', 'f1', 'a'), 'f1:a')
        await guardPm(comu.clear(), 10000, 'comu之clear')
        clients.pop()
        await stopServer(srv)

        let srv2 = await newServer('m06b', { maxSubscriptions: 2 })
        let comu2 = await newComu(srv2, 'm06b')
        let err = await comu2.reqServiceFunc('svc-m06', 'f1', 'a').then(() => null, (e) => e)
        assert.strictEqual(err && err.message, 'Subscribe error: Unspecified error', '收件topic之訂閱超過上限即reject')
    })

    //waitSub, 等server端已確認clientId訂閱topic
    let waitSub = async(srv, clientId, topic) => {
        let has = () => srv.events.some((e) => e.type === 'subscribe' && e.clientId === clientId && e.subscriptions.some((s) => s.topic === topic))
        if (!has()) {
            await waitEvent(srv.wps, 'subscribe', { pred: (id, subs) => id === clientId && subs.some((s) => s.topic === topic), ms: 10000 })
        }
    }

    it('T-SUBMAX-07: maxSubscriptions給了而非非負整數即拒絕建構, 不開資料庫、不監聽; 未給、undefined、null以預設建構', async function() {
        for (let v of [-1, 1.5, 'abc', '', true, false, {}, [], NaN, Infinity]) {
            let storage = `${dir}/m07-bad`
            assert.throws(() => new WPubsubServer({ port, host, storage, maxSubscriptions: v }), { message: msgBad }, `maxSubscriptions=${String(v)}`)
            assert.strictEqual(fs.existsSync(storage), false, '不得開啟資料庫')
        }
        for (let [i, v] of [undefined, null].entries()) {
            let srv = await newServer(`m07-${i}`, { maxSubscriptions: v })
            let r = await newRaw(`m07-${i}`)
            assert.strictEqual(nGranted(await subRaw(r, topicsOf('m07', 1001))), 1000, '預設1000')
            await waitRetained(srv)
            r.mc.end(true)
            await stopServer(srv)
        }
    })

    it('T-AUTHZ-01: authorizeSubscribe拒絕之後, 同一連線其後之SUBSCRIBE仍被處理', async function() {
        let srv = await newServer('a01')
        let orig = srv.broker.authorizeSubscribe
        srv.broker.authorizeSubscribe = (client, sub, callback) => {
            if (sub.topic === 'a01/deny') {
                return callback(null, null)
            }
            return orig(client, sub, callback)
        }
        let r = await newRaw('a01')
        assert.deepStrictEqual(await subRaw(r, ['a01/deny']), [128])
        assert.deepStrictEqual(await subRaw(r, ['a01/ok']), [1])
    })

    it('T-AUTHZ-02: authorizeSubscribe以錯誤回呼者該連線被關閉, 重連後SUBSCRIBE照常處理', async function() {
        let srv = await newServer('a02')
        let orig = srv.broker.authorizeSubscribe
        let bErr = true //只錯一次: mqtt.js重連後會自動重訂斷線時未了結之topic
        srv.broker.authorizeSubscribe = (client, sub, callback) => {
            if (sub.topic === 'a02/err' && bErr) {
                bErr = false
                return callback(new Error('not allowed'))
            }
            return orig(client, sub, callback)
        }
        let c = await newClient('a02')
        let pmClose = waitEvent(c.wpc, 'close')
        await c.wpc.subscribe('a02/err', 1).catch(() => {})
        await pmClose
        await waitEvent(c.wpc, 'connect')
        assert.deepStrictEqual((await c.wpc.subscribe('a02/ok', 1)).map((s) => s.qos), [1])
        let pub = await newClient('a02-pub')
        await pub.wpc.publish('a02/ok', 'ok', 1)
        assert.deepStrictEqual(await c.inbox.waitCount(1), [{ topic: 'a02/ok', message: 'ok' }])
    })

    it('T-VER-01: MQTT 5之連線以Unacceptable protocol version拒絕且不派發client-in; 3.1.1與3.1照常', async function() {
        let srv = await newServer('v01')

        let mc5 = mqtt.connect(`${url}:${port}`, { clientId: 'v5', username: token, password: '', protocolVersion: 5, reconnectPeriod: 0 })
        raws.push(mc5)
        let r5 = await guardPm(new Promise((resolve) => {
            mc5.once('connect', () => resolve({ connected: true }))
            mc5.once('error', (err) => resolve({ err }))
        }), 10000, 'v5連線之結果')
        assert.strictEqual(r5.connected, undefined)
        assert.strictEqual(r5.err.code, 1) //aedes 1.x對v5之回應(CONNACK returnCode 1, Unacceptable protocol version)

        let r4 = await newRaw('v4', { protocolVersion: 4 })
        assert.deepStrictEqual(await subRaw(r4, ['v01/a']), [1])
        let r3 = await newRaw('v3', { protocolVersion: 3, protocolId: 'MQIsdp' })
        assert.deepStrictEqual(await subRaw(r3, ['v01/a']), [1])

        assert.deepStrictEqual(srv.events.filter((e) => e.type === 'client-in').map((e) => e.clientId).sort(), ['v3', 'v4'])
    })

})
