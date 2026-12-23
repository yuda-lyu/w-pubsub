import assert from 'assert/strict'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    guardPm,
    expectReject,
    getTmpDir,
    cleanDir,
    waitEvent,
    waitServerSubscribed,
    startServer,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'
import { getFreePort } from './tools/childCommon.mjs'


//整合測試(本機起broker與client, 不連外): 提供服務者等待procFun回覆之終點(沒有監聽器、逾本端opt.timeout、clear())
//對應規則帳本R-COMU-09; 埠以listen(0)取得之空埠, 只綁127.0.0.1
//同步法: 監聽器收到請求、呼叫端收到回覆、伺服端確認訂閱皆以事件等待; 「不再回覆」以旁聽呼叫端收件topic者計數, 並以同一呼叫端之後一次調用之回覆為屏障
describe('api-comu-wait', function() {

    this.timeout(60000)

    let url = 'mqtt://127.0.0.1'
    let token = 'token-for-comu-wait'
    let dir = getTmpDir('api-comu-wait')
    let port = null
    let srv = null
    let nId = 0
    let clients = []

    let unhandled = []
    let onUnhandled = (err) => {
        unhandled.push(err)
    }

    let flush = async() => {
        await new Promise((resolve) => setImmediate(resolve))
        await new Promise((resolve) => setImmediate(resolve))
    }

    //startComu, 建立服務調用用戶端(等connect與各func之訂閱確認), 案末關閉
    let startComu = async(serviceName, funcs, opt = {}, onProc = null) => {
        let clientId = `cwt-${++nId}`
        let c = new WPubsubClientComu(serviceName, funcs, { url, port, token, clientId, timeReconnect: 300, ...opt })
        clients.push(c)
        if (onProc) {
            c.on('procFun', onProc)
        }
        await waitEvent(c, 'connect')
        for (let f of funcs) {
            await waitServerSubscribed(srv, clientId, `${serviceName}:${f}`)
        }
        return { c, clientId }
    }

    //startReq, 僅調用者; 另以旁聽者訂閱其收件topic, outputs為送達該處之全部回覆
    let startReq = async() => {
        let { c, clientId } = await startComu(`cwt-req-${nId}`, [])
        let idTap = `cwt-tap-${nId}`
        let tap = await startClientConnected({ url, port, token, clientId: idTap, timeReconnect: 300 })
        clients.push(tap.wpc)
        await tap.wpc.subscribe(`wpubsub/res/${clientId}`, 2)
        return { c, tap }
    }

    //spyTimers, 記錄指定毫秒數之計時器與被清除者
    let spyTimers = (ms) => {
        let caps = []
        let cleared = new Set()
        let origSet = globalThis.setTimeout
        let origClear = globalThis.clearTimeout
        globalThis.setTimeout = (fn, t, ...args) => {
            let h = origSet(fn, t, ...args)
            if (t === ms) {
                caps.push(h)
            }
            return h
        }
        globalThis.clearTimeout = (h) => {
            cleared.add(h)
            return origClear(h)
        }
        return {
            caps,
            nOpen: () => caps.filter((h) => !cleared.has(h)).length,
            restore: () => {
                globalThis.setTimeout = origSet
                globalThis.clearTimeout = origClear
            },
        }
    }

    //genHold, 收到請求而不回覆之監聽器: 以got(n)等到第n筆, evs為收到之事件物件
    let genHold = () => {
        let evs = []
        let waiters = []
        let onProc = (e) => {
            evs.push(e)
            waiters = waiters.filter((w) => {
                if (evs.length >= w.n) {
                    w.resolve()
                    return false
                }
                return true
            })
        }
        let got = (n) => guardPm(new Promise((resolve) => {
            if (evs.length >= n) {
                return resolve()
            }
            waiters.push({ n, resolve })
        }), 10000, `監聽器收到第${n}筆請求`)
        return { evs, onProc, got }
    }

    before(async function() {
        cleanDir(dir)
        process.on('unhandledRejection', onUnhandled)
        port = await getFreePort()
        srv = await startServer({ port, host: '127.0.0.1', storage: `${dir}/db`, tokens: [token] })
    })

    after(async function() {
        process.off('unhandledRejection', onUnhandled)
        await srv.wps.clear()
        cleanDir(dir)
    })

    afterEach(async function() {
        for (let c of clients.splice(0).reverse()) {
            await guardPm(c.clear(), 10000, 'client之clear')
        }
        await flush()
        assert.deepStrictEqual(unhandled.splice(0), [], '不得有未處理之拒絕')
    })

    it('T-PWAIT-01: 沒有任何procFun監聽器時立即回覆固定訊息(opt.timeout為0亦同), 監聽器全部移除者亦同; 掛上後照常處理', async function() {
        let { c: svc } = await startComu('cwt-svc1', ['f'], { timeout: 0 })
        let { c: req, tap } = await startReq()

        assert.strictEqual(await expectReject(req.reqServiceFunc('cwt-svc1', 'f', {}, { timeout: 0 }), 10000, '沒有監聽器'), 'no procFun listener')

        let onProc = ({ input, pm }) => pm.resolve(input.a + 1)
        svc.on('procFun', onProc)
        assert.strictEqual(await guardPm(req.reqServiceFunc('cwt-svc1', 'f', { a: 1 }), 10000, '有監聽器'), 2)

        svc.off('procFun', onProc)
        assert.strictEqual(await expectReject(req.reqServiceFunc('cwt-svc1', 'f', {}, { timeout: 0 }), 10000, '監聽器已移除'), 'no procFun listener')

        //每筆請求恰一則回覆
        let msgs = await tap.inbox.waitCount(3)
        assert.deepStrictEqual(msgs.map((m) => m.message.output), [
            { state: 'error', msg: 'no procFun listener' },
            { state: 'success', msg: 2 },
            { state: 'error', msg: 'no procFun listener' },
        ])
    })

    it('T-PWAIT-02: 監聽器逾本端opt.timeout仍未回覆者, 呼叫端收到固定訊息; 其後才了結之pm(resolve或reject)不再回覆', async function() {
        let hold = genHold()
        await startComu('cwt-svc2', ['f', 'next'], { timeout: 200 }, (e) => {
            if (e.func === 'next') {
                return e.pm.resolve('next')
            }
            hold.onProc(e)
        })
        let { c: req, tap } = await startReq()

        let r1 = await expectReject(req.reqServiceFunc('cwt-svc2', 'f', { k: 1 }, { timeout: 0 }), 10000, '逾時1')
        let r2 = await expectReject(req.reqServiceFunc('cwt-svc2', 'f', { k: 2 }, { timeout: 0 }), 10000, '逾時2')
        assert.deepStrictEqual([r1, r2], ['procFun timeout', 'procFun timeout'])
        assert.strictEqual(hold.evs.length, 2)

        //遲到之了結
        hold.evs[0].pm.resolve('late')
        hold.evs[1].pm.reject(new Error('late'))
        await flush()

        //屏障: 其後之調用回覆後, 收件topic上之回覆恰為三則
        assert.strictEqual(await guardPm(req.reqServiceFunc('cwt-svc2', 'next', {}), 10000, '其後之調用'), 'next')
        let msgs = await tap.inbox.waitMatch((m) => m.message.output.msg === 'next')
        assert.deepStrictEqual(msgs.map((m) => m.message.output), [
            { state: 'error', msg: 'procFun timeout' },
            { state: 'error', msg: 'procFun timeout' },
            { state: 'success', msg: 'next' },
        ])
        assert.deepStrictEqual(Object.keys(hold.evs[0]).sort(), ['func', 'input', 'pm'], 'procFun之事件物件不含呼叫者身分')
    })

    it('T-PWAIT-03: 等待上限為本端opt.timeout(未給為300000, 數字字串採用, 0不設計時器), 監聽器了結(resolve或reject)後計時器即清除', async function() {
        for (let [desc, opt, ms] of [
            ['未給', {}, 300000],
            ['字串60000', { timeout: '60000' }, 60000],
            ['無效改用預設', { timeout: 'x' }, 300000],
        ]) {
            for (let bOk of [true, false]) {
                let hold = genHold()
                await startComu(`cwt-svc3-${nId}`, ['f'], opt, hold.onProc)
                let name = `cwt-svc3-${nId - 1}`
                let { c: req } = await startReq()
                let spy = spyTimers(ms)
                try {
                    //呼叫端不設逾時, 故記錄到者皆為提供者之計時器
                    let pm = req.reqServiceFunc(name, 'f', {}, { timeout: 0 })
                    pm.catch(() => {})
                    await hold.got(1)
                    await flush()
                    assert.strictEqual(spy.caps.length, 1, `${desc}: 恰一個等待上限之計時器`)
                    assert.strictEqual(spy.nOpen(), 1)
                    if (bOk) {
                        hold.evs[0].pm.resolve('ok')
                        assert.strictEqual(await guardPm(pm, 10000, desc), 'ok')
                    }
                    else {
                        hold.evs[0].pm.reject('no')
                        assert.strictEqual(await expectReject(pm, 10000, desc), 'no')
                    }
                    assert.strictEqual(spy.nOpen(), 0, `${desc}: 了結後須清除`)
                }
                finally {
                    spy.restore()
                }
            }
        }

        //0: 不設上限
        let hold = genHold()
        await startComu('cwt-svc3-z', ['f'], { timeout: 0 }, hold.onProc)
        let { c: req } = await startReq()
        let all = []
        let origSet = globalThis.setTimeout
        globalThis.setTimeout = (fn, t, ...args) => {
            if (t === 0 || t === 300000) {
                all.push(t)
            }
            return origSet(fn, t, ...args)
        }
        try {
            let pm = req.reqServiceFunc('cwt-svc3-z', 'f', {}, { timeout: 0 })
            await hold.got(1)
            await flush()
            assert.deepStrictEqual(all, [])
            hold.evs[0].pm.resolve('ok-0')
            assert.strictEqual(await guardPm(pm, 10000, 'timeout為0'), 'ok-0')
        }
        finally {
            globalThis.setTimeout = origSet
        }
    })

    it('T-PWAIT-04: clear()時仍在等待者不再等待且計時器已清除, 其後才了結之pm不回覆; 於監聽器內呼叫clear()者亦不建立計時器', async function() {
        let hold = genHold()
        let { c: svc } = await startComu('cwt-svc4', ['f'], {}, hold.onProc)
        let { c: req, tap } = await startReq()
        let spy = spyTimers(300000)
        let logs = []
        let origLog = console.log
        console.log = (...args) => logs.push(args)
        try {
            let pms = [1, 2].map((k) => expectReject(req.reqServiceFunc('cwt-svc4', 'f', { k }, { timeout: 1500 }), 10000, `請求${k}`))
            await hold.got(2)
            await flush()
            assert.strictEqual(spy.nOpen(), 2)
            await guardPm(svc.clear(), 10000, 'clear')
            await flush()
            assert.strictEqual(spy.nOpen(), 0, 'clear()後不得留有等待上限之計時器')
            hold.evs[0].pm.resolve('late')
            hold.evs[1].pm.reject(new Error('late'))
            await flush()
            assert.deepStrictEqual(await Promise.all(pms), ['request timeout', 'request timeout'], '不回覆, 由呼叫端逾時了結')

            //監聽器內呼叫clear()
            let pmClear = null
            let n = spy.caps.length
            let evLast = null
            let { c: svc2 } = await startComu('cwt-svc4b', ['f'], {}, (e) => {
                evLast = e
                pmClear = svc2.clear()
            })
            assert.strictEqual(await expectReject(req.reqServiceFunc('cwt-svc4b', 'f', {}, { timeout: 500 }), 10000, '監聽器內clear'), 'request timeout')
            await guardPm(pmClear, 10000, '監聽器內之clear')
            assert.strictEqual(spy.caps.length, n, '已clear者不建立計時器')
            evLast.pm.reject(new Error('late-2'))
            await flush()

            assert.deepStrictEqual(tap.inbox.msgs, [])
            assert.deepStrictEqual(logs, [], '不回覆者非發布失敗, 不得記錄')
        }
        finally {
            console.log = origLog
            spy.restore()
        }
    })

    it('T-PWAIT-06: 已了結(回覆、逾時)之請求不留在中止清單(長時間提供服務不累積)', async function() {
        //白箱: 中止清單為建構時所建之Set, 等待時放入Promise; 於建構期間替換全域Set以取得之(是否移除只影響記憶體累積, 公開介面觀察不到)
        let OrigSet = globalThis.Set
        let lists = new OrigSet()
        class TrackedSet extends OrigSet {
            add(v) {
                if (v instanceof Promise) {
                    lists.add(this)
                }
                return super.add(v)
            }
        }
        let hold = genHold()
        let pmSvc = null
        try {
            globalThis.Set = TrackedSet
            pmSvc = startComu('cwt-svc6', ['f'], { timeout: 200 }, hold.onProc) //建構於本行同步完成
        }
        finally {
            globalThis.Set = OrigSet
        }
        await pmSvc
        let { c: req } = await startReq()

        let pm = req.reqServiceFunc('cwt-svc6', 'f', {}, { timeout: 0 })
        await hold.got(1)
        assert.strictEqual(lists.size, 1, '前置: 取得中止清單')
        let [list] = [...lists]
        assert.strictEqual(list.size, 1, '前置: 等待中之請求列於清單')
        hold.evs[0].pm.resolve('ok')
        assert.strictEqual(await guardPm(pm, 10000, '回覆'), 'ok')
        assert.strictEqual(list.size, 0, '已回覆者應移出')
        assert.strictEqual(await expectReject(req.reqServiceFunc('cwt-svc6', 'f', {}, { timeout: 0 }), 10000, '逾時'), 'procFun timeout')
        assert.strictEqual(list.size, 0, '逾時者應移出')
    })

    it('T-PWAIT-07: 使用端覆寫回傳物件之emit(不回傳值)時, 有監聽器者不得被當成沒有監聽器而回錯', async function() {
        let { c: svc } = await startComu('cwt-svc7', ['f'], {}, ({ pm }) => {
            setImmediate(() => pm.resolve('ok-7'))
        })
        let names = []
        let emit = svc.emit
        svc.emit = function(...args) {
            names.push(args[0])
            emit.apply(this, args)
        }
        let { c: req } = await startReq()
        assert.strictEqual(await guardPm(req.reqServiceFunc('cwt-svc7', 'f', {}, { timeout: 0 }), 10000, '覆寫emit'), 'ok-7')
        assert.ok(names.includes('procFun'), '前置: 確經覆寫之emit派發')
    })

    it('T-PWAIT-05: 兩個固定訊息不經憑證遮罩(本端token恰為訊息之一部分時亦原樣)', async function() {
        let port2 = await getFreePort()
        let srv2 = await startServer({ port: port2, host: '127.0.0.1', storage: `${dir}/db2`, tokens: ['procFun'] })
        let make = async(name, funcs, opt) => {
            let clientId = `cwt-m-${++nId}`
            let c = new WPubsubClientComu(name, funcs, { url, port: port2, token: 'procFun', clientId, timeReconnect: 300, ...opt })
            await waitEvent(c, 'connect')
            for (let f of funcs) {
                await waitServerSubscribed(srv2, clientId, `${name}:${f}`)
            }
            return c
        }
        let svc = await make('cwt-svc5', ['f'], { timeout: 100 })
        let req = await make('cwt-req5', [], {})
        try {
            assert.strictEqual(await expectReject(req.reqServiceFunc('cwt-svc5', 'f', {}), 10000, '沒有監聽器'), 'no procFun listener')
            svc.on('procFun', () => {})
            assert.strictEqual(await expectReject(req.reqServiceFunc('cwt-svc5', 'f', {}), 10000, '逾時'), 'procFun timeout')
        }
        finally {
            await req.clear()
            await svc.clear()
            await srv2.wps.clear()
        }
    })

})
