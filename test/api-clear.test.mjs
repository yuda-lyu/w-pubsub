import assert from 'assert'
import mqtt from 'mqtt'
import {
    guardPm,
    getTmpDir,
    cleanDir,
    spyMqttConnect,
    captureBroker,
    capturePersistence,
    injectPersistenceDelay,
    waitEvent,
    startServer,
    startClient,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): WPubsubClient.clear()之完成與不再連線, 對應規則帳本R-CLIENT-09
//案號T-CL-01~10
//
//同步法: 斷線以client端銷毀stream模擬(網路中斷); 在途之發布以銷毀stream(確認不及讀取)或扣住broker之PUBCOMP重現;
//「不再連線」為不發生之事, 以mqtt.js之connect()呼叫數及broker之client-in事件, 於數倍timeReconnect之觀察窗內不增加判定
describe('api-clear', function() {

    this.timeout(60000)

    let port = 8784 //各測試檔須使用不同port
    let host = '127.0.0.1'
    let dir = getTmpDir('api-clear')
    let token = 'token-for-clear'
    let url = 'mqtt://127.0.0.1'

    let servers = []
    let clients = []
    let gates = []
    let restores = []
    let unhandled = []
    let onUnhandled = (err) => {
        unhandled.push(err)
    }

    //newServer, 啟動server並取得其內部之broker與持久化, 回傳{ wps, events, errors, broker, capB, capP }
    let newServer = async(name, opt = {}) => {
        let capB = captureBroker()
        let capP = capturePersistence()
        restores.push(() => capB.restore(), () => capP.restore())
        let srv = await startServer({ port, host, storage: `${dir}/${name}`, tokens: [token], ...opt })
        await capB.ready()
        let x = { ...srv, broker: capB.get(), capB, capP }
        servers.push(x)
        return x
    }

    //newClient, 建立client並取得其內之mqtt.js用戶端(mc); bWait為false者不等connect
    let newClient = async(id, extra = {}, bWait = true) => {
        let origConnect = mqtt.MqttClient.prototype.connect
        let mc = null
        mqtt.MqttClient.prototype.connect = function(...args) {
            mc = this
            return origConnect.apply(this, args)
        }
        let c = null
        try {
            let opt = { url, port, token, clientId: id, timeReconnect: 100, ...extra }
            c = bWait ? await startClientConnected(opt) : startClient(opt)
        }
        finally {
            mqtt.MqttClient.prototype.connect = origConnect
        }
        let x = { ...c, mc }
        clients.push(x)
        return x
    }

    //settle, 將pm之了結收為{ ok }或{ err }, 供先掛處理再等待
    let settle = (pm) => pm.then((ok) => ({ ok }), (err) => ({ err }))

    //holdPubcomp, 扣住指定client之PUBCOMP(broker之incomingDelPacket); 回傳{ release, held }, held於扣住時了結
    let holdPubcomp = (id) => {
        let release = null
        let held = null
        let pmHeld = new Promise((resolve) => {
            held = resolve
        })
        let pmRelease = new Promise((resolve) => {
            release = resolve
        })
        gates.push(release)
        let restore = injectPersistenceDelay({
            incomingDelHook: async(client) => {
                if (client.id === id) {
                    held()
                    await pmRelease
                }
            },
        })
        restores.push(restore)
        return { release, held: pmHeld }
    }

    //flush, 待目前已排定之microtask皆執行(不讀任何I/O)
    let flush = () => new Promise((resolve) => process.nextTick(resolve))

    //delay, 僅用於「不發生」之觀察窗
    let delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

    before(function() {
        cleanDir(dir)
        process.on('unhandledRejection', onUnhandled)
    })

    after(function() {
        process.off('unhandledRejection', onUnhandled)
        cleanDir(dir)
    })

    afterEach(async function() {
        for (let release of gates.splice(0)) {
            release()
        }
        for (let c of clients.splice(0)) {
            c.mc.end(true)
        }
        for (let s of servers.splice(0)) {
            await guardPm(s.wps.clear(), 15000, 'server之clear')
        }
        for (let restore of restores.splice(0).reverse()) {
            restore()
        }
        assert.deepStrictEqual(unhandled.splice(0), [], '不得有未處理之拒絕')
    })

    for (let qos of [1, 2]) {
        it(`T-CL-01(qos ${qos}): 斷線後有在途發布時clear()仍完成, 該publish以Connection closed拒絕`, async function() {
            await newServer(`t01-${qos}`)
            let c = await newClient(`cl-01-${qos}`, { timeReconnect: 60000 })
            let pm = settle(c.wpc.publish('t/cl/01', 'x', qos))
            await flush()
            assert.strictEqual(Object.keys(c.mc.outgoing).length, 1, '前置: 發布在途')
            let pmOffline = waitEvent(c.wpc, 'offline')
            c.mc.stream.destroy()
            await pmOffline

            //spec: 斷線後有在途發布時clear()仍完成
            await guardPm(c.wpc.clear(), 5000, 'clear()')
            let r = await guardPm(pm, 5000, 'publish()')
            //spec: 放棄之在途發布以Error('Connection closed')拒絕, 不永久懸置
            assert.strictEqual(r.err && r.err.message, 'Connection closed')
        })
    }

    it('T-CL-02: 已連線之clear()等候在途發布期間連線中斷, 仍完成', async function() {
        let id = 'cl-02'
        await newServer('t02')
        let hold = holdPubcomp(id)
        let c = await newClient(id, { timeReconnect: 60000 })
        let pm = settle(c.wpc.publish('t/cl/02', 'x', 2))
        await guardPm(hold.held, 5000, 'broker扣住PUBCOMP')
        let pmClear = settle(c.wpc.clear())
        await flush()
        c.mc.stream.destroy()

        let rc = await guardPm(pmClear, 5000, 'clear()')
        assert.strictEqual(rc.err, undefined)
        let r = await guardPm(pm, 5000, 'publish()')
        assert.strictEqual(r.err && r.err.message, 'Connection closed')
    })

    it('T-CL-03: 已連線且未斷線者, clear()仍先等在途發布完成', async function() {
        let id = 'cl-03'
        await newServer('t03')
        let hold = holdPubcomp(id)
        let c = await newClient(id, { timeReconnect: 60000 })
        let pm = settle(c.wpc.publish('t/cl/03', 'x', 2))
        await guardPm(hold.held, 5000, 'broker扣住PUBCOMP')
        let bCleared = false
        let pmClear = c.wpc.clear().then(() => {
            bCleared = true
        })
        //第二次clear()不得使在途發布提早被放棄
        await guardPm(c.wpc.clear(), 5000, '第二次clear()')
        await delay(300)
        assert.strictEqual(bCleared, false, 'clear()應等在途發布之確認')
        hold.release()
        let r = await guardPm(pm, 5000, 'publish()')
        assert.strictEqual(r.ok, 'done')
        await guardPm(pmClear, 5000, 'clear()')
    })

    it('T-CL-04: offline監聽器內呼叫clear()後不再重連', async function() {
        let srv = await newServer('t04')
        let c = await newClient('cl-04')
        let spy = spyMqttConnect()
        restores.push(() => spy.restore())
        let nReconnect = 0
        c.wpc.on('reconnect', () => {
            nReconnect++
        })
        let pmClear = null
        let pmOffline = waitEvent(c.wpc, 'offline')
        c.wpc.on('offline', () => {
            pmClear = c.wpc.clear()
        })
        let nIn = srv.events.filter((e) => e.type === 'client-in').length
        c.mc.stream.destroy()
        await pmOffline
        await guardPm(pmClear, 5000, 'offline內之clear()')

        await delay(1000) //timeReconnect之10倍
        //spec: offline監聽器內呼叫clear()後不再重連
        assert.strictEqual(spy.calls, 0, 'connect()不得再被呼叫')
        assert.strictEqual(nReconnect, 0)
        assert.strictEqual(srv.events.filter((e) => e.type === 'client-in').length, nIn)
    })

    it('T-CL-05: reconnect監聽器內呼叫clear()後不留連線', async function() {
        let srv = await newServer('t05')
        let c = await newClient('cl-05')
        let nConnect = 0
        let pmClear = null
        let pmReconnect = waitEvent(c.wpc, 'reconnect')
        c.wpc.on('reconnect', () => {
            pmClear = c.wpc.clear()
        })
        let nIn = srv.events.filter((e) => e.type === 'client-in').length
        c.mc.stream.destroy()
        await pmReconnect
        c.wpc.on('connect', () => {
            nConnect++
        })
        await guardPm(pmClear, 5000, 'reconnect內之clear()')

        await delay(1000)
        //spec: reconnect監聽器內呼叫clear()後不再連上broker
        assert.strictEqual(c.mc.stream.destroyed, true, '該次重連之stream須銷毀')
        assert.strictEqual(c.mc.connected, false)
        assert.strictEqual(nConnect, 0)
        assert.strictEqual(srv.events.filter((e) => e.type === 'client-in').length, nIn)
    })

    it('T-CL-06: 連線建立中(CONNACK未回)呼叫clear(), 之後不得連上', async function() {
        let srv = await newServer('t06')
        srv.capB.close()
        let c = await newClient('cl-06', {}, false)
        let nConnect = 0
        c.wpc.on('connect', () => {
            nConnect++
        })
        await guardPm((async() => {
            while (srv.capB.held() === 0) {
                await delay(10)
            }
        })(), 5000, 'broker暫扣新連線')
        await guardPm(c.wpc.clear(), 5000, '連線中之clear()')
        srv.capB.open()

        await delay(1000)
        //spec: clear()完成後不留連線, 不再派發connect
        assert.strictEqual(nConnect, 0)
        assert.strictEqual(c.mc.stream.destroyed, true)
        assert.strictEqual(srv.events.filter((e) => e.type === 'client-in').length, 0)
    })

    it('T-CL-07: 處理函數處理中斷線, offline監聽器內clear()完成且不確認, 同clientId再連時重送', async function() {
        let id = 'cl-07'
        let srv = await newServer('t07')
        let release = null
        let gate = new Promise((resolve) => {
            release = resolve
        })
        gates.push(release)
        let called = null
        let pmCalled = new Promise((resolve) => {
            called = resolve
        })
        let c = await newClient(id, {
            handleMessage: () => {
                called()
                return gate
            },
        })
        //以qos 1訂閱: qos 2於PUBREC後訊息只在原用戶端之記憶體(R-HANDLE-01之限制)
        await c.wpc.subscribe('t/cl/07', 1)
        let pub = await newClient('cl-07-pub')
        await pub.wpc.publish('t/cl/07', 'm1', 2)
        await guardPm(pmCalled, 5000, '處理函數被呼叫')
        let pmClear = null
        let pmOffline = waitEvent(c.wpc, 'offline')
        c.wpc.on('offline', () => {
            pmClear = c.wpc.clear()
        })
        let nIn = srv.events.filter((e) => e.type === 'client-in' && e.clientId === id).length
        c.mc.stream.destroy()
        await pmOffline
        await guardPm(pmClear, 5000, '處理中且offline內之clear()')

        await delay(1000)
        assert.strictEqual(srv.events.filter((e) => e.type === 'client-in' && e.clientId === id).length, nIn, '不再重連')

        //spec(R-HANDLE-01): clear()時尚未了結者不確認, 下次以同clientId連線時重送
        let got = null
        let pmGot = new Promise((resolve) => {
            got = resolve
        })
        await newClient(id, {
            handleMessage: (x) => {
                got(x.message)
            },
        })
        assert.strictEqual(await guardPm(pmGot, 5000, '重送'), 'm1')
        assert.strictEqual(srv.errors.length, 0)
    })

    it('T-CL-08: 處理中且有在途發布時斷線, clear()完成且該publish拒絕', async function() {
        let id = 'cl-08'
        await newServer('t08')
        let release = null
        let gate = new Promise((resolve) => {
            release = resolve
        })
        gates.push(release)
        let called = null
        let pmCalled = new Promise((resolve) => {
            called = resolve
        })
        let c = await newClient(id, {
            timeReconnect: 60000,
            handleMessage: () => {
                called()
                return gate
            },
        })
        await c.wpc.subscribe('t/cl/08', 2)
        let pub = await newClient('cl-08-pub')
        await pub.wpc.publish('t/cl/08', 'm1', 2)
        await guardPm(pmCalled, 5000, '處理函數被呼叫')
        let pm = settle(c.wpc.publish('t/cl/08x', 'y', 2))
        await flush()
        let pmOffline = waitEvent(c.wpc, 'offline')
        c.mc.stream.destroy()
        await pmOffline

        await guardPm(c.wpc.clear(), 5000, 'clear()')
        let r = await guardPm(pm, 5000, 'publish()')
        assert.strictEqual(r.err && r.err.message, 'Connection closed')
    })

    it('T-CL-09: clear()等候訂閱確認期間斷線, 仍完成', async function() {
        let srv = await newServer('t09')
        let release = null
        let held = null
        let pmHeld = new Promise((resolve) => {
            held = resolve
        })
        let orig = srv.broker.authorizeSubscribe
        srv.broker.authorizeSubscribe = (client, sub, callback) => {
            release = () => orig.call(srv.broker, client, sub, callback)
            gates.push(release)
            held()
        }
        let c = await newClient('cl-09', { timeReconnect: 60000 })
        let pmSub = settle(c.wpc.subscribe('t/cl/09', 1))
        await guardPm(pmHeld, 5000, 'broker扣住SUBACK')
        let pmClear = settle(c.wpc.clear())
        await flush()
        c.mc.stream.destroy()

        let rc = await guardPm(pmClear, 5000, 'clear()')
        assert.strictEqual(rc.err, undefined)
        let r = await guardPm(pmSub, 5000, 'subscribe()')
        assert.ok(r.err, 'subscribe()應被拒絕')
    })

    it('T-CL-10: 已了結之發布不留在中止清單, clear()放棄之發布亦移出(長時間執行不累積)', async function() {
        await newServer('t10')

        //白箱: 中止清單為用戶端建構時所建之Set, 發布時放入中止函數; 於建構期間替換全域Set以取得之.
        //清單是否移除只影響記憶體累積, 公開介面觀察不到
        let OrigSet = globalThis.Set
        let lists = new OrigSet()
        class TrackedSet extends OrigSet {
            add(v) {
                if (typeof v === 'function') {
                    lists.add(this)
                }
                return super.add(v)
            }
        }
        let pmNew = null
        try {
            globalThis.Set = TrackedSet
            pmNew = newClient('cl-10', { timeReconnect: 60000 }, false) //bWait為false者建構於本行同步完成
        }
        finally {
            globalThis.Set = OrigSet
        }
        let c = await pmNew
        await waitEvent(c.wpc, 'connect', { ms: 15000 })

        for (let qos of [0, 1, 2]) {
            await guardPm(c.wpc.publish('t/cl/10', 'x', qos), 5000, `publish(qos ${qos})`)
        }
        assert.strictEqual(lists.size, 1, '前置: 取得中止清單')
        let [list] = [...lists]
        assert.strictEqual(list.size, 0, '已完成之發布應移出')

        let pm = settle(c.wpc.publish('t/cl/10', 'y', 1))
        await flush()
        assert.strictEqual(list.size, 1, '前置: 在途之發布列於清單')
        let pmOffline = waitEvent(c.wpc, 'offline')
        c.mc.stream.destroy()
        await pmOffline
        await guardPm(c.wpc.clear(), 5000, 'clear()')

        let r = await guardPm(pm, 5000, 'publish()')
        assert.strictEqual(r.err && r.err.message, 'Connection closed')
        assert.strictEqual(list.size, 0, '放棄之發布應移出')
    })

})
