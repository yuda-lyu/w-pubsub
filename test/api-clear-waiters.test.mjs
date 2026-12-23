import assert from 'assert'
import net from 'net'
import path from 'path'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import {
    guardPm,
    getTmpDir,
    cleanDir,
    waitEvent,
    startServer,
    startClient,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): clear()與等待上線者(subscribe、unsubscribe、publish於離線期間之等待), 對應規則帳本R-CLIENT-02、R-CLIENT-10
//案號T-CW-01~14
//
//背景: 等待上線者掛一個約201秒之逾時計時器; clear()不了結等待者, 計時器亦不清, 行程於clear()後多活約201秒(逾時才reject)
//規格: clear()當下仍在等待者與clear()之後才呼叫者, 皆立即reject固定字串'exceeded attemptNum'(值同逾時), 移除等待監聽與逾時計時器; clear()後行程自然結束
//同步法: 計時器以攔截globalThis.setTimeout/clearTimeout記錄長逾時者(>=100000ms即等待上限)並核對皆已清除; 行程自然結束以子行程(不呼叫process.exit)量測, 見tools/childClearExit.mjs
describe('api-clear-waiters', function() {

    this.timeout(60000)

    let port = 8786 //各測試檔須使用不同port
    let host = '127.0.0.1'
    let url = 'mqtt://127.0.0.1'
    let token = 'token-for-clear-waiters'
    let dir = getTmpDir('api-clear-waiters')
    let keyOnline = '__online__'
    let fileChild = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'tools', 'childClearExit.mjs')

    let unhandled = []
    let onUnhandled = (err) => {
        unhandled.push(err)
    }

    let delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

    //getFreePort, 取一個無人使用之埠(只綁127.0.0.1)
    let getFreePort = () => new Promise((resolve, reject) => {
        let s = net.createServer()
        s.once('error', reject)
        s.listen(0, host, () => {
            let p = s.address().port
            s.close(() => resolve(p))
        })
    })

    //ops, 三種等待上線之操作
    let ops = [
        { name: 'subscribe', run: (w, t) => w.subscribe(t, 1) },
        { name: 'unsubscribe', run: (w, t) => w.unsubscribe(t) },
        { name: 'publish', run: (w, t) => w.publish(t, 'm', 1) },
    ]

    //pending, 記錄呼叫之結果(settled未完成為null; done於完成(成功或失敗)時resolve)
    let pending = (pm) => {
        let o = { settled: null, done: null }
        o.done = pm.then((res) => {
            o.settled = { ok: true, res }
        }, (err) => {
            o.settled = { ok: false, err }
        })
        return o
    }

    //spyLongTimers, 攔截globalThis.setTimeout與clearTimeout, 記錄長逾時(>=100000ms, 即等待上線之上限)之計時器、被清除者與各計時器被呼叫clearTimeout之次數; 其餘委派原函數; 回傳{ caps, cleared, counts, restore }
    let spyLongTimers = () => {
        let caps = []
        let cleared = new Set()
        let counts = new Map()
        let origSetTimeout = globalThis.setTimeout
        let origClearTimeout = globalThis.clearTimeout
        globalThis.setTimeout = (fn, ms, ...args) => {
            let h = origSetTimeout(fn, ms, ...args)
            if (ms >= 100000) {
                caps.push(h)
            }
            return h
        }
        globalThis.clearTimeout = (h) => {
            cleared.add(h)
            counts.set(h, (counts.get(h) ?? 0) + 1)
            return origClearTimeout(h)
        }
        return {
            caps,
            cleared,
            counts,
            restore: () => {
                globalThis.setTimeout = origSetTimeout
                globalThis.clearTimeout = origClearTimeout
            },
        }
    }

    //runChild, 以子行程執行tools/childClearExit.mjs之情境, 回傳{ code, bKilled, msExit(自RESULT行起至行程結束之毫秒數), obs, errOut }
    //行程於RESULT後15000ms仍未結束即終止(僅防懸置, 規格為5000ms內結束)
    let runChild = (scene) => new Promise((resolve) => {
        let p = spawn(process.execPath, [fileChild, scene, `${dir}/${scene}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
        let out = ''
        let errOut = ''
        let tResult = null
        let bKilled = false
        let kill = () => {
            bKilled = true
            p.kill()
        }
        let timerAll = setTimeout(kill, 40000) //始終未印RESULT
        let timerExit = null
        p.stdout.on('data', (b) => {
            out += b
            if (tResult === null && out.includes('RESULT ')) {
                tResult = Date.now()
                timerExit = setTimeout(kill, 15000)
            }
        })
        p.stderr.on('data', (b) => {
            errOut += b
        })
        p.on('close', (code) => {
            clearTimeout(timerAll)
            clearTimeout(timerExit)
            let m = /RESULT (.*)\n/.exec(out)
            resolve({ code, bKilled, msExit: tResult === null ? null : Date.now() - tResult, obs: m ? JSON.parse(m[1]) : null, errOut })
        })
    })

    //assertExit, 子行程於RESULT後5000ms內自然結束(離開碼0、未被終止)
    let assertExit = (r) => {
        assert.strict.ok(r.obs !== null, `子行程未印RESULT: ${r.errOut}`)
        assert.strict.deepStrictEqual(r.bKilled, false, `行程於clear()後仍存活(RESULT後15000ms仍未結束, 已終止): ${JSON.stringify(r.obs)}`)
        assert.strict.deepStrictEqual(r.code, 0, r.errOut)
        assert.strict.ok(r.msExit <= 5000, `行程應於RESULT後5000ms內結束, 實際${r.msExit}ms`)
    }

    before(function() {
        cleanDir(dir)
        process.on('unhandledRejection', onUnhandled)
    })

    after(function() {
        process.off('unhandledRejection', onUnhandled)
        cleanDir(dir)
    })

    afterEach(function() {
        assert.strict.deepStrictEqual(unhandled.splice(0), [], '不得有未處理之拒絕')
    })

    it('T-CW-01: clear()當下仍在等待上線者(三種操作)立即reject exceeded attemptNum, 等待監聽與逾時計時器皆已清除', async function() {
        let portDead = await getFreePort()
        let spy = spyLongTimers()
        let c = null
        try {
            c = startClient({ url, port: portDead, token, clientId: 'cw-01', timeReconnect: 100 })
            let os = ops.map((op) => pending(op.run(c.wpc, `cw/01/${op.name}`)))
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), ops.length, '三個等待者各掛一個內部監聽')
            assert.strict.deepStrictEqual(spy.caps.length, ops.length, '每個等待者各有一個等待上限之計時器')
            assert.strict.ok(os.every((o) => o.settled === null))

            await c.wpc.clear()
            await guardPm(Promise.all(os.map((o) => o.done)), 2000, '三個等待者於clear()後了結')

            os.forEach((o, i) => {
                assert.strict.deepStrictEqual(o.settled, { ok: false, err: 'exceeded attemptNum' }, ops[i].name)
            })
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), 0, '內部等待監聽須歸零')
            assert.strict.ok(spy.caps.every((h) => spy.cleared.has(h)), '等待上限之計時器須皆已清除(否則行程被拖住最久201秒)')
        }
        finally {
            spy.restore()
            if (c) {
                await c.wpc.clear()
            }
        }
    })

    it('T-CW-02: clear()之後才呼叫(三種操作)立即reject exceeded attemptNum, 不掛等待監聽與逾時計時器', async function() {
        let portDead = await getFreePort()
        let c = startClient({ url, port: portDead, token, clientId: 'cw-02', timeReconnect: 100 })
        await c.wpc.clear()

        let spy = spyLongTimers()
        try {
            let os = ops.map((op) => pending(op.run(c.wpc, `cw/02/${op.name}`)))
            await guardPm(Promise.all(os.map((o) => o.done)), 2000, '三個呼叫於clear()後立即了結')

            os.forEach((o, i) => {
                assert.strict.deepStrictEqual(o.settled, { ok: false, err: 'exceeded attemptNum' }, ops[i].name)
            })
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), 0)
            assert.strict.deepStrictEqual(spy.caps.length, 0, 'clear()後不得再建立等待上限之計時器')
        }
        finally {
            spy.restore()
        }
    })

    it('T-CW-03: 曾上線而後離線(broker關閉)之等待者, clear()立即reject, 計時器皆已清除', async function() {
        let portSrv = await getFreePort()
        let srv = await startServer({ port: portSrv, host, storage: `${dir}/t03`, tokens: [token] })
        let spy = null
        let c = null
        try {
            c = await startClientConnected({ url, port: portSrv, token, clientId: 'cw-03', timeReconnect: 100 })
            let pmClose = waitEvent(c.wpc, 'close')
            await srv.wps.clear()
            await pmClose

            spy = spyLongTimers()
            let o = pending(c.wpc.publish('cw/03/t', 'm', 1))
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), 1)
            assert.strict.deepStrictEqual(spy.caps.length, 1)

            await c.wpc.clear()
            await guardPm(o.done, 2000, 'clear()後等待者了結')
            assert.strict.deepStrictEqual(o.settled, { ok: false, err: 'exceeded attemptNum' })
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), 0)
            assert.strict.ok(spy.caps.every((h) => spy.cleared.has(h)))
        }
        finally {
            if (spy) {
                spy.restore()
            }
            if (c) {
                await c.wpc.clear()
            }
        }
    })

    it('T-CW-04: 先上線而後clear(): 已被喚醒之等待者照常完成, clear()不再動它(無多餘之reject, 不再對其計時器呼叫clearTimeout)', async function() {
        let portLate = await getFreePort()
        let spy = spyLongTimers()
        let c = null
        let srv = null
        try {
            c = startClient({ url, port: portLate, token, clientId: 'cw-04', timeReconnect: 100 })
            let o = pending(c.wpc.subscribe('cw/04/t', 1))
            await delay(300) //等待者仍在等(broker尚未啟動)
            assert.strict.ok(o.settled === null)
            assert.strict.deepStrictEqual(spy.caps.length, 1, '一個等待者, 一個等待上限之計時器')

            srv = await startServer({ port: portLate, host, storage: `${dir}/t04`, tokens: [token] })
            await guardPm(o.done, 20000, '上線後等待者完成')
            assert.strict.deepStrictEqual(o.settled.ok, true)
            assert.strict.deepStrictEqual(o.settled.res, [{ topic: 'cw/04/t', qos: 1 }])
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), 0)
            //被喚醒時其計時器已清除一次(已了結之等待者須自中止清單移除, 否則clear()會再動它)
            assert.strict.deepStrictEqual(spy.counts.get(spy.caps[0]), 1)

            await c.wpc.clear()
            c = null
            assert.strict.deepStrictEqual(spy.counts.get(spy.caps[0]), 1, 'clear()不再對已了結之等待者呼叫clearTimeout')
        }
        finally {
            spy.restore()
            if (c) {
                await c.wpc.clear()
            }
            if (srv) {
                await srv.wps.clear()
            }
        }
    })

    it('T-CW-05: 離線之用戶端clear()後, 行程自然結束(不被等待上線之計時器拖住), 等待者與其後之呼叫皆以exceeded attemptNum reject', async function() {
        let r = await runChild('client-offline')
        assertExit(r)
        assert.strict.deepStrictEqual(r.obs.calls, {
            subscribe: { err: 'exceeded attemptNum' },
            unsubscribe: { err: 'exceeded attemptNum' },
            publish: { err: 'exceeded attemptNum' },
        })
        assert.strict.deepStrictEqual(r.obs.post, { err: 'exceeded attemptNum' })
        assert.strict.ok(r.obs.clearMs < 3000, `clear()應即返回, 實際${r.obs.clearMs}ms`)
    })

    it('T-CW-06: 曾上線而後broker關閉之用戶端clear()後, 行程自然結束', async function() {
        let r = await runChild('client-broker-down')
        assertExit(r)
        assert.strict.deepStrictEqual(r.obs.calls, { publish: { err: 'exceeded attemptNum' } })
    })

    it('T-CW-07: 離線之服務調用用戶端clear()後, 行程自然結束; 請求以client cleared reject, 不記錄訂閱失敗', async function() {
        let r = await runChild('comu-offline')
        assertExit(r)
        assert.strict.deepStrictEqual(r.obs.calls, { req: { err: 'client cleared' } })
        assert.strict.deepStrictEqual(r.obs.logs, [], 'clear()而不再上線者非訂閱失敗, 不得記錄')
    })

    it('T-CW-08: 已連線之服務調用用戶端有請求進行中(預設逾時300000ms)時clear(), 行程自然結束(行為保持)', async function() {
        let r = await runChild('comu-online')
        assertExit(r)
        assert.strict.deepStrictEqual(r.obs.calls, { req: { err: 'client cleared' } })
    })

    it('T-CW-14: 提供服務者有請求等待procFun回覆(預設上限300000ms)時clear(), 行程自然結束', async function() {
        let r = await runChild('comu-provider')
        assertExit(r)
        assert.strict.deepStrictEqual(r.obs.extra, { received: 1 })
        assert.strict.deepStrictEqual(r.obs.calls, { req: { err: 'client cleared' } })
    })

    it('T-CW-09: 埠已被占用而啟動失敗之伺服端, clear()即返回且行程自然結束(行為保持; 未能重現「久不返回」)', async function() {
        let r = await runChild('server-port-busy')
        assertExit(r)
        assert.strict.deepStrictEqual(r.obs.extra, { code: 'EADDRINUSE' })
        assert.strict.ok(r.obs.clearMs < 3000, `clear()應即返回, 實際${r.obs.clearMs}ms`)
    })

    //首次訂閱前發布之訊息不會送達(設計事實, README〈何時用 / 不適用〉): broker只為已有訂閱之session保存訊息, 無訂閱即無處可存
    for (let qos of [1, 2]) {
        it(`T-CW-10(qos ${qos}): 首次訂閱某主題之前發布至該主題之訊息不會送達, 訂閱之後離線期間之訊息則於重連後補收`, async function() {
            let topic = `cw/10/q${qos}`
            let idSub = `cw-10-sub-${qos}`
            let srv = await startServer({ port, host, storage: `${dir}/t10-${qos}`, tokens: [token] })
            let pub = null
            let sub1 = null
            let sub2 = null
            try {
                pub = await startClientConnected({ url, port, token, clientId: `cw-10-pub-${qos}`, timeReconnect: 100 })

                //首次訂閱前發布
                await pub.wpc.publish(topic, 'before-first-subscribe', qos)

                //訂閱(首次), 其後離線
                sub1 = await startClientConnected({ url, port, token, clientId: idSub, timeReconnect: 100 })
                await sub1.wpc.subscribe(topic, qos)
                await sub1.wpc.clear()

                //離線期間發布
                await pub.wpc.publish(topic, 'while-offline', qos)

                //同一clientId重連(不再訂閱): 收到離線期間之訊息, 收不到首次訂閱前之訊息
                sub2 = startClient({ url, port, token, clientId: idSub, timeReconnect: 100 })
                await sub2.inbox.waitMatch((m) => m.message === 'while-offline', 20000)
                await delay(300) //「不發生」之觀察窗: 首次訂閱前之訊息無處可存, 不會再到
                assert.strict.deepStrictEqual(sub2.inbox.msgs.map((m) => m.message), ['while-offline'])
            }
            finally {
                for (let c of [pub, sub1, sub2]) {
                    if (c) {
                        await c.wpc.clear()
                    }
                }
                await srv.wps.clear()
            }
        })
    }

    //以下兩案為行為保持(修改前後相同): clear()與連線關閉(online轉為false)之間不屬「等待上線」, 呼叫續行而由mqtt.js以Error('client disconnecting')立即reject(README、JSDoc已載)
    it('T-CW-11: 已連線時clear()之後(連線尚未關閉)才呼叫三種操作, 不懸置: 由mqtt.js以Error(client disconnecting)立即reject, 不掛等待上線之計時器(行為保持)', async function() {
        let srv = await startServer({ port, host, storage: `${dir}/t11`, tokens: [token] })
        let c = null
        let spy = null
        try {
            c = await startClientConnected({ url, port, token, clientId: 'cw-11', timeReconnect: 100 })
            spy = spyLongTimers()
            let pmClear = c.wpc.clear()
            let os = ops.map((op) => pending(op.run(c.wpc, `cw/11/${op.name}`)))
            await guardPm(Promise.all(os.map((o) => o.done)), 2000, '三個呼叫於clear()後即了結')
            for (let o of os) {
                assert.strict.deepStrictEqual(o.settled.ok, false)
                assert.strict.ok(o.settled.err instanceof Error && /disconnecting/.test(o.settled.err.message), `reject值應為mqtt.js之Error(client disconnecting), 實際${String(o.settled.err)}`)
            }
            assert.strict.deepStrictEqual(spy.caps.length, 0, '連線仍為上線狀態, 不經等待上線, 不掛逾時計時器')
            await pmClear
        }
        finally {
            if (spy) {
                spy.restore()
            }
            if (c) {
                await c.wpc.clear()
            }
            await srv.wps.clear()
        }
    })

    it('T-CW-12: 離線之等待者存在時於offline監聽器內呼叫clear(): 等待者皆立即reject exceeded attemptNum, 逾時計時器與等待監聽皆已清除, 不再重連', async function() {
        let portDead = await getFreePort()
        let spy = spyLongTimers()
        let c = null
        let pmClear = null
        let nOffline = 0
        try {
            c = startClient({ url, port: portDead, token, clientId: 'cw-12', timeReconnect: 100 })
            c.wpc.on('offline', () => {
                nOffline++
                if (pmClear === null) {
                    pmClear = c.wpc.clear()
                }
            })
            let os = ops.map((op) => pending(op.run(c.wpc, `cw/12/${op.name}`)))
            assert.strict.deepStrictEqual(spy.caps.length, ops.length, '每個等待者各有一個等待上限之計時器')

            await guardPm(Promise.all(os.map((o) => o.done)), 5000, '連線失敗而觸發offline監聽器內之clear()後, 三個等待者了結')
            for (let o of os) {
                assert.strict.deepStrictEqual(o.settled, { ok: false, err: 'exceeded attemptNum' })
            }
            assert.strict.deepStrictEqual(spy.caps.every((h) => spy.cleared.has(h)), true, '等待上線之逾時計時器皆已清除')
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), 0)
            assert.strict.ok(pmClear !== null)
            await guardPm(pmClear, 3000, 'clear()返回')

            //不再重連: 其後不再有offline事件(timeReconnect 100 ms之數倍內)
            let n = nOffline
            await delay(500)
            assert.strict.deepStrictEqual(nOffline, n)
        }
        finally {
            spy.restore()
            if (c) {
                await c.wpc.clear()
            }
        }
    })

    it('T-CW-13: 離線之等待者於connect監聽器內同步clear(): 已被上線喚醒者由mqtt.js以Error(client disconnecting)立即reject, 不懸置, 逾時計時器皆已清除(行為保持)', async function() {
        let portLate = await getFreePort()
        let spy = spyLongTimers()
        let c = null
        let srv = null
        let pmClear = null
        try {
            c = startClient({ url, port: portLate, token, clientId: 'cw-13', timeReconnect: 100 })
            c.wpc.on('connect', () => {
                pmClear = c.wpc.clear()
            })
            let os = ops.map((op) => pending(op.run(c.wpc, `cw/13/${op.name}`)))
            await delay(300) //等待者仍在等(broker尚未啟動)
            assert.strict.ok(os.every((o) => o.settled === null))
            assert.strict.deepStrictEqual(spy.caps.length, ops.length, '每個等待者各有一個等待上限之計時器')

            srv = await startServer({ port: portLate, host, storage: `${dir}/t13`, tokens: [token] })
            await guardPm(Promise.all(os.map((o) => o.done)), 20000, '上線後三個等待者了結')
            for (let o of os) {
                assert.strict.deepStrictEqual(o.settled.ok, false)
                assert.strict.ok(o.settled.err instanceof Error && /disconnecting/.test(o.settled.err.message), `reject值應為mqtt.js之Error(client disconnecting), 實際${String(o.settled.err)}`)
            }
            assert.strict.deepStrictEqual(spy.caps.every((h) => spy.cleared.has(h)), true, '等待上線之逾時計時器皆已清除')
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), 0)
            assert.strict.ok(pmClear !== null, 'connect監聽器已呼叫clear()')
            await pmClear
        }
        finally {
            spy.restore()
            if (c) {
                await c.wpc.clear()
            }
            if (srv) {
                await srv.wps.clear()
            }
        }
    })

})
