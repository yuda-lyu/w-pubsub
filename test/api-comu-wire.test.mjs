import assert from 'assert/strict'
import vm from 'vm'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    guardPm,
    expectReject,
    getTmpDir,
    cleanDir,
    waitEvent,
    waitServerSubscribed,
    startServer
} from './tools/pubsubTestHelper.mjs'
import { getFreePort } from './tools/childCommon.mjs'


//整合測試(本機起broker與client, 不連外): 服務調用之輸入、成功值、拒絕值之編碼, 任何深度之Error自定義之toJSON皆不呼叫, 其餘依JSON語意
//對應規則帳本R-COMU-04、R-COMU-05; 埠以listen(0)取得之空埠, 只綁127.0.0.1
//期望值取自JSON.stringify之語意(規格)與錯誤之欄位契約{ name, message, 自有可列舉屬性 }, 不取自實作輸出
describe('api-comu-wire', function() {

    this.timeout(60000)

    let url = 'mqtt://127.0.0.1'
    let token = 'token-for-comu-wire'
    let dir = getTmpDir('api-comu-wire')
    let srv = null
    let svc = null
    let req = null

    //handle, 目前案例之procFun處理
    let handle = null

    //call, 以handle處理一次請求; 回傳{ got(提供者收到之input), ok或err(呼叫端所得) }
    let call = async(input, onProc) => {
        let got = null
        handle = (e) => {
            got = e.input
            onProc(e)
        }
        let r = await guardPm(req.reqServiceFunc('svc-wire', 'f', input).then((ok) => ({ ok }), (err) => ({ err })), 15000, '請求')
        return { got, ...r }
    }

    //genErr, 自有toJSON(計次並改寫錯誤)之Error; own為true者為自有可列舉屬性, 否則於類別原型
    let genErr = (own, message = 'm-err') => {
        let st = { n: 0 }
        let toJSON = function() {
            st.n++
            this.message = 'changed by toJSON'
            return { replaced: true }
        }
        class MyError extends Error {
            constructor(m) {
                super(m)
                this.name = 'MyError'
            }
        }
        let e = null
        if (own) {
            e = new MyError(message)
            e.toJSON = toJSON
        }
        else {
            MyError.prototype.toJSON = toJSON
            e = new MyError(message)
        }
        e.code = 'E_X'
        return { e, st }
    }
    let wireErr = { name: 'MyError', message: 'm-err', code: 'E_X' }

    before(async function() {
        cleanDir(dir)
        let port = await getFreePort()
        srv = await startServer({ port, host: '127.0.0.1', storage: `${dir}/db`, tokens: [token] })
        svc = new WPubsubClientComu('svc-wire', ['f'], { url, port, token, clientId: 'wire-svc', timeReconnect: 300 })
        svc.on('procFun', (e) => handle(e))
        await waitServerSubscribed(srv, 'wire-svc', 'svc-wire:f')
        req = new WPubsubClientComu('', [], { url, port, token, clientId: 'wire-req', timeReconnect: 300 })
        await waitEvent(req, 'connect')
    })

    after(async function() {
        for (let c of [req, svc]) {
            if (c) {
                await guardPm(c.clear(), 10000, 'client之clear')
            }
        }
        if (srv) {
            await guardPm(srv.wps.clear(), 10000, 'server之clear')
        }
        cleanDir(dir)
    })

    //places, Error之位置: 由Error組出含它之值, 及該值於線上應成之樣子
    let places = [
        ['最外層', (e) => e, (w) => w],
        ['物件之值', (e) => ({ a: e }), (w) => ({ a: w })],
        ['陣列之元素', (e) => [1, e], (w) => [1, w]],
        ['第4層', (e) => ({ a: [{ b: { c: e } }] }), (w) => ({ a: [{ b: { c: w } }] })],
        ['另一Error之cause', (e) => ({ x: new Error('outer', { cause: e }) }), (w) => ({ x: { name: 'Error', message: 'outer', cause: w } })],
        ['AggregateError之errors', (e) => ({ x: new AggregateError([e], 'agg') }), (w) => ({ x: { name: 'AggregateError', message: 'agg', errors: [w] } })],
        ['一般物件之toJSON所回傳', (e) => ({ x: { toJSON: () => e } }), (w) => ({ x: w })],
        ['一般物件之toJSON所回傳物件之內', (e) => ({ x: { toJSON: () => ({ y: e }) } }), (w) => ({ x: { y: w } })],
    ]
    for (let own of [true, false]) {
        for (let [desc, wrap, expect] of places) {
            it(`T-WIRE-01[${desc}, toJSON${own ? '為自有屬性' : '於原型'}]: 輸入、成功值內之Error轉為一般物件而不呼叫其toJSON, 原Error不被改寫`, async function() {
                let a = genErr(own)
                let r = await call(wrap(a.e), ({ pm }) => pm.resolve('ok'))
                assert.deepStrictEqual(r, { got: expect(wireErr), ok: 'ok' })
                assert.strictEqual(a.st.n, 0, '輸入: 不得呼叫toJSON')
                assert.strictEqual(a.e.message, 'm-err')

                let b = genErr(own)
                r = await call(null, ({ pm }) => pm.resolve(wrap(b.e)))
                assert.deepStrictEqual(r, { got: null, ok: expect(wireErr) })
                assert.strictEqual(b.st.n, 0, '成功值: 不得呼叫toJSON')
                assert.strictEqual(b.e.message, 'm-err')
            })
        }
        //拒絕值另經整份遮罩(wsemi maskDiagErr): 其對一般物件之toJSON所回傳者另行檢查內容, 屬該函數之行為, 故不列末兩項
        for (let [desc, wrap, expect] of places.slice(0, 6)) {
            it(`T-WIRE-02[${desc}, toJSON${own ? '為自有屬性' : '於原型'}]: 拒絕值內之Error轉為一般物件而不呼叫其toJSON, 原Error不被改寫`, async function() {
                let a = genErr(own)
                let r = await call(null, ({ pm }) => pm.reject(wrap(a.e)))
                //maskDiagErr之逐層處理有深度上限, 更深者依其複製規則, 函數成為[Function]字樣(屬一般字串, 不會被呼叫)
                let w = desc === '第4層' && own ? { ...wireErr, toJSON: '[Function]' } : wireErr
                assert.deepStrictEqual(r, { got: null, err: expect(w) })
                assert.strictEqual(a.st.n, 0, '不得呼叫toJSON')
                assert.strictEqual(a.e.message, 'm-err')
            })
        }
    }

    it('T-WIRE-03: 自定義toJSON會拋錯之Error與他realm之Error照常傳輸(不成為不可序列化)', async function() {
        let e = new TypeError('bad')
        e.toJSON = () => {
            throw new Error('toJSON throws')
        }
        let e2 = vm.runInNewContext('let e = new RangeError("other realm"); e.toJSON = () => { throw new Error("toJSON throws") }; e')
        let r = await call({ list: [e, e2] }, ({ input, pm }) => pm.reject({ again: [e, e2], n: input.list.length }))
        let w = [{ name: 'TypeError', message: 'bad' }, { name: 'RangeError', message: 'other realm' }]
        assert.deepStrictEqual(r, { got: { list: w }, err: { again: w, n: 2 } })
    })

    it('T-WIRE-04: Error自有之鍵__proto__照一般自有鍵送達, 不改動物件之原型; 其餘自有可列舉鍵亦照送, stack與值為函數者不送', async function() {
        let e = new Error('m-proto')
        Object.defineProperty(e, '__proto__', { value: { role: 'x' }, enumerable: true, configurable: true, writable: true })
        e.extra = 1
        e.fun = () => 1
        for (let r of [
            (await call(e, ({ pm }) => pm.resolve('ok'))).got,
            (await call(null, ({ pm }) => pm.reject(e))).err,
        ]) {
            assert.deepStrictEqual(Object.keys(r).sort(), ['__proto__', 'extra', 'message', 'name'])
            assert.deepStrictEqual(Object.getOwnPropertyDescriptor(r, '__proto__').value, { role: 'x' })
            assert.strictEqual(Object.getPrototypeOf(r), Object.prototype)
            assert.strictEqual(r.role, undefined)
        }
    })

    it('T-WIRE-05: 一般物件自有之鍵__proto__(於含Error之物件內亦同)照送', async function() {
        let v = JSON.parse('{"__proto__":{"a":1},"b":2}')
        v.e = new Error('m-in')
        let r = await call(v, ({ pm }) => pm.resolve('ok'))
        assert.deepStrictEqual(Object.keys(r.got), ['__proto__', 'b', 'e'])
        assert.deepStrictEqual(Object.getOwnPropertyDescriptor(r.got, '__proto__').value, { a: 1 })
        assert.deepStrictEqual(r.got.e, { name: 'Error', message: 'm-in' })
    })

    it('T-WIRE-06: 循環(經Error、經陣列、經toJSON指回祖先)仍得固定訊息', async function() {
        let e1 = new Error('self')
        e1.cause = e1
        let o2 = { e: new Error('via obj') }
        o2.e.owner = o2
        let o3 = { list: [] }
        o3.list.push(o3)
        let o4 = { k: { toJSON: () => o4 } }
        for (let [desc, v] of [['cause自指', { e: e1 }], ['Error之屬性指回父物件', o2], ['陣列指回父物件', o3], ['toJSON回傳祖先', o4]]) {
            assert.strictEqual(await expectReject(req.reqServiceFunc('svc-wire', 'f', v), 15000, desc), 'invalid input: must be serializable to JSON', desc)
            assert.deepStrictEqual(await call(null, ({ pm }) => pm.resolve(v)), { got: null, err: 'invalid result: must be serializable to JSON' }, desc)
        }
    })

    it('T-WIRE-07: 不含Error之值依JSON語意傳輸: 共用參考、空洞、undefined、包裝值、JSON.rawJSON()所得者、Date、自訂toJSON、類別實例之自有屬性、Map', async function() {
        let shared = { s: [1] }
        class P {
            constructor() {
                this.own = 1
            }

            get acc() {
                return 2
            }
        }
        let keys = []
        let v = {
            'a': shared,
            'b': shared,
            'hole': [1, , 3], // eslint-disable-line no-sparse-arrays
            'un': undefined,
            'fn': () => 1,
            'arr': [undefined, () => 1, Symbol('x'), NaN, -0, null],
            'box': [Object(1), Object('ab'), Object(true)],
            'boxTag': ['Object', 'Array', 'Other'].map((t) => Object.assign(Object(1), { [Symbol.toStringTag]: t })), //型別標籤不影響JSON之結果
            'raw': JSON.rawJSON('1.50'),
            'date': new Date(0),
            'dateBad': new Date(NaN),
            'tj': {
                toJSON: (k) => {
                    keys.push(k)
                    return { from: k }
                }
            },
            'p': new P(),
            'm': new Map([[1, 2]]),
            'u8': new Uint8Array([7, 8]),
            '': { '': 0 },
        }
        let expect = {
            'a': { s: [1] },
            'b': { s: [1] },
            'hole': [1, null, 3],
            'arr': [null, null, null, null, 0, null],
            'box': [1, 'ab', true],
            'boxTag': [1, 1, 1],
            'raw': 1.5,
            'date': '1970-01-01T00:00:00.000Z',
            'dateBad': null,
            'tj': { from: 'tj' },
            'p': { own: 1 },
            'm': {},
            'u8': { 0: 7, 1: 8 },
            '': { '': 0 },
        }
        let r = await call(v, ({ pm }) => pm.resolve(v))
        assert.deepStrictEqual(r, { got: expect, ok: expect })
        assert.deepStrictEqual(keys, ['tj', 'tj'], 'toJSON於輸入與成功值各呼叫一次, 引數為鍵名')
        for (let big of [1n, { x: Object(1n) }, [1n]]) {
            assert.strictEqual(await expectReject(req.reqServiceFunc('svc-wire', 'f', big), 15000, 'BigInt'), 'invalid input: must be serializable to JSON')
        }
        assert.deepStrictEqual(await call(undefined, ({ pm }) => pm.resolve(undefined)), { got: null, ok: null })
    })

    it('T-WIRE-08: 每個鍵只讀一次: 每次取值不同之存取器, 送出者為第一次之值; 第二次取值才為Error者其toJSON亦不呼叫', async function() {
        let { e, st } = genErr(true)
        let n = 0
        let v = {
            get x() {
                n++
                return n === 1 ? 'first' : e
            },
        }
        let r = await call(v, ({ pm }) => pm.resolve('ok'))
        assert.deepStrictEqual(r, { got: { x: 'first' }, ok: 'ok' })
        assert.strictEqual(n, 1)
        assert.strictEqual(st.n, 0)

        //同一物件於多處者, 同JSON.stringify於每處各讀一次, 不沿用前處所讀之值
        let m = 0
        let shared = {
            get x() {
                m++
                return m
            },
        }
        r = await call({ a: shared, b: [shared] }, ({ pm }) => pm.resolve('ok'))
        assert.deepStrictEqual(r, { got: { a: { x: 1 }, b: [{ x: 2 }] }, ok: 'ok' })
    })

    it('T-WIRE-09: 字串內未配對之代理碼元於輸入、成功值、拒絕值皆往返相同', async function() {
        let s = 'a\ud800b\udc00c\ud83d\ude00'
        let r = await call({ s, [s]: [s] }, ({ input, pm }) => pm.resolve(input))
        assert.deepStrictEqual(r, { got: { s, [s]: [s] }, ok: { s, [s]: [s] } })
        r = await call(s, ({ pm }) => pm.reject(new Error(s)))
        assert.deepStrictEqual(r, { got: s, err: { name: 'Error', message: s } })
    })

    it('T-WIRE-10: 自訂型別標籤之物件與Map、RegExp等內建物件, 其自有屬性內之Error亦不呼叫toJSON, 內容照一般自有屬性傳輸', async function() {
        for (let [desc, genHost, rest] of [
            ['自訂型別標籤', () => ({ [Symbol.toStringTag]: 'MyTag', k: 1 }), { k: 1 }],
            ['Map', () => new Map([[1, 2]]), {}],
            ['RegExp', () => /x/, {}],
        ]) {
            let { e, st } = genErr(true)
            let host = genHost()
            host.err = e
            let r = await call(host, ({ pm }) => pm.resolve(host))
            assert.deepStrictEqual(r, { got: { ...rest, err: wireErr }, ok: { ...rest, err: wireErr } }, desc)
            assert.strictEqual(st.n, 0, desc)
        }
    })

})
