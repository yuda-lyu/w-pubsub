import assert from 'assert/strict'
import dns from 'dns'
import net from 'net'
import { Level } from 'level'
import WPubsubServer from '../src/WPubsubServer.mjs'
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


//整合測試(本機起broker與client, 不連外): 伺服器端clear()之收尾——並行與重複呼叫共用同一次、一步失敗仍執行其後各步、監聽尚未開始時之關閉
//對應規則帳本R-BROKER-12; 埠以listen(0)取得之空埠, 只綁127.0.0.1
//關閉失敗以替身使該步回錯誤重現; 監聽前之位址解析以替身(dns.lookup)扣住與放行, 不連外
describe('api-server-clear', function() {

    this.timeout(60000)

    let host = '127.0.0.1'
    let url = 'mqtt://127.0.0.1'
    let token = 'token-for-server-clear'
    let dir = getTmpDir('api-server-clear')
    let nStorage = 0
    let newStorage = () => `${dir}/db${++nStorage}`

    //restores, 各案所掛之替身與所建之用戶端, 於afterEach依相反順序還原
    let restores = []

    let settle = (pm) => pm.then((ok) => ({ ok }), (err) => ({ err }))

    //newServer, 啟動伺服端並取得其broker
    let newServer = async(opt) => {
        let cap = captureBroker()
        try {
            let srv = await startServer({ host, tokens: [token], ...opt })
            await cap.ready()
            return { ...srv, broker: cap.get() }
        }
        finally {
            cap.restore()
        }
    }

    //canConnect, 該埠是否連得上
    let canConnect = (port) => new Promise((resolve) => {
        let s = net.connect(port, host)
        s.once('connect', () => {
            s.destroy()
            resolve(true)
        })
        s.once('error', () => resolve(false))
    })

    //stubLevelClose, 使LevelDB關閉後另回錯誤(實際已關閉); 記錄呼叫次數
    let stubLevelClose = (err) => {
        let st = { n: 0 }
        let orig = Level.prototype.close
        Level.prototype.close = async function(...args) {
            st.n++
            await orig.apply(this, args)
            if (err) {
                throw err
            }
        }
        restores.push(() => {
            delete Level.prototype.close //close繼承自父類別
            assert.strictEqual(Level.prototype.close, orig)
        })
        return st
    }

    //stubLookup, 扣住位址解析; release(err)放行(給err即解析失敗), held為已扣住之Promise
    let stubLookup = () => {
        let orig = dns.lookup
        let st = { release: null, held: null }
        st.held = new Promise((resolve) => {
            dns.lookup = (hostname, options, callback) => {
                let cb = typeof options === 'function' ? options : callback
                //options.all為true者(Node之net.Server.listen)之結果須為陣列, 給單一位址會使其改聽全部介面
                let bAll = options !== null && typeof options === 'object' && options.all === true
                st.release = (err) => {
                    if (err) {
                        cb(err)
                    }
                    else if (bAll) {
                        cb(null, [{ address: host, family: 4 }])
                    }
                    else {
                        cb(null, host, 4)
                    }
                }
                resolve()
            }
        })
        restores.push(() => {
            dns.lookup = orig
        })
        return st
    }

    //newHeldServer, 建立監聽前之位址解析被扣住之伺服端, 記錄其事件
    let newHeldServer = async(port, storage) => {
        let lk = stubLookup()
        let events = []
        let wps = new WPubsubServer({ port, host: 'held-host', storage, tokens: [token] })
        wps.on('server-listen', () => events.push('server-listen'))
        wps.on('server-error', (err) => events.push(`server-error ${err.message}`))
        await guardPm(lk.held, 5000, '位址解析被扣住')
        return { wps, events, lk }
    }

    before(function() {
        cleanDir(dir)
    })

    after(function() {
        cleanDir(dir)
    })

    afterEach(async function() {
        for (let f of restores.splice(0).reverse()) {
            await f()
        }
    })

    it('T-SCL-01: 並行與重複呼叫clear()共用同一次收尾: 各步各執行一次, 結果相同', async function() {
        let port = await getFreePort()
        let storage = newStorage()
        let srv = await newServer({ port, storage })
        let nBroker = 0
        let close = srv.broker.close
        srv.broker.close = function(...args) {
            nBroker++
            return close.apply(this, args)
        }
        let nServer = 0
        let closeNet = net.Server.prototype.close
        net.Server.prototype.close = function(...args) {
            nServer++
            return closeNet.apply(this, args)
        }
        restores.push(() => {
            net.Server.prototype.close = closeNet
        })
        let lv = stubLevelClose(null)
        let rs = await guardPm(Promise.all([srv.wps.clear(), srv.wps.clear(), srv.wps.clear()]), 10000, '並行之clear')
        assert.deepStrictEqual(rs, [undefined, undefined, undefined])
        assert.strictEqual(await guardPm(srv.wps.clear(), 5000, '完成後再呼叫'), undefined)
        assert.deepStrictEqual([nBroker, nServer, lv.n], [1, 1, 1])
        assert.strictEqual(await canConnect(port), false)
    })

    it('T-SCL-02: broker關閉失敗時, 埠與資料庫仍釋放(已連線之用戶端亦中斷)、以該錯誤拒絕, 同路徑同埠可再啟動', async function() {
        let port = await getFreePort()
        let storage = newStorage()
        let srv = await newServer({ port, storage })
        let c = await startClientConnected({ url, port, token, clientId: 'scl-02', timeReconnect: 200 })
        restores.push(() => guardPm(c.wpc.clear(), 10000, 'client之clear'))
        let origClose = srv.broker.close
        restores.push(() => new Promise((resolve) => origClose.call(srv.broker, resolve))) //替身未真的關閉者, 於案末關閉
        let errClose = new Error('broker close failed')
        srv.broker.close = (cb) => cb(errClose)
        let lv = stubLevelClose(null)
        let pmClose = waitEvent(c.wpc, 'close', { ms: 10000 })
        let pms = [srv.wps.clear(), srv.wps.clear()].map(settle)
        let rs = await guardPm(Promise.all(pms), 10000, 'clear')
        assert.deepStrictEqual(rs.map((r) => r.err === errClose), [true, true])
        assert.strictEqual(lv.n, 1, '資料庫已關閉')
        await pmClose

        let pmConnect = waitEvent(c.wpc, 'connect', { ms: 15000 })
        let srv2 = await newServer({ port, storage })
        restores.push(() => guardPm(srv2.wps.clear(), 10000, '第2個伺服端之clear'))
        assert.deepStrictEqual(srv2.errors, [])
        await pmConnect //原用戶端重連至新伺服端
    })

    it('T-SCL-03: 數步失敗時以第一個錯誤拒絕; broker.close同步拋錯者亦同', async function() {
        let port = await getFreePort()
        let srv = await newServer({ port, storage: newStorage() })
        let origClose = srv.broker.close
        restores.push(() => new Promise((resolve) => origClose.call(srv.broker, resolve)))
        let errBroker = new Error('first')
        srv.broker.close = () => {
            throw errBroker
        }
        let lv = stubLevelClose(new Error('second'))
        let r = await guardPm(settle(srv.wps.clear()), 10000, 'clear')
        assert.strictEqual(r.err, errBroker)
        assert.strictEqual(lv.n, 1)
        assert.strictEqual(await canConnect(port), false)
    })

    it('T-SCL-04: 只有資料庫關閉失敗者以該錯誤拒絕, 埠已釋放', async function() {
        let port = await getFreePort()
        let srv = await newServer({ port, storage: newStorage() })
        let errDb = new Error('db close failed')
        stubLevelClose(errDb)
        let r = await guardPm(settle(srv.wps.clear()), 10000, 'clear')
        assert.strictEqual(r.err, errDb)
        assert.strictEqual(await canConnect(port), false)
    })

    it('T-SCL-05: 位址解析未完成時呼叫clear(): 待監聽開始後關閉才完成, 之後連不上該埠, 不派發server-listen, 同路徑同埠可再啟動', async function() {
        let port = await getFreePort()
        let storage = newStorage()
        let { wps, events, lk } = await newHeldServer(port, storage)
        let bDone = false
        let pm = settle(wps.clear()).then((r) => {
            bDone = true
            return r
        })
        for (let i = 0; i < 20; i++) {
            await new Promise((resolve) => setImmediate(resolve))
        }
        assert.strictEqual(bDone, false, '監聽結果未知前不得視為已關閉')
        lk.release()
        assert.deepStrictEqual(await guardPm(pm, 10000, 'clear'), { ok: undefined })
        assert.strictEqual(await canConnect(port), false)
        assert.deepStrictEqual(events, [])
        for (let f of restores.splice(0).reverse()) {
            await f()
        }
        let srv2 = await newServer({ port, storage })
        await guardPm(srv2.wps.clear(), 10000, '第2個伺服端之clear')
        assert.deepStrictEqual(srv2.errors, [])
        assert.deepStrictEqual(events, [], '其後亦無晚到之事件')
    })

    it('T-SCL-06: 位址解析未完成時呼叫clear()而後解析失敗: clear()正常完成', async function() {
        let port = await getFreePort()
        let { wps, events, lk } = await newHeldServer(port, newStorage())
        let pm = settle(wps.clear())
        lk.release(new Error('lookup failed'))
        assert.deepStrictEqual(await guardPm(pm, 10000, 'clear'), { ok: undefined })
        assert.deepStrictEqual(events, ['server-error lookup failed'])
    })

    it('T-SCL-07: 埠被占用而監聽失敗者, clear()正常完成且資料庫釋放(監聽失敗之前與之後呼叫皆同)', async function() {
        let port = await getFreePort()
        let srv = await newServer({ port, storage: newStorage() })
        restores.push(() => guardPm(srv.wps.clear(), 10000, '占用者之clear'))
        let storage = newStorage()
        for (let bWait of [true, false]) {
            let wps = new WPubsubServer({ port, host, storage, tokens: [token] })
            let codes = []
            wps.on('server-error', (err) => codes.push(err.code))
            if (bWait) {
                await waitEvent(wps, 'server-error', { ms: 10000 })
            }
            assert.strictEqual(await guardPm(wps.clear(), 10000, 'clear'), undefined)
            assert.deepStrictEqual(codes, ['EADDRINUSE'])
        }
        assert.strictEqual(await canConnect(port), true, '占用者不受影響')
    })

    it('T-SCL-08: 未呼叫clear()者, server-listen照常派發一次', async function() {
        let port = await getFreePort()
        let { wps, events, lk } = await newHeldServer(port, newStorage())
        let pm = waitEvent(wps, 'server-listen', { ms: 10000 })
        lk.release()
        assert.deepStrictEqual(await pm, [{ port, address: { address: host, family: 'IPv4', port } }])
        await guardPm(wps.clear(), 10000, 'clear')
        assert.deepStrictEqual(events, ['server-listen'])
    })

    it('T-SCL-09: 已結束之連線不留在開啟中之連線紀錄(長時間執行不累積)', async function() {
        let port = await getFreePort()
        let srv = await newServer({ port, storage: newStorage() })
        restores.push(() => guardPm(srv.wps.clear(), 10000, 'clear'))
        //取得該紀錄: 伺服端收到連線時存入net.Socket之Set
        let set = null
        let pmClosed = null
        let proto = Set.prototype
        let origAdd = proto.add
        proto.add = function(v) {
            if (set === null && v instanceof net.Socket && v.localPort === port) {
                set = this
                pmClosed = new Promise((resolve) => v.once('close', resolve))
            }
            return origAdd.call(this, v)
        }
        let c = null
        try {
            c = await startClientConnected({ url, port, token, clientId: 'scl-09' })
        }
        finally {
            proto.add = origAdd
        }
        assert.ok(set instanceof Set, '須取得連線紀錄')
        assert.strictEqual(set.size, 1, '開啟中之連線留有紀錄')
        await guardPm(c.wpc.clear(), 10000, 'client之clear')
        await guardPm(pmClosed, 10000, '伺服端之連線結束')
        assert.strictEqual(set.size, 0, '結束後不留紀錄')
    })

})
