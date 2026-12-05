import assert from 'assert'
import net from 'net'
import util from 'util'
import vm from 'vm'
import mqtt from 'mqtt'
import { mock } from 'node:test'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    getTmpDir,
    cleanDir,
    waitEvent,
    waitServerSubscribed,
    startServer,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): WPubsubClientComu之服務調用之值傳輸(Error轉一般物件、遮罩)、
//不可序列化之固定訊息、請求逾時與清理、參數檢測、未知回應、訂閱失敗; 以及WPubsubClient.publish之topic檢測
//對應規則帳本R-COMU-03~07、R-CLIENT-03
//
//以事件同步(server之subscribe/publish事件、onTrace、服務端收到請求), 固定等待只作防懸置之守門;
//預設300000ms之案以假時鐘(node:test之mock.timers)驗, 不實等
describe('api-comu-rpc', function() {

    this.timeout(120000)

    let port = 8774 //各測試檔須使用不同port
    let dir = getTmpDir('api-comu-rpc')
    let token = 'token-for-comu-rpc'
    let url = 'mqtt://127.0.0.1'

    let srv = null
    let nId = 0
    let nextId = (p) => `${p}-${++nId}`

    //真實計時器(假時鐘啟用時仍可用於防懸置)
    let realSetTimeout = globalThis.setTimeout
    let realClearTimeout = globalThis.clearTimeout

    //unhandled, 未處理之拒絕(06e等斷言)
    let unhandled = []
    let onUnhandled = (reason) => {
        unhandled.push(reason)
    }

    //forceLocalListen, 令本檔建立之net.Server只綁127.0.0.1(測試不連外); 只影響本檔(平行執行時各檔獨立行程)
    let forceLocalListen = () => {
        let orig = net.Server.prototype.listen
        net.Server.prototype.listen = function(p, ...args) {
            if (typeof p === 'number' && !args.some((a) => typeof a === 'string')) {
                let cb = args.find((a) => typeof a === 'function')
                return orig.call(this, p, '127.0.0.1', ...(cb ? [cb] : []))
            }
            return orig.call(this, p, ...args)
        }
        return () => {
            net.Server.prototype.listen = orig
        }
    }
    let restoreListen = null

    //getFreePort, 取得一個無人監聽之port(先監聽取得再關閉)
    let getFreePort = () => {
        return new Promise((resolve, reject) => {
            let s = net.createServer()
            s.once('error', reject)
            s.listen(0, '127.0.0.1', () => {
                let p = s.address().port
                s.close(() => resolve(p))
            })
        })
    }

    //guard, 防懸置上限(僅防測試懸置, 不表達規格)
    let guard = (pm, ms, desc) => {
        let timer = null
        let g = new Promise((resolve, reject) => {
            timer = realSetTimeout(() => {
                reject(new Error(`GUARD(${desc}; ${ms}ms內未完成)`))
            }, ms)
        })
        return Promise.race([pm, g]).finally(() => {
            realClearTimeout(timer)
        })
    }

    //expectReject, 等待reject並回傳其值; 防懸置上限到期時拋出(不誤認為被測之reject)
    let expectReject = async(pm, ms, desc) => {
        try {
            await guard(pm, ms, desc)
        }
        catch (err) {
            if (err instanceof Error && err.message.startsWith('GUARD(')) {
                throw err
            }
            return err
        }
        throw new Error(`GUARD(${desc}; 應reject卻resolve)`)
    }

    //pending, 記錄呼叫是否已完成(供假時鐘推進時斷言尚未/已了結)
    let pending = (pm) => {
        let o = { settled: null }
        o.done = pm.then((res) => {
            o.settled = { ok: true, res }
        }, (err) => {
            o.settled = { ok: false, err }
        })
        return o
    }

    //flush, 讓微任務與setImmediate回調先執行(setImmediate不被假時鐘凍結)
    let flush = () => new Promise((resolve) => setImmediate(resolve))

    //clearQuiet, 清除client(防懸置; 修前懸置案不使清理卡住)
    let clearQuiet = async(c) => {
        if (!c) {
            return
        }
        try {
            await guard(c.clear(), 8000, 'clear')
        }
        catch (err) {
            //修前部分案之clear永不返回; 交由--exit結束
        }
    }

    //spyMethod, 暫時包覆obj[name]: 每次呼叫先記錄(fnRecord)再照常執行, 回傳{ calls, restore }
    let spyMethod = (obj, name, fnRecord) => {
        let calls = []
        let had = Object.prototype.hasOwnProperty.call(obj, name)
        let orig = obj[name]
        obj[name] = function(...args) {
            calls.push(fnRecord ? fnRecord(this, args) : args)
            return orig.apply(this, args)
        }
        return {
            calls,
            restore: () => {
                if (had) {
                    obj[name] = orig
                }
                else {
                    delete obj[name]
                }
            }
        }
    }

    //captureLog, 暫時攔截console之輸出並記錄; waitText等到出現指定子字串
    let captureLog = () => {
        let texts = []
        let waiters = []
        let names = ['log', 'warn', 'error', 'info', 'debug']
        let origs = names.map((n) => console[n])
        let record = (...args) => {
            let s = args.map((a) => typeof a === 'string' ? a : util.inspect(a, { depth: 10, showHidden: true })).join(' ')
            texts.push(s)
            for (let w of waiters.slice()) {
                if (s.includes(w.sub)) {
                    waiters.splice(waiters.indexOf(w), 1)
                    realClearTimeout(w.timer)
                    w.resolve()
                }
            }
        }
        for (let n of names) {
            console[n] = record
        }
        let waitText = (sub, ms = 10000) => {
            if (texts.some((s) => s.includes(sub))) {
                return Promise.resolve()
            }
            return new Promise((resolve, reject) => {
                let w = { sub, resolve, timer: null }
                w.timer = realSetTimeout(() => reject(new Error(`console未出現「${sub}」`)), ms)
                waiters.push(w)
            })
        }
        return {
            texts,
            waitText,
            restore: () => {
                names.forEach((n, i) => {
                    console[n] = origs[i]
                })
            }
        }
    }

    //startService, 建立服務端(等connect與各func之server訂閱確認)
    let startService = async(serviceName, funcs, onProc, opt = {}) => {
        let clientId = nextId('svc')
        let svc = new WPubsubClientComu(serviceName, funcs, { url, port, token, clientId, timeReconnect: 300, ...opt })
        if (onProc) {
            svc.on('procFun', onProc)
        }
        await waitEvent(svc, 'connect')
        for (let f of funcs) {
            await waitServerSubscribed(srv, clientId, `${serviceName}:${f}`)
        }
        return svc
    }

    //startReq, 建立調用端(等connect; funcs預設空)
    let startReq = async(funcs = [], opt = {}) => {
        let clientId = nextId('req')
        let req = new WPubsubClientComu(nextId('svc-req'), funcs, { url, port, token, clientId, timeReconnect: 300, ...opt })
        await waitEvent(req, 'connect')
        return req
    }

    before(async function() {
        cleanDir(dir)
        process.on('unhandledRejection', onUnhandled)
        restoreListen = forceLocalListen()
        srv = await startServer({ port, storage: `${dir}/db`, tokens: [token] })
    })

    after(async function() {
        if (restoreListen) {
            restoreListen()
            restoreListen = null
        }
        process.off('unhandledRejection', onUnhandled)
        if (srv) {
            await srv.wps.clear()
        }
        cleanDir(dir)
    })

    afterEach(function() {
        mock.timers.reset()
    })

    //---- R-COMU-04: 傳輸值之編碼與遮罩 ----

    it('R-COMU-04a: 服務端reject Error時, 調用端收到含name與message之一般物件', async function() {
        let svc = await startService('svc-04a', ['f'], ({ pm }) => pm.reject(new Error('boom')))
        let req = await startReq()
        try {
            let r = await expectReject(req.reqServiceFunc('svc-04a', 'f', {}), 8000, '04a')
            assert.strict.deepStrictEqual(r, { name: 'Error', message: 'boom' })
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-04b: 服務端reject TypeError帶code時, name、message、code皆保留', async function() {
        let svc = await startService('svc-04b', ['f'], ({ pm }) => {
            let e = new TypeError('bad-type')
            e.code = 'E1'
            pm.reject(e)
        })
        let req = await startReq()
        try {
            let r = await expectReject(req.reqServiceFunc('svc-04b', 'f', {}), 8000, '04b')
            assert.strict.deepStrictEqual(r, { name: 'TypeError', message: 'bad-type', code: 'E1' })
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-04c: 服務端reject AggregateError時, errors與cause皆為含message之物件', async function() {
        let svc = await startService('svc-04c', ['f'], ({ pm }) => {
            let inner = new Error('inner')
            let agg = new AggregateError([new Error('e1'), new TypeError('e2')], 'agg', { cause: inner })
            pm.reject(agg)
        })
        let req = await startReq()
        try {
            let r = await expectReject(req.reqServiceFunc('svc-04c', 'f', {}), 8000, '04c')
            assert.strict.deepStrictEqual(r.name, 'AggregateError')
            assert.strict.deepStrictEqual(r.message, 'agg')
            assert.ok(Array.isArray(r.errors), 'errors須為陣列')
            assert.strict.deepStrictEqual(r.errors.map((e) => e.message), ['e1', 'e2'])
            assert.strict.deepStrictEqual(r.cause, { name: 'Error', message: 'inner' })
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-04d: 服務端resolve值內之Error(任意深度)亦轉為含message之物件', async function() {
        let svc = await startService('svc-04d', ['f'], ({ pm }) => pm.resolve({ list: [new Error('x')] }))
        let req = await startReq()
        try {
            let r = await guard(req.reqServiceFunc('svc-04d', 'f', {}), 8000, '04d')
            assert.strict.deepStrictEqual(r, { list: [{ name: 'Error', message: 'x' }] })
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-04e: input內之Error(任意深度)到服務端為含message之物件', async function() {
        let got = null
        let svc = await startService('svc-04e', ['f'], ({ input, pm }) => {
            got = input
            pm.resolve('ok')
        })
        let req = await startReq()
        try {
            let r = await guard(req.reqServiceFunc('svc-04e', 'f', { e: new Error('in-err'), k: 1 }), 8000, '04e')
            assert.strict.deepStrictEqual(r, 'ok')
            assert.strict.deepStrictEqual(got, { e: { name: 'Error', message: 'in-err' }, k: 1 })
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-04f: procFun監聽器同步拋Error時, 調用端收到該Error之message', async function() {
        let svc = await startService('svc-04f', ['f'], () => {
            throw new Error('sync-boom')
        })
        let req = await startReq()
        try {
            let r = await expectReject(req.reqServiceFunc('svc-04f', 'f', {}), 8000, '04f')
            assert.strict.deepStrictEqual(r, { name: 'Error', message: 'sync-boom' })
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-04g: reject值之網址帳密與broker token經遮罩, message保留', async function() {
        let svc = await startService('svc-04g', ['errurl', 'errstr', 'errobj', 'erragg'], ({ func, pm }) => {
            if (func === 'erragg') {
                let a = new AggregateError([new Error('mongodb://u:pw123456@h/db')], `agg ${token}`)
                a.code = 'E9'
                pm.reject(a)
            }
            else if (func === 'errurl') {
                let e = new Error(`connect mongodb://u:pw123456@h/db with ${token}`)
                e.cause = new Error('mongodb://u:pw123456@h/db')
                pm.reject(e)
            }
            else if (func === 'errstr') {
                pm.reject(`bad token ${token}`)
            }
            else {
                pm.reject({ password: 'secret-pw-123', note: `token ${token}`, n: 1 })
            }
        })
        let req = await startReq()
        try {
            //訊息其餘部分保留, 只有密碼與token遮成***
            let r1 = await expectReject(req.reqServiceFunc('svc-04g', 'errurl', {}), 8000, '04g-url')
            assert.strict.deepStrictEqual(r1, {
                name: 'Error',
                message: 'connect mongodb://***@h/db with ***',
                cause: { name: 'Error', message: 'mongodb://***@h/db' },
            })

            let r2 = await expectReject(req.reqServiceFunc('svc-04g', 'errstr', {}), 8000, '04g-str')
            assert.strict.deepStrictEqual(r2, 'bad token ***')

            //非Error物件之拒絕值整份遮罩
            let r3 = await expectReject(req.reqServiceFunc('svc-04g', 'errobj', {}), 8000, '04g-obj')
            assert.strict.deepStrictEqual(r3, { password: '***', note: 'token ***', n: 1 })

            //遮罩副本須保留code與errors
            let r4 = await expectReject(req.reqServiceFunc('svc-04g', 'erragg', {}), 8000, '04g-agg')
            assert.strict.deepStrictEqual(r4, {
                name: 'AggregateError',
                message: 'agg ***',
                code: 'E9',
                errors: [{ name: 'Error', message: 'mongodb://***@h/db' }],
            })
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-04h: reject Error之結果不含stack鍵(行為保持)', async function() {
        let svc = await startService('svc-04h', ['f'], ({ pm }) => pm.reject(new Error('nostack')))
        let req = await startReq()
        try {
            let r = await expectReject(req.reqServiceFunc('svc-04h', 'f', {}), 8000, '04h')
            assert.ok(r && typeof r === 'object', '須為物件')
            assert.ok(!Object.prototype.hasOwnProperty.call(r, 'stack'), '不得有stack')
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-04i: 其餘值依JSON語意(Date→ISO、Map→{}、undefined/NaN→null)(行為保持)', async function() {
        let svc = await startService('svc-04i', ['f'], ({ input, pm }) => {
            let k = input.k
            if (k === 'date') {
                pm.resolve(new Date('2020-01-02T03:04:05.000Z'))
            }
            else if (k === 'map') {
                pm.resolve(new Map([['a', 1]]))
            }
            else if (k === 'undefined') {
                pm.resolve(undefined)
            }
            else {
                pm.resolve(NaN)
            }
        })
        let req = await startReq()
        try {
            let rDate = await guard(req.reqServiceFunc('svc-04i', 'f', { k: 'date' }), 8000, '04i-date')
            assert.strict.deepStrictEqual(rDate, '2020-01-02T03:04:05.000Z')
            let rMap = await guard(req.reqServiceFunc('svc-04i', 'f', { k: 'map' }), 8000, '04i-map')
            assert.strict.deepStrictEqual(rMap, {})
            let rUndef = await guard(req.reqServiceFunc('svc-04i', 'f', { k: 'undefined' }), 8000, '04i-undefined')
            assert.strict.deepStrictEqual(rUndef, null)
            let rNaN = await guard(req.reqServiceFunc('svc-04i', 'f', { k: 'nan' }), 8000, '04i-nan')
            assert.strict.deepStrictEqual(rNaN, null)
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-04j: input與成功值內任意深度之Error亦遮憑證, 其餘一般資料不遮', async function() {
        let got = null
        let plain = { password: 'pw123456', url: 'mongodb://u:pw123456@h/db', note: token }
        let secretErr = () => new Error(`mongodb://u:pw123456@h/db ${token}`)
        let masked = { name: 'Error', message: 'mongodb://***@h/db ***' }
        let svc = await startService('svc-04j', ['f'], ({ input, pm }) => {
            got = input
            pm.resolve({ list: [secretErr()], plain })
        })
        let req = await startReq()
        try {
            let r = await guard(req.reqServiceFunc('svc-04j', 'f', { list: [secretErr()], plain }), 8000, '04j')
            assert.strict.deepStrictEqual(got, { list: [masked], plain })
            assert.strict.deepStrictEqual(r, { list: [masked], plain })
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-04k: Error之其他自有可列舉屬性保留(stack不傳)', async function() {
        let svc = await startService('svc-04k', ['f'], ({ pm }) => {
            let e = new Error('x')
            e.status = 404
            e.detail = { a: 1 }
            pm.reject(e)
        })
        let req = await startReq()
        try {
            let r = await expectReject(req.reqServiceFunc('svc-04k', 'f', {}), 8000, '04k')
            assert.strict.deepStrictEqual(r, { name: 'Error', message: 'x', status: 404, detail: { a: 1 } })
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-04l: Error自定義toJSON(原型或自有)時不採用: 仍不傳stack且遮憑證(input、成功值、拒絕值)', async function() {
        //如AxiosError之toJSON回傳含stack與設定之物件
        class ToJsonError extends Error {
            toJSON() {
                return { m: this.message, stack: this.stack, cfg: { password: 'pw123456' } }
            }
        }
        let url2 = 'mongodb://u:pw123456@h/db'
        let masked = { name: 'Error', message: 'mongodb://***@h/db' }
        let make = () => new ToJsonError(url2)
        let makeOwn = () => {
            let e = new Error(url2)
            e.toJSON = () => ({ stack: e.stack, m: e.message })
            return e
        }
        let got = null
        let svc = await startService('svc-04l', ['res', 'rej', 'in'], ({ func, input, pm }) => {
            if (func === 'res') {
                pm.resolve({ a: make(), b: makeOwn() })
            }
            else if (func === 'rej') {
                pm.reject(input.own ? makeOwn() : make())
            }
            else {
                got = input
                pm.resolve('ok')
            }
        })
        let req = await startReq()
        try {
            let r = await guard(req.reqServiceFunc('svc-04l', 'res', {}), 8000, '04l-res')
            assert.strict.deepStrictEqual(r, { a: masked, b: masked })
            for (let own of [false, true]) {
                let e = await expectReject(req.reqServiceFunc('svc-04l', 'rej', { own }), 8000, `04l-rej-${own}`)
                assert.strict.deepStrictEqual(e, masked, `own=${own}`)
            }
            await guard(req.reqServiceFunc('svc-04l', 'in', { a: make(), b: makeOwn() }), 8000, '04l-in')
            assert.strict.deepStrictEqual(got, { a: masked, b: masked })
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-04m: 只具字串name、message之類別實例與一般物件不算Error: input與成功值逐字為原值(password不遮), 拒絕值仍整份遮罩, 不可序列化者回invalid reason', async function() {
        class Account {
            constructor() {
                this.name = 'amy'
                this.message = 'hello'
                this.password = 'pw123456'
            }
        }
        let plain = { name: 'amy', message: 'hello', password: 'pw123456' }
        let masked = { name: 'amy', message: 'hello', password: '***' }
        let got = null
        let svc = await startService('svc-04m', ['res', 'rej', 'rejone', 'rejbig'], ({ func, input, pm }) => {
            if (func === 'res') {
                got = input
                pm.resolve({ a: new Account(), b: { ...plain }, list: [new Account()] })
            }
            else if (func === 'rej') {
                pm.reject({ a: new Account(), b: { ...plain } })
            }
            else if (func === 'rejone') {
                pm.reject(new Account())
            }
            else {
                let a = new Account()
                a.big = 1n
                pm.reject(a)
            }
        })
        let req = await startReq()
        try {
            let r = await guard(req.reqServiceFunc('svc-04m', 'res', { a: new Account(), b: { ...plain } }), 8000, '04m-res')
            assert.strict.deepStrictEqual(got, { a: plain, b: plain })
            assert.strict.deepStrictEqual(r, { a: plain, b: plain, list: [plain] })

            let e1 = await expectReject(req.reqServiceFunc('svc-04m', 'rej', {}), 8000, '04m-rej')
            assert.strict.deepStrictEqual(e1, { a: masked, b: masked })
            let e2 = await expectReject(req.reqServiceFunc('svc-04m', 'rejone', {}), 8000, '04m-rejone')
            assert.strict.deepStrictEqual(e2, masked)

            //非Error者無「退回name與message」之退路
            let e3 = await expectReject(req.reqServiceFunc('svc-04m', 'rejbig', {}), 8000, '04m-rejbig')
            assert.strict.deepStrictEqual(e3, 'invalid reason: must be serializable to JSON')
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-04n: 跨realm之Error與DOMException視為Error: 轉一般物件並遮憑證, 不可序列化屬性者退回name與message', async function() {
        let svc = await startService('svc-04n', ['res', 'rejbig'], ({ func, pm }) => {
            if (func === 'res') {
                pm.resolve({
                    x: vm.runInNewContext('new Error(\'mongodb://u:pw123456@h/db\')'),
                    d: new DOMException('aborted', 'AbortError'),
                })
            }
            else {
                pm.reject(vm.runInNewContext('let e = new Error(\'xr-big\'); e.big = 1n; e'))
            }
        })
        let req = await startReq()
        try {
            let r = await guard(req.reqServiceFunc('svc-04n', 'res', {}), 8000, '04n-res')
            assert.strict.deepStrictEqual(r, {
                x: { name: 'Error', message: 'mongodb://***@h/db' },
                d: { name: 'AbortError', message: 'aborted', code: 20 },
            })
            let e = await expectReject(req.reqServiceFunc('svc-04n', 'rejbig', {}), 8000, '04n-rejbig')
            assert.strict.deepStrictEqual(e, { name: 'Error', message: 'xr-big' })
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    //---- R-COMU-05: 不可序列化者之處置 ----

    it('R-COMU-05a: resolve值為BigInt時reject固定訊息(invalid result)', async function() {
        let svc = await startService('svc-05a', ['f'], ({ pm }) => pm.resolve(1n))
        let req = await startReq()
        try {
            let r = await expectReject(req.reqServiceFunc('svc-05a', 'f', {}), 8000, '05a')
            assert.strict.deepStrictEqual(r, 'invalid result: must be serializable to JSON')
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-05b: resolve值為循環物件時reject固定訊息(invalid result)', async function() {
        let svc = await startService('svc-05b', ['f'], ({ pm }) => {
            let a = {}
            a.self = a
            pm.resolve(a)
        })
        let req = await startReq()
        try {
            let r = await expectReject(req.reqServiceFunc('svc-05b', 'f', {}), 8000, '05b')
            assert.strict.deepStrictEqual(r, 'invalid result: must be serializable to JSON')
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-05c: resolve值之toJSON拋錯時reject固定訊息(invalid result)', async function() {
        let svc = await startService('svc-05c', ['f'], ({ pm }) => {
            pm.resolve({
                toJSON: () => {
                    throw new Error('tojson')
                },
            })
        })
        let req = await startReq()
        try {
            let r = await expectReject(req.reqServiceFunc('svc-05c', 'f', {}), 8000, '05c')
            assert.strict.deepStrictEqual(r, 'invalid result: must be serializable to JSON')
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-05d: reject值為BigInt時reject固定訊息(invalid reason)', async function() {
        let svc = await startService('svc-05d', ['f'], ({ pm }) => pm.reject(1n))
        let req = await startReq()
        try {
            let r = await expectReject(req.reqServiceFunc('svc-05d', 'f', {}), 8000, '05d')
            assert.strict.deepStrictEqual(r, 'invalid reason: must be serializable to JSON')
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-05e: reject值為循環物件時reject固定訊息(invalid reason)', async function() {
        let svc = await startService('svc-05e', ['f'], ({ pm }) => {
            let a = {}
            a.self = a
            pm.reject(a)
        })
        let req = await startReq()
        try {
            let r = await expectReject(req.reqServiceFunc('svc-05e', 'f', {}), 8000, '05e')
            assert.strict.deepStrictEqual(r, 'invalid reason: must be serializable to JSON')
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-05f: reject之Error帶不可序列化屬性時退回name與message', async function() {
        let svc = await startService('svc-05f', ['f'], ({ pm }) => {
            let e = new Error('big-prop')
            e.big = 1n
            pm.reject(e)
        })
        let req = await startReq()
        try {
            let r = await expectReject(req.reqServiceFunc('svc-05f', 'f', {}), 8000, '05f')
            assert.strict.deepStrictEqual(r, { name: 'Error', message: 'big-prop' })
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-05g: reject之Error有循環(cause指向自己、互指、經一般物件指回)時退回name與message; 同一Error出現多次而非循環者照常', async function() {
        let svc = await startService('svc-05g', ['self', 'pair', 'owner', 'shared'], ({ func, pm }) => {
            if (func === 'self') {
                let e = new Error('self-cause')
                e.cause = e
                pm.reject(e)
            }
            else if (func === 'pair') {
                let a = new Error('mongodb://u:pw123456@h/db')
                let b = new Error('b')
                a.cause = b
                b.cause = a
                pm.reject(a)
            }
            else if (func === 'owner') {
                let e = new Error('owner')
                e.details = { owner: e }
                pm.reject(e)
            }
            else {
                let e = new Error('shared')
                pm.resolve({ a: e, b: [e] })
            }
        })
        let req = await startReq()
        try {
            let cases = [
                ['self', 'self-cause'],
                ['pair', 'mongodb://***@h/db'],
                ['owner', 'owner'],
            ]
            for (let [f, message] of cases) {
                let r = await expectReject(req.reqServiceFunc('svc-05g', f, {}), 8000, `05g-${f}`)
                assert.strict.deepStrictEqual(r, { name: 'Error', message }, f)
            }
            let r = await guard(req.reqServiceFunc('svc-05g', 'shared', {}), 8000, '05g-shared')
            let shared = { name: 'Error', message: 'shared' }
            assert.strict.deepStrictEqual(r, { a: shared, b: [shared] })
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-05h: input不可序列化時於訂閱與發布前reject固定訊息(invalid input), 且無subscribe與publish', async function() {
        let req = await startReq()
        let spyPub = spyMethod(mqtt.MqttClient.prototype, 'publish')
        let spySub = spyMethod(mqtt.MqttClient.prototype, 'subscribe')
        try {
            let r1 = await expectReject(req.reqServiceFunc('svc-05h', 'f', { a: 1n }), 8000, '05h-big')
            assert.strict.deepStrictEqual(r1, 'invalid input: must be serializable to JSON')
            let c = {}
            c.self = c
            let r2 = await expectReject(req.reqServiceFunc('svc-05h', 'f', c), 8000, '05h-circ')
            assert.strict.deepStrictEqual(r2, 'invalid input: must be serializable to JSON')
            assert.strict.deepStrictEqual(spySub.calls.length, 0, '不得subscribe')
            assert.strict.deepStrictEqual(spyPub.calls.length, 0, '不得publish')
        }
        finally {
            spySub.restore()
            spyPub.restore()
            await clearQuiet(req)
        }
    })

    it('R-COMU-05i: 上述不可序列化之案之後, 正常呼叫照常成功', async function() {
        let svc = await startService('svc-05i', ['f'], ({ pm }) => pm.resolve('ok-05i'))
        let req = await startReq()
        try {
            let r = await guard(req.reqServiceFunc('svc-05i', 'f', { a: 1 }), 8000, '05i')
            assert.strict.deepStrictEqual(r, 'ok-05i')
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-05j: 回應不可序列化之記錄只含本地func名, 不含線上傳入之func', async function() {
        let svc = await startService('svc-05j', ['localf'], ({ pm }) => pm.resolve(1n))
        let raw = await startClientConnected({ url, port, token, clientId: nextId('raw'), timeReconnect: 300 })
        let log = captureLog()
        try {
            await raw.wpc.publish('svc-05j:localf', { func: 'WIRE-FUNC-SENTINEL', id: 'w1', mode: 'input', input: {} }, 1)
            await log.waitText('not serializable to JSON')
            assert.ok(log.texts.includes('procInput output of func[localf] is not serializable to JSON'), `記錄須含本地func名: ${log.texts.join(' | ')}`)
            assert.ok(!log.texts.some((s) => s.includes('WIRE-FUNC-SENTINEL')), 'console不得含線上傳入之func')
        }
        finally {
            log.restore()
            await clearQuiet(raw.wpc)
            await clearQuiet(svc)
        }
    })

    //---- R-COMU-06: 逾時與清理 ----

    it('R-COMU-06a: 無人服務之topic於timeout:200時reject固定字串, 事件序為start→timeout→settle', async function() {
        let req = await startReq()
        let events = []
        try {
            let r = await expectReject(req.reqServiceFunc('svc-06a', 'none', {}, {
                timeout: 200,
                onTrace: (e) => events.push(e),
            }), 8000, '06a')
            assert.strict.deepStrictEqual(r, 'request timeout')
            assert.strict.deepStrictEqual(events.map((e) => e.type), ['start', 'timeout', 'settle'])
            assert.strict.deepStrictEqual(events[0].ms, 200)
        }
        finally {
            await clearQuiet(req)
        }
    })

    it('R-COMU-06b: 每次呼叫之timeout覆蓋建構值(0不逾時; 建構預設時可被200覆蓋)', async function() {
        let svc = await startService('svc-06b', ['f'], ({ pm }) => pm.resolve('ok-06b'))
        let req200 = await startReq([], { timeout: 200 })
        let reqDef = await startReq()
        try {
            //建構200, 呼叫0: 不套計時器且回應照得
            let ev0 = []
            let r0 = await guard(req200.reqServiceFunc('svc-06b', 'f', {}, { timeout: 0, onTrace: (e) => ev0.push(e) }), 8000, '06b-0')
            assert.strict.deepStrictEqual(r0, 'ok-06b')
            assert.ok(!ev0.some((e) => e.type === 'start'), 'timeout:0不得啟動計時器')

            //建構預設, 呼叫200: 逾時
            let ev200 = []
            let r200 = await expectReject(reqDef.reqServiceFunc('svc-06b', 'none', {}, { timeout: 200, onTrace: (e) => ev200.push(e) }), 8000, '06b-200')
            assert.strict.deepStrictEqual(r200, 'request timeout')
            assert.ok(ev200.some((e) => e.type === 'start' && e.ms === 200), '須以200啟動計時器')
        }
        finally {
            await clearQuiet(req200)
            await clearQuiet(reqDef)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-06c: 預設逾時值為300000ms(假時鐘: 299999ms未了結, 300000ms reject)', async function() {
        let req = await startReq() //連線於凍結前建立, 其真實計時器不受影響
        try {
            mock.timers.enable({ apis: ['setTimeout'] })
            let o = pending(req.reqServiceFunc('svc-06c', 'none', {}))
            await flush()
            mock.timers.tick(299999)
            await flush()
            assert.strict.deepStrictEqual(o.settled, null, '299999ms時不應了結')
            mock.timers.tick(1)
            await flush()
            assert.strict.deepStrictEqual(o.settled, { ok: false, err: 'request timeout' })
        }
        finally {
            mock.timers.reset()
            await clearQuiet(req)
        }
    })

    it('R-COMU-06d: 無效之timeout值(-1、1.5、5s、2147483648、null)改用預設300000', async function() {
        let svc = await startService('svc-06d', ['f'], ({ pm }) => pm.resolve('ok-06d'))
        let req = await startReq()
        try {
            for (let v of [-1, 1.5, '5s', 2147483648, null]) {
                let ev = []
                let r = await guard(req.reqServiceFunc('svc-06d', 'f', {}, { timeout: v, onTrace: (e) => ev.push(e) }), 8000, `06d-${String(v)}`)
                assert.strict.deepStrictEqual(r, 'ok-06d')
                let start = ev.find((e) => e.type === 'start')
                assert.ok(start, `須有start事件(timeout=${String(v)})`)
                assert.strict.deepStrictEqual(start.ms, 300000, `timeout=${String(v)}須改用300000`)
            }
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-06e: 逾時後服務端才resolve時, 結果仍為timeout, 無未處理拒絕, 下一請求正常', async function() {
        let stored = null
        let received = null
        let pmReceived = new Promise((resolve) => {
            received = resolve
        })
        let svc = await startService('svc-06e', ['late', 'next'], ({ func, pm }) => {
            if (func === 'late') {
                stored = pm
                received()
            }
            else {
                pm.resolve('ok-next')
            }
        })
        let req = await startReq()
        try {
            let before = unhandled.length
            //逾時值須遠大於本機一次發布之往返, 使服務端確實收到請求(以收到事件為前提)
            let pmRej = expectReject(req.reqServiceFunc('svc-06e', 'late', {}, { timeout: 1500 }), 8000, '06e-timeout')
            await guard(pmReceived, 8000, '06e-server-received')
            let r = await pmRej
            assert.strict.deepStrictEqual(r, 'request timeout')

            //逾時後服務端才resolve, 遲到之回應須被忽略且不產生未處理拒絕
            await guard(new Promise((resolve) => {
                stored.resolve('late-value')
                realSetTimeout(resolve, 50)
            }), 8000, '06e-late')
            let r2 = await guard(req.reqServiceFunc('svc-06e', 'next', {}), 8000, '06e-next')
            assert.strict.deepStrictEqual(r2, 'ok-next')
            assert.strict.deepStrictEqual(unhandled.length, before, `不得有未處理之拒絕: ${unhandled.map((x) => String(x))}`)
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-06f: 無broker時呼叫(timeout:200), 逾時後才上線者不發布該請求', async function() {
        let deadPort = await getFreePort()
        let clientId = nextId('req')
        let req = new WPubsubClientComu(nextId('svc-req'), [], { url, port: deadPort, token, clientId, timeReconnect: 300 })

        //spy底層publish, 並以subscribe之callback作為「send已可繼續」之同步點
        let pubCalls = []
        let origPub = mqtt.MqttClient.prototype.publish
        mqtt.MqttClient.prototype.publish = function(topic, ...rest) {
            pubCalls.push(topic)
            return origPub.call(this, topic, ...rest)
        }
        let subCb = null
        let subDone = new Promise((resolve) => {
            subCb = resolve
        })
        let origSub = mqtt.MqttClient.prototype.subscribe
        mqtt.MqttClient.prototype.subscribe = function(topic, opts, cb) {
            let wrapped = (err, granted) => {
                try {
                    cb(err, granted)
                }
                finally {
                    subCb()
                }
            }
            return origSub.call(this, topic, opts, wrapped)
        }

        let local = null
        try {
            let r = await expectReject(req.reqServiceFunc('svc-06f', 'f', {}, { timeout: 200 }), 8000, '06f')
            assert.strict.deepStrictEqual(r, 'request timeout')

            local = await startServer({ port: deadPort, storage: `${dir}/db-06f`, tokens: [token] })

            //等到請求之subscribe完成(SUBACK), 再讓send之後續微任務執行
            await guard(subDone, 8000, '06f-suback')
            await flush()
            await flush()

            assert.ok(!pubCalls.includes('svc-06f:f'), `逾時後不得發布該請求, 實得: ${JSON.stringify(pubCalls)}`)
        }
        finally {
            mqtt.MqttClient.prototype.publish = origPub
            mqtt.MqttClient.prototype.subscribe = origSub
            await clearQuiet(req)
            if (local) {
                await local.wps.clear()
            }
        }
    })

    it('R-COMU-06g: 成功、失敗、逾時各一次後, 以300000建立之計時器全部已clearTimeout', async function() {
        let svc = await startService('svc-06g', ['ok', 'bad'], ({ func, pm }) => {
            if (func === 'ok') {
                pm.resolve('ok-06g')
            }
            else {
                pm.reject(new Error('bad-06g'))
            }
        })
        let req = await startReq() //連線於凍結前建立
        try {
            //Phase A(真實時鐘): 成功與失敗各一次, 記錄並確認300000之計時器皆被清除
            let caps = []
            let cleared = new Set()
            let origSet = globalThis.setTimeout
            let origClear = globalThis.clearTimeout
            globalThis.setTimeout = (fn, ms, ...a) => {
                let h = origSet(fn, ms, ...a)
                if (ms === 300000) {
                    caps.push(h)
                }
                return h
            }
            globalThis.clearTimeout = (h) => {
                if (caps.includes(h)) {
                    cleared.add(h)
                }
                return origClear(h)
            }
            try {
                let r1 = await guard(req.reqServiceFunc('svc-06g', 'ok', {}), 8000, '06g-success')
                assert.strict.deepStrictEqual(r1, 'ok-06g')
                let r2 = await expectReject(req.reqServiceFunc('svc-06g', 'bad', {}), 8000, '06g-fail')
                assert.strict.deepStrictEqual(r2, { name: 'Error', message: 'bad-06g' })
            }
            finally {
                globalThis.setTimeout = origSet
                globalThis.clearTimeout = origClear
            }
            assert.strict.deepStrictEqual(caps.length, 2, `成功與失敗各一個300000之計時器, 實得${caps.length}`)
            assert.ok(caps.every((h) => cleared.has(h)), '成功與失敗之300000計時器須皆清除')

            //Phase B(假時鐘): 無人服務之topic逾時, 觸發後計時器亦須清除(不實等)
            mock.timers.enable({ apis: ['setTimeout'] })
            let fakeSet = globalThis.setTimeout
            let fakeClear = globalThis.clearTimeout
            let caps2 = []
            let cleared2 = new Set()
            globalThis.setTimeout = (fn, ms, ...a) => {
                let h = fakeSet(fn, ms, ...a)
                if (ms === 300000) {
                    caps2.push(h)
                }
                return h
            }
            globalThis.clearTimeout = (h) => {
                if (caps2.includes(h)) {
                    cleared2.add(h)
                }
                return fakeClear(h)
            }
            try {
                let o = pending(req.reqServiceFunc('svc-06g', 'none', {}))
                await flush()
                mock.timers.tick(300000)
                await flush()
                assert.strict.deepStrictEqual(o.settled, { ok: false, err: 'request timeout' })
            }
            finally {
                globalThis.setTimeout = origSet
                globalThis.clearTimeout = origClear
                mock.timers.reset()
            }
            assert.strict.deepStrictEqual(caps2.length, 1, `逾時一個300000之計時器, 實得${caps2.length}`)
            assert.ok(caps2.every((h) => cleared2.has(h)), '逾時之300000計時器須清除')
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-06h: 服務端已收到而等回應中呼叫clear()時, 請求reject client cleared且clear完成', async function() {
        let received = null
        let pmReceived = new Promise((resolve) => {
            received = resolve
        })
        let svc = await startService('svc-06h', ['f'], () => {
            received() //不resolve服務端之pm, 讓調用端等待
        })
        let req = await startReq()
        try {
            let pmCall = req.reqServiceFunc('svc-06h', 'f', {})
            let pmRej = expectReject(pmCall, 8000, '06h')
            await guard(pmReceived, 8000, '06h-server-received')
            await guard(req.clear(), 8000, '06h-clear')
            let r = await pmRej
            assert.strict.deepStrictEqual(r, 'client cleared')
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-06i: clear()之後呼叫立即reject client cleared', async function() {
        let req = await startReq()
        try {
            await guard(req.clear(), 8000, '06i-clear')
            let r1 = await expectReject(req.reqServiceFunc('svc-06i', 'f', {}), 8000, '06i-after')
            assert.strict.deepStrictEqual(r1, 'client cleared')
            let r2 = await expectReject(req.reqServiceFunc('svc-06i', 'f', {}), 8000, '06i-after2')
            assert.strict.deepStrictEqual(r2, 'client cleared')
        }
        finally {
            await clearQuiet(req)
        }
    })

    it('R-COMU-06j: 成功、失敗、逾時了結後不留等待者(同id之後到回應走無等待者處理)', async function() {
        let topic = 'svc-06j:f'
        let rawId = nextId('raw')
        let raw = await startClientConnected({ url, port, token, clientId: rawId, timeReconnect: 300 })
        await raw.wpc.subscribe(topic, 1)
        await waitServerSubscribed(srv, rawId, topic)
        let req = await startReq()
        try {
            let seen = new Set()
            let isNewInput = (m) => m.topic === topic && m.message && m.message.mode === 'input' && !seen.has(m.message.id)
            let cases = [
                { desc: 'success', timeout: 8000, state: 'success', expect: { ok: true, res: 'v' } },
                { desc: 'error', timeout: 8000, state: 'error', expect: { ok: false, err: 'v' } },
                { desc: 'timeout', timeout: 1500, state: null, expect: { ok: false, err: 'request timeout' } },
            ]
            for (let c of cases) {
                let o = pending(req.reqServiceFunc('svc-06j', 'f', {}, { timeout: c.timeout }))
                let got = await guard(raw.inbox.waitMatch(isNewInput), 8000, `06j-${c.desc}-input`)
                let id = got.find(isNewInput).message.id
                seen.add(id)
                if (c.state) {
                    await raw.wpc.publish(topic, { func: 'f', id, mode: 'output', output: { state: c.state, msg: 'v' } }, 1)
                }
                await guard(o.done, 8000, `06j-${c.desc}-settle`)
                assert.strict.deepStrictEqual(o.settled, c.expect, c.desc)

                //了結後等待者已清除: 同id之後到回應走無等待者路徑(mode無效者記錄invalid mode); 若仍留等待者則靜默reject而無記錄
                let log = captureLog()
                try {
                    await raw.wpc.publish(topic, { func: 'f', id, mode: 'bogus' }, 1)
                    await log.waitText('invalid mode', 3000)
                }
                finally {
                    log.restore()
                }
            }
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(raw.wpc)
        }
    })

    it('R-COMU-06k: 多筆等待中呼叫clear()時全部reject client cleared, 且其逾時計時器皆清除', async function() {
        let n = 0
        let gotAll = null
        let pmAll = new Promise((resolve) => {
            gotAll = resolve
        })
        let svc = await startService('svc-06k', ['f'], () => {
            n++
            if (n === 3) {
                gotAll()
            }
        })
        let req = await startReq()
        let caps = []
        let cleared = new Set()
        let origSet = globalThis.setTimeout
        let origClear = globalThis.clearTimeout
        globalThis.setTimeout = (fn, ms, ...a) => {
            let h = origSet(fn, ms, ...a)
            if (ms === 300000) {
                caps.push(h)
            }
            return h
        }
        globalThis.clearTimeout = (h) => {
            if (caps.includes(h)) {
                cleared.add(h)
            }
            return origClear(h)
        }
        try {
            let os = [1, 2, 3].map((i) => pending(req.reqServiceFunc('svc-06k', 'f', { i })))
            await guard(pmAll, 8000, '06k-received')
            await guard(req.clear(), 8000, '06k-clear')
            await guard(Promise.all(os.map((o) => o.done)), 8000, '06k-settle')
            for (let o of os) {
                assert.strict.deepStrictEqual(o.settled, { ok: false, err: 'client cleared' })
            }
            assert.strict.deepStrictEqual(caps.length, 3, `三筆各一個300000之計時器, 實得${caps.length}`)
            assert.ok(caps.every((h) => cleared.has(h)), 'clear()後逾時計時器須皆清除')
        }
        finally {
            globalThis.setTimeout = origSet
            globalThis.clearTimeout = origClear
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-06l: 建構之opt.timeout無效改用300000、0不逾時、數字字串採用; debug時警告為固定詞彙且不帶值', async function() {
        let svc = await startService('svc-06l', ['f'], ({ pm }) => pm.resolve('ok-06l'))
        let warns = []
        let funLog = (msg) => warns.push(msg)
        let reqBad = await startReq([], { timeout: 'BAD-VALUE', debug: true, funLog })
        let reqZero = await startReq([], { timeout: 0 })
        let reqStr = await startReq([], { timeout: '60000' })
        let startsOf = async(req, optReq = {}) => {
            let ev = []
            let r = await guard(req.reqServiceFunc('svc-06l', 'f', {}, { ...optReq, onTrace: (e) => ev.push(e) }), 8000, '06l')
            assert.strict.deepStrictEqual(r, 'ok-06l')
            return ev.filter((e) => e.type === 'start').map((e) => e.ms)
        }
        try {
            assert.strict.deepStrictEqual(await startsOf(reqBad), [300000])
            assert.strict.deepStrictEqual(await startsOf(reqZero), [], '建構timeout:0不得啟動計時器')
            assert.strict.deepStrictEqual(await startsOf(reqStr), [60000])
            assert.strict.deepStrictEqual(await startsOf(reqZero, { timeout: 'x', debug: true, funLog }), [], '本次呼叫無效值改用建構值0')
            assert.ok(warns.includes('[w-pubsub WPubsubClientComu] invalid opt.timeout: must be an integer from 0 to 2147483647, using default 300000'), `建構之警告: ${JSON.stringify(warns)}`)
            assert.ok(warns.includes('[w-pubsub WPubsubClientComu reqServiceFunc] invalid opt.timeout: must be an integer from 0 to 2147483647, using default 0'), `本次呼叫之警告: ${JSON.stringify(warns)}`)
            assert.ok(!warns.some((s) => s.includes('BAD-VALUE')), '警告不得含傳入之值')
        }
        finally {
            await clearQuiet(reqBad)
            await clearQuiet(reqZero)
            await clearQuiet(reqStr)
            await clearQuiet(svc)
        }
    })

    it('R-COMU-06m: onTrace拋錯或回傳rejection不影響結果且無未處理之拒絕; 事件物件凍結; 非函數視為未給', async function() {
        let svc = await startService('svc-06m', ['f'], ({ pm }) => pm.resolve('ok-06m'))
        let req = await startReq()
        try {
            let before = unhandled.length
            let frozen = []
            let rejecting = async(e) => {
                frozen.push(Object.isFrozen(e))
                throw new Error('trace-reject')
            }
            let r1 = await guard(req.reqServiceFunc('svc-06m', 'f', {}, { onTrace: rejecting }), 8000, '06m-reject')
            let r2 = await guard(req.reqServiceFunc('svc-06m', 'f', {}, {
                onTrace: () => {
                    throw new Error('trace-throw')
                },
            }), 8000, '06m-throw')
            let r3 = await expectReject(req.reqServiceFunc('svc-06m', 'none', {}, { timeout: 100, onTrace: rejecting }), 8000, '06m-timeout')
            let r4 = await guard(req.reqServiceFunc('svc-06m', 'f', {}, { onTrace: 'not-a-function' }), 8000, '06m-nonfun')
            await flush()
            await flush()
            assert.strict.deepStrictEqual([r1, r2, r3, r4], ['ok-06m', 'ok-06m', 'request timeout', 'ok-06m'])
            assert.ok(frozen.length >= 4 && frozen.every((b) => b), `事件物件須凍結: ${JSON.stringify(frozen)}`)
            assert.strict.deepStrictEqual(unhandled.slice(before).map((x) => String(x)), [], '不得有未處理之拒絕')
        }
        finally {
            await clearQuiet(req)
            await clearQuiet(svc)
        }
    })

    //---- R-COMU-07: 參數檢測、訂閱失敗、未知回應 ----

    it('R-COMU-07a: serviceName/func無效或topic超長時reject固定訊息, 無subscribe、publish、close, clear完成', async function() {
        let req = await startReq()
        let spyPub = spyMethod(mqtt.MqttClient.prototype, 'publish')
        let spySub = spyMethod(mqtt.MqttClient.prototype, 'subscribe')
        let closes = 0
        req.on('close', () => {
            closes++
        })
        try {
            let cases = [
                { s: undefined, f: 'f', msg: 'invalid serviceName: must be a non-empty string without + or #' },
                { s: 123, f: 'f', msg: 'invalid serviceName: must be a non-empty string without + or #' },
                { s: '', f: 'f', msg: 'invalid serviceName: must be a non-empty string without + or #' },
                { s: 'a#b', f: 'f', msg: 'invalid serviceName: must be a non-empty string without + or #' },
                { s: 'a/+', f: 'f', msg: 'invalid serviceName: must be a non-empty string without + or #' },
                { s: 'svc-07a', f: undefined, msg: 'invalid func: must be a non-empty string without + or #' },
                { s: 'svc-07a', f: 123, msg: 'invalid func: must be a non-empty string without + or #' },
                { s: 'svc-07a', f: '', msg: 'invalid func: must be a non-empty string without + or #' },
                { s: 'svc-07a', f: 'a#', msg: 'invalid func: must be a non-empty string without + or #' },
                { s: 'svc-07a', f: 'a/+', msg: 'invalid func: must be a non-empty string without + or #' },
                { s: 'a'.repeat(70000), f: 'f', msg: 'invalid topic: must be a non-empty string without + or # of at most 65535 bytes' },
                //組出之topic剛好65536位元組(65534 + ':f'), 超過上限1位元組
                { s: 'a'.repeat(65534), f: 'f', msg: 'invalid topic: must be a non-empty string without + or # of at most 65535 bytes' },
                //以UTF-8位元組計: 21845個'中'為65535位元組(字元數僅21845), 加':f'即超過
                { s: '中'.repeat(21845), f: 'f', msg: 'invalid topic: must be a non-empty string without + or # of at most 65535 bytes' },
            ]
            for (let [i, x] of cases.entries()) {
                let r = await expectReject(req.reqServiceFunc(x.s, x.f, {}), 8000, `07a-${i}`)
                assert.strict.deepStrictEqual(r, x.msg, `第${i}案`)
            }
            assert.strict.deepStrictEqual(spySub.calls.length, 0, '不得subscribe')
            assert.strict.deepStrictEqual(spyPub.calls.length, 0, '不得publish')
            assert.strict.deepStrictEqual(closes, 0, '不得斷線')
            await guard(req.clear(), 8000, '07a-clear')
        }
        finally {
            spySub.restore()
            spyPub.restore()
            await clearQuiet(req)
        }
    })

    it('R-COMU-07b: 該topic之subscribe失敗時reject該錯誤且不發布請求', async function() {
        let req = await startReq()
        let target = 'svc-07b:f'
        let pubCalls = []
        let origPub = mqtt.MqttClient.prototype.publish
        mqtt.MqttClient.prototype.publish = function(topic, ...rest) {
            pubCalls.push(topic)
            return origPub.call(this, topic, ...rest)
        }
        let origSub = mqtt.MqttClient.prototype.subscribe
        mqtt.MqttClient.prototype.subscribe = function(topic, opts, cb) {
            if (topic === target) {
                process.nextTick(() => cb(new Error('sub-fail')))
                return this
            }
            return origSub.call(this, topic, opts, cb)
        }
        try {
            let r = await expectReject(req.reqServiceFunc('svc-07b', 'f', {}), 8000, '07b')
            assert.ok(r instanceof Error && r.message === 'sub-fail', `須reject訂閱錯誤: ${r && r.message}`)
            assert.ok(!pubCalls.includes(target), `不得publish: ${JSON.stringify(pubCalls)}`)
        }
        finally {
            mqtt.MqttClient.prototype.publish = origPub
            mqtt.MqttClient.prototype.subscribe = origSub
            await clearQuiet(req)
        }
    })

    it('R-COMU-07g: 請求之發布失敗時reject該錯誤(timeout:0亦同, 不得懸置)', async function() {
        let req = await startReq()
        let target = 'svc-07g:f'
        let origPub = mqtt.MqttClient.prototype.publish
        mqtt.MqttClient.prototype.publish = function(topic, message, opts, cb) {
            if (topic === target) {
                process.nextTick(() => cb(new Error('pub-fail')))
                return this
            }
            return origPub.call(this, topic, message, opts, cb)
        }
        try {
            let r = await expectReject(req.reqServiceFunc('svc-07g', 'f', {}, { timeout: 0 }), 8000, '07g')
            assert.ok(r instanceof Error && r.message === 'pub-fail', `須reject發布錯誤: ${r && r.message}`)
        }
        finally {
            mqtt.MqttClient.prototype.publish = origPub
            await clearQuiet(req)
        }
    })

    //runBadOutput, 建立raw以取得請求之id, 再以指定output回應; 回傳{ req, raw, ... }供各案清理
    let runBadOutput = async({ serviceName, func, makeOutput, expectText }) => {
        let topic = `${serviceName}:${func}`
        let rawId = nextId('raw')
        let raw = await startClientConnected({ url, port, token, clientId: rawId, timeReconnect: 300 })
        await raw.wpc.subscribe(topic, 1)
        await waitServerSubscribed(srv, rawId, topic)

        let req = await startReq()
        let log = captureLog()
        try {
            let pmCall = req.reqServiceFunc(serviceName, func, {})
            let got = await guard(raw.inbox.waitMatch((m) => m.topic === topic && m.message && m.message.mode === 'input'), 8000, `${serviceName}-input`)
            let inputMsg = got.find((m) => m.topic === topic && m.message && m.message.mode === 'input')
            let id = inputMsg.message.id
            await raw.wpc.publish(topic, makeOutput(id), 1)
            let r = await expectReject(pmCall, 8000, `${serviceName}-reject`)
            assert.strict.deepStrictEqual(r, expectText)
            await flush()
            await flush()
            assert.ok(!log.texts.some((s) => s.includes('SENTINEL-RESP')), `console不得含回應內容: ${log.texts.join(' | ')}`)
            //有等待者時只reject, 不再throw由message處理端記錄
            assert.ok(!log.texts.some((s) => s.includes('invalid')), `有等待者時不得另記錄無效訊息: ${log.texts.join(' | ')}`)
        }
        finally {
            log.restore()
            await clearQuiet(req)
            await clearQuiet(raw.wpc)
        }
    }

    it('R-COMU-07c: 有等待者時回應state不認得即reject invalid response, 且不console回應內容', async function() {
        await runBadOutput({
            serviceName: 'svc-07c',
            func: 'f',
            makeOutput: (id) => ({ func: 'f', id, mode: 'output', output: { state: 'weird', msg: 'SENTINEL-RESP' } }),
            expectText: 'invalid response',
        })
    })

    it('R-COMU-07d: 有等待者時回應mode為bogus即reject invalid response, 且不console回應內容', async function() {
        await runBadOutput({
            serviceName: 'svc-07d',
            func: 'f',
            makeOutput: (id) => ({ func: 'f', id, mode: 'bogus', output: { state: 'success', msg: 'SENTINEL-RESP' } }),
            expectText: 'invalid response',
        })
    })

    it('R-COMU-07e: 有等待者時回應mode為output但func非字串即reject invalid response, 且不console回應內容', async function() {
        await runBadOutput({
            serviceName: 'svc-07e',
            func: 'f',
            makeOutput: (id) => ({ func: 123, id, mode: 'output', output: { state: 'success', msg: 'SENTINEL-RESP' } }),
            expectText: 'invalid response',
        })
    })

    it('R-COMU-07f: 自己提供之服務由自己調用時, 自己送出之請求回送(mode:input、同id)不被誤reject', async function() {
        let svc = await startService('svc-07f', ['f'], ({ pm }) => pm.resolve('ok-07f'))
        try {
            let r = await guard(svc.reqServiceFunc('svc-07f', 'f', {}), 8000, '07f-self')
            assert.strict.deepStrictEqual(r, 'ok-07f')
        }
        finally {
            await clearQuiet(svc)
        }
    })

    //---- R-CLIENT-03: publish之topic檢測 ----

    it('R-CLIENT-03a: publish之topic無效(含萬用字元、非字串、空字串、過長)時reject固定訊息, 不送封包, clear完成', async function() {
        let c = await startClientConnected({ url, port, token, clientId: nextId('client-03a'), timeReconnect: 300 })
        let spyPub = spyMethod(mqtt.MqttClient.prototype, 'publish')
        try {
            //末兩項: 65536位元組; 21846個'中'(65538位元組, 字元數遠小於65535)
            let bad = ['a/#', 'x+y', '', 123, ['a'], undefined, null, 'a'.repeat(70000), 'a'.repeat(65536), '中'.repeat(21846)]
            for (let [i, t] of bad.entries()) {
                let r = await expectReject(c.wpc.publish(t, 'm', 1), 8000, `03a-${i}`)
                assert.strict.deepStrictEqual(r, 'invalid topic: must be a non-empty string without + or # of at most 65535 bytes', `第${i}案`)
            }
            assert.strict.deepStrictEqual(spyPub.calls.length, 0, '不得送出封包')
            await guard(c.wpc.clear(), 8000, '03a-clear')
        }
        finally {
            spyPub.restore()
            await clearQuiet(c.wpc)
        }
    })

    it('R-CLIENT-03b: publish之topic為__proto__、含U+0000、剛好65535位元組(含多位元組字元)時成功', async function() {
        let c = await startClientConnected({ url, port, token, clientId: nextId('client-03b'), timeReconnect: 300 })
        try {
            for (let [i, t] of ['__proto__', 'a\u0000b', 'a'.repeat(65535), '中'.repeat(21845)].entries()) {
                let r = await guard(c.wpc.publish(t, 'm', 1), 8000, `03b-${i}`)
                assert.strict.deepStrictEqual(r, 'done', `第${i}案`)
            }
        }
        finally {
            await clearQuiet(c.wpc)
        }
    })

})
