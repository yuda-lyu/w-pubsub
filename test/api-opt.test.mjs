import assert from 'assert'
import fs from 'fs'
import net from 'net'
import util from 'util'
import vm from 'vm'
import { createRequire } from 'module'
import mqtt from 'mqtt'
import { Level } from 'level'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import WPubsubServer from '../src/WPubsubServer.mjs'
import WPubsubClient from '../src/WPubsubClient.mjs'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    getTmpDir,
    cleanDir,
    waitEvent,
    waitServerSubscribed,
    startServer,
    startClient,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): opt之檢測與其失敗通道, 以及WPubsubClientComu之funcs、錯誤值傳遞與console輸出
//對應規則帳本R-OPT-01, R-OPT-02, R-COMU-02, R-COMU-03, R-LOG-01
//
//修前(1.0.87以前)之行為: opt.tokens給了而非「非空字串之陣列」(如字串、['']、[undefined])時被當成未給而允許任何連線; opt.url、opt.token無效時靜默改用預設
describe('api-opt', function() {

    this.timeout(60000)

    let port = 8773 //各測試檔須使用不同port
    let dir = getTmpDir('api-opt')
    let nStorage = 0

    //newStorage, 每次取一個全新之storage路徑
    let newStorage = () => {
        nStorage++
        return `${dir}/db${nStorage}`
    }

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

    //sleepGuard, 僅供收尾之防懸置上限
    let sleepGuard = (ms) => {
        return new Promise((resolve) => {
            let t = setTimeout(resolve, ms)
            t.unref()
        })
    }

    //spyListen, 攔截net.Server之listen只記錄port而不實際監聽(不占用任何port), 回傳{ ports, restore }; 真實之listen必以listening或error告知結果, clear()會等它, 故替身亦於下一輪派發listening
    let spyListen = () => {
        let ports = []
        let orig = net.Server.prototype.listen
        net.Server.prototype.listen = function(p) {
            ports.push(p)
            setImmediate(() => this.emit('listening'))
            return this
        }
        return {
            ports,
            restore: () => {
                net.Server.prototype.listen = orig
            }
        }
    }

    //spyConnect, 攔截client之TCP連線: 記錄目標後改連deadPort(無人監聽), 回傳{ calls, restore }
    let spyConnect = (deadPort) => {
        let calls = []
        let orig = net.createConnection
        net.createConnection = function(o, ...rest) {
            calls.push({ port: o.port, host: o.host })
            return orig.call(net, { port: deadPort, host: '127.0.0.1' }, ...rest)
        }
        return {
            calls,
            restore: () => {
                net.createConnection = orig
            }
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

    //expectServerRejected, 建構須同步拋出指定訊息, 且不得開啟資料庫與開始監聽; 修前版本若建成則先清除, 避免殘留
    let expectServerRejected = async(opt, message, label) => {
        let spy = spyListen()
        let spyOpen = spyMethod(Level.prototype, 'open')
        let wps = null
        let err = null
        try {
            wps = new WPubsubServer(opt)
        }
        catch (e) {
            err = e
        }
        finally {
            spy.restore()
        }
        //Level之開啟於建構後以微任務排入, 等一輪事件迴圈使其發生(若有)
        await new Promise((resolve) => setImmediate(resolve))
        spyOpen.restore()
        if (wps) {
            await wps.clear()
        }
        assert.ok(err !== null, `${label}: 建構須拋錯, 實際建成(監聽port[${spy.ports.join(',')}])`)
        assert.ok(err.message === message, `${label}: 訊息應為「${message}」, 實得「${err.message}」`)
        assert.ok(spy.ports.length === 0, `${label}: 拋錯前不得開始監聽`)
        assert.ok(spyOpen.calls.length === 0, `${label}: 拋錯前不得開啟資料庫`)
    }

    //expectClientRejected, 建構須同步拋出指定訊息且不得發起任何連線(任何協定皆經MqttClient之connect); 修前版本若建成則先清除
    let expectClientRejected = async(make, message, label) => {
        let spy = spyConnect(await getFreePort())
        let spyMqtt = spyMethod(mqtt.MqttClient.prototype, 'connect', () => true)
        let wpc = null
        let err = null
        try {
            try {
                wpc = make()
            }
            catch (e) {
                err = e
            }
            if (wpc) {
                await Promise.race([wpc.clear(), sleepGuard(3000)])
            }
        }
        finally {
            spy.restore()
            spyMqtt.restore()
        }
        assert.ok(err !== null, `${label}: 建構須拋錯, 實際建成(連線目標${JSON.stringify(spy.calls)})`)
        assert.ok(err.message === message, `${label}: 訊息應為「${message}」, 實得「${err.message}」`)
        assert.ok(spy.calls.length === 0 && spyMqtt.calls.length === 0, `${label}: 拋錯前不得發起連線`)
        return err
    }

    //startRawServer, 於host監聽, 只收每條連線之第一段資料即中斷(供辨識client實際使用之傳輸), next()回傳下一段資料
    let startRawServer = (host = '127.0.0.1') => {
        return new Promise((resolve) => {
            let queue = []
            let waiters = []
            let srv = net.createServer((sock) => {
                sock.on('error', () => {})
                sock.once('data', (d) => {
                    sock.destroy()
                    if (waiters.length) {
                        waiters.shift()(d)
                    }
                    else {
                        queue.push(d)
                    }
                })
            })
            let next = (desc) => {
                if (queue.length) {
                    return Promise.resolve(queue.shift())
                }
                return new Promise((resolve, reject) => {
                    let t = setTimeout(() => reject(new Error(`${desc}: 伺服端未收到任何資料`)), 15000)
                    waiters.push((d) => {
                        clearTimeout(t)
                        resolve(d)
                    })
                })
            }
            srv.listen(0, host, () => {
                let close = () => {
                    return new Promise((resolve) => srv.close(resolve))
                }
                resolve({ port: srv.address().port, next, close })
            })
        })
    }

    //firstOf, 回傳client先發出之事件: 'connect'(被放行)或'close'(被拒)
    let firstOf = (wpc, desc) => {
        return new Promise((resolve, reject) => {
            let t = setTimeout(() => reject(new Error(`${desc}之client未連線亦未關閉`)), 10000)
            let done = (name) => () => {
                clearTimeout(t)
                resolve(name)
            }
            wpc.once('connect', done('connect'))
            wpc.once('close', done('close'))
        })
    }

    //revokedProxy, 已撤銷之Proxy(任何存取皆拋錯)
    let revokedProxy = (target) => {
        let p = Proxy.revocable(target, {})
        p.revoke()
        return p.proxy
    }

    //captureLog, 暫時攔截console之輸出(log, warn, error, info, debug)並記錄(含深層檢視之文字); waitText等到出現指定子字串, 回傳{ texts, waitText, restore }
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
                    clearTimeout(w.timer)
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
                w.timer = setTimeout(() => reject(new Error(`console.log未出現「${sub}」`)), ms)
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

    before(function() {
        cleanDir(dir)
        fs.mkdirSync(dir, { recursive: true })
    })

    after(function() {
        cleanDir(dir)
    })

    it('R-OPT-01a: opt.tokens給了而非「非空字串之陣列」即拒絕建構(不改用預設而全部放行)', async function() {
        let mArr = 'invalid opt.tokens: must be an array of non-empty strings'
        let mElem = (i) => `invalid opt.tokens[${i}]: must be a non-empty string`
        let mRead = (i) => `invalid opt.tokens[${i}]: must be a readable value`

        let throwing = ['a']
        Object.defineProperty(throwing, 0, {
            get() {
                throw new Error('boom')
            },
            enumerable: true,
        })

        //元素為存取器者不呼叫之, 亦不收其回傳值(檢測之值須即使用之值)
        let nGet = 0
        let getter = ['a', 'b']
        Object.defineProperty(getter, 1, {
            get() {
                nGet++
                return 'b'
            },
            enumerable: true,
        })

        let cases = [
            ['字串', 'token-abc', mArr],
            ['空字串', '', mArr],
            ['數字', 123, mArr],
            ['0', 0, mArr],
            ['true', true, mArr],
            ['false', false, mArr],
            ['Infinity', Infinity, mArr],
            ['非陣列物件', { 0: 'a', length: 1 }, mArr],
            ['Set', new Set(['a']), mArr],
            ['已撤銷之Proxy', revokedProxy([]), mArr],
            ['單一空字串', [''], mElem(0)],
            ['[undefined]', [undefined], mElem(0)],
            ['[null]', [null], mElem(0)],
            ['[1]', [1], mElem(0)],
            ['次元素為數字', ['a', 1], mElem(1)],
            ['次元素為空字串', ['a', ''], mElem(1)],
            ['稀疏陣列', new Array(2), mElem(0)],
            ['包裝物件', [new String('a')], mElem(0)], // eslint-disable-line no-new-wrappers
            ['巢狀陣列', [['a']], mElem(0)],
            ['元素為不拋錯之存取器', getter, mRead(1)],
            ['元素讀取拋錯', throwing, mRead(0)],
        ]
        for (let [label, tokens, message] of cases) {
            let storage = newStorage()
            await expectServerRejected({ port, storage, tokens }, message, `tokens=${label}`)
            assert.ok(!fs.existsSync(storage), `tokens=${label}: 拋錯前不得建立storage`)
        }
        assert.strict.equal(nGet, 0, '元素之存取器不得被呼叫')
    })

    it('R-OPT-01b: opt本身非一般物件, 或opt.tokens讀取拋錯, 皆拒絕建構(不得因讀不到而全部放行)', async function() {
        let mOpt = 'invalid opt: must be a readable object'
        class Cfg {
            constructor() {
                this.tokens = ['a']
            }
        }
        let cases = [
            ['opt為字串', 'token-abc'],
            ['opt為陣列', ['a']],
            ['opt為類別實例', new Cfg()],
            ['opt為Map', new Map([['tokens', ['a']]])],
            ['opt之tokens在原型上', Object.create({ tokens: ['a'] })],
            ['opt為已撤銷之Proxy', revokedProxy({})],
        ]
        for (let [label, opt] of cases) {
            await expectServerRejected(opt, mOpt, label)
        }
        let storage = newStorage()
        let optGetter = {
            port,
            storage,
            get tokens() {
                throw new Error('boom')
            },
        }
        await expectServerRejected(optGetter, 'invalid opt.tokens: must be an array of non-empty strings', 'tokens存取器拋錯')
    })

    it('R-OPT-01c: 未給、undefined、null與[]之tokens維持允許所有連線', async function() {
        let cases = [
            ['未給', {}],
            ['undefined', { tokens: undefined }],
            ['null', { tokens: null }],
            ['空陣列', { tokens: [] }],
        ]
        let n = 0
        for (let [label, extra] of cases) {
            n++
            let srv = await startServer({ port, storage: newStorage(), ...extra })
            let c1 = null
            let c2 = null
            try {
                c1 = await startClientConnected({ port, clientId: `opt-allow-no-${n}`, timeReconnect: 300 })
                c2 = await startClientConnected({ port, token: 'whatever', clientId: `opt-allow-any-${n}`, timeReconnect: 300 })
                assert.ok(c1.errors.length === 0 && c2.errors.length === 0, `tokens=${label}: 不得有連線錯誤`)
            }
            finally {
                for (let c of [c1, c2]) {
                    if (c) {
                        await c.wpc.clear()
                    }
                }
                await srv.wps.clear()
            }
        }
    })

    it('R-OPT-01e: 建構時為空陣列者, 其後呼叫端改寫該陣列不影響放行(既有行為: 一律允許)', async function() {
        let tokens = []
        let srv = await startServer({ port, storage: newStorage(), tokens })
        let c = null
        try {
            tokens.push('tk-late')
            c = startClient({ port, clientId: 'opt-late', timeReconnect: 300 })
            assert.ok(await firstOf(c.wpc, 'opt-late') === 'connect', '建構時為空白名單者須允許連線')
        }
        finally {
            if (c) {
                await c.wpc.clear()
            }
            await srv.wps.clear()
        }
    })

    it('R-OPT-01f: 建構時為非空白名單者, 其後呼叫端清空該陣列仍須驗證(是否驗證於建構時定案)', async function() {
        let tokens = ['tk-keep']
        let srv = await startServer({ port, storage: newStorage(), tokens })
        let clients = []
        try {
            tokens.length = 0
            let ng = startClient({ port, clientId: 'opt-keep-ng', timeReconnect: 300 })
            clients.push(ng.wpc)
            assert.ok(await firstOf(ng.wpc, 'opt-keep-ng') === 'close', '清空陣列後未帶token者仍不得連線')
            let ok = startClient({ port, token: 'tk-keep', clientId: 'opt-keep-ok', timeReconnect: 300 })
            clients.push(ok.wpc)
            assert.ok(await firstOf(ok.wpc, 'opt-keep-ok') === 'connect', '建構時之token仍可連線')
        }
        finally {
            for (let c of clients) {
                await c.clear()
            }
            await srv.wps.clear()
        }
    })

    it('R-OPT-01d: 有效之tokens白名單: 清單內可連線, 清單外與未帶token者被拒', async function() {
        let srv = await startServer({ port, storage: newStorage(), tokens: ['tk-a', 'tk-b'] })
        let clients = []
        try {
            for (let tk of ['tk-a', 'tk-b']) {
                clients.push(await startClientConnected({ port, token: tk, clientId: `opt-ok-${tk}`, timeReconnect: 300 }))
            }
            for (let [i, tk] of ['tk-x', ''].entries()) {
                let c = startClient({ port, token: tk, clientId: `opt-ng-${i}`, timeReconnect: 300 })
                clients.push(c)
                assert.ok(await firstOf(c.wpc, `token「${tk}」`) === 'close', `token「${tk}」不得連線`)
                assert.ok(c.errors.some((e) => e.message === 'Connection refused: Bad username or password'), `token「${tk}」應被拒`)
            }
            assert.strict.deepStrictEqual(srv.events.filter((e) => e.type === 'client-in').map((e) => e.clientId).sort(), ['opt-ok-tk-a', 'opt-ok-tk-b'])
        }
        finally {
            for (let c of clients) {
                await c.wpc.clear()
            }
            await srv.wps.clear()
        }
    })

    it('R-OPT-02a: server之opt.storage給了而非非空字串即拒絕建構(寫入目標, 不改用預設)', async function() {
        let m = 'invalid opt.storage: must be a non-empty string'
        let cases = [
            ['空字串', ''],
            ['數字', 123],
            ['布林', true],
            ['陣列', ['x']],
            ['包裝物件', new String('x')], // eslint-disable-line no-new-wrappers
        ]
        for (let [label, storage] of cases) {
            await expectServerRejected({ port, storage, tokens: ['a'] }, m, `storage=${label}`)
        }
        await expectServerRejected({ port, storage: `${newStorage()}\u0000x`, tokens: ['a'] }, 'invalid opt.storage: must not contain a NUL character', 'storage=含NUL字元')
    })

    it('R-OPT-02b: server之opt.port有效值(整數1~65535, 含數字字串)照用, 未給或null取預設8080', async function() {
        let cases = [
            ['未給', undefined, 8080],
            ['null', null, 8080],
            ['數字字串8773', '8773', 8773],
            ['65535', 65535, 65535],
            ['1', 1, 1],
        ]
        for (let [label, given, expect] of cases) {
            let spy = spyListen()
            let wps = null
            try {
                wps = new WPubsubServer({ port: given, storage: newStorage() })
            }
            finally {
                spy.restore()
            }
            await wps.clear()
            assert.strict.deepStrictEqual(spy.ports, [expect], `port=${label}`)
        }
    })

    it('R-OPT-02c: opt.debug為true時, 改用預設之鍵(client之timeReconnect)輸出固定詞彙之警告且不含傳入之值', async function() {
        //clientId自主控裁示R5a起改為嚴格讀取(給了而無效即拒絕建構, 見T-OPT-CID-01), 不再走改用預設之警告
        getOptReader.resetWarned()
        let msgs = []
        let spyC = spyConnect(await getFreePort())
        let wpc = null
        try {
            wpc = new WPubsubClient({ url: 'mqtt://127.0.0.1', port: 12345, timeReconnect: 'abc', debug: true, funLog: (m) => msgs.push(m) })
            await Promise.race([wpc.clear(), sleepGuard(3000)])
        }
        finally {
            spyC.restore()
        }
        assert.strict.deepStrictEqual(msgs, [
            '[w-pubsub WPubsubClient] invalid opt.timeReconnect: must be an integer from 1 to 2147483647, using default 2000',
        ])
    })

    it('T-OPT-CID-01: client之opt.clientId給了而無效(非字串、空字串、含+、#、/、讀取拋錯)即拒絕建構且不連線; WPubsubClientComu同規則', async function() {
        let m = 'invalid opt.clientId: must be a non-empty string without +, # or / of at most 65523 bytes'
        let cases = [
            ['空字串', ''],
            ['數字', 123],
            ['0', 0],
            ['true', true],
            ['物件', {}],
            ['陣列', ['a']],
            ['包裝物件', new String('a')], // eslint-disable-line no-new-wrappers
            ['已撤銷之Proxy', revokedProxy({})],
            ['含+', 'a+b'],
            ['含#', 'a#b'],
            ['含/', 'a/b'],
            ['只有/', '/'],
            ['收件命名空間', 'wpubsub/res/x'],
        ]
        for (let [label, clientId] of cases) {
            await expectClientRejected(() => new WPubsubClient({ url: 'mqtt://127.0.0.1', port, token: 'tk', clientId }), m, `clientId=${label}`)
        }
        let optGetter = {
            url: 'mqtt://127.0.0.1',
            port,
            token: 'tk',
            get clientId() {
                throw new Error('boom')
            },
        }
        await expectClientRejected(() => new WPubsubClient(optGetter), m, 'clientId存取器拋錯')
        await expectClientRejected(() => new WPubsubClientComu('svc-cid', ['f'], { url: 'mqtt://127.0.0.1', port, token: 'tk', clientId: 'a/b' }), m, 'WPubsubClientComu提供者 clientId=a/b')
        await expectClientRejected(() => new WPubsubClientComu('', [], { url: 'mqtt://127.0.0.1', port, token: 'tk', clientId: '' }), m, 'WPubsubClientComu僅調用 clientId=空字串')
    })

    it('T-OPT-CID-02: client之opt.clientId未給、undefined、null時自動產生(cl-開頭), 有效者原樣使用', async function() {
        let cases = [
            ['未給', {}, null],
            ['undefined', { clientId: undefined }, null],
            ['null', { clientId: null }, null],
            ['有效(含:與-)', { clientId: 'opt-cid:ok-1' }, 'opt-cid:ok-1'],
        ]
        for (let [label, extra, expect] of cases) {
            let spyC = spyMethod(mqtt.MqttClient.prototype, 'connect', (self) => self.options.clientId)
            let spyN = spyConnect(await getFreePort())
            let wpc = null
            try {
                wpc = new WPubsubClient({ url: 'mqtt://127.0.0.1', port, token: 'tk', timeReconnect: 300, ...extra })
                wpc.on('error', () => {})
                await Promise.race([wpc.clear(), sleepGuard(3000)])
            }
            finally {
                spyC.restore()
                spyN.restore()
            }
            assert.ok(spyC.calls.length >= 1, `clientId=${label}: 須發起連線`)
            if (expect === null) {
                assert.ok(/^cl-./.test(spyC.calls[0]), `clientId=${label}: 須自動產生cl-開頭之id`)
            }
            else {
                assert.strict.equal(spyC.calls[0], expect, `clientId=${label}: 須原樣使用`)
            }
        }
    })

    it('T-OPT-CID-03: opt.clientId之UTF-8位元組數至多65523(收件topic wpubsub/res/<clientId>須至多65535): 恰65523者(含多位元組)照常連線, 65524起拒絕建構且不連線, 兩建構子同規則, 訊息不含值', async function() {
        let m = 'invalid opt.clientId: must be a non-empty string without +, # or / of at most 65523 bytes'
        let ok = [
            ['單位元組65523', 'a'.repeat(65523)],
            ['多位元組65523(字元數21841)', '中'.repeat(21841)],
            ['混合65523(字元數65521)', 'a'.repeat(65520) + '中'],
        ]
        let over = [
            ['單位元組65524', 'a'.repeat(65524)],
            ['多位元組65524(字元數21842)', '中'.repeat(21841) + 'a'],
            ['混合65524(字元數65522)', 'a'.repeat(65521) + '中'],
        ]
        for (let [label, clientId] of ok) {
            assert.ok(Buffer.byteLength(clientId) === 65523, `前提: ${label}應恰65523位元組`)
            let spyC = spyMethod(mqtt.MqttClient.prototype, 'connect', (self) => self.options.clientId)
            let spyN = spyConnect(await getFreePort())
            try {
                for (let make of [
                    () => new WPubsubClient({ url: 'mqtt://127.0.0.1', port, token: 'tk', timeReconnect: 300, clientId }),
                    () => new WPubsubClientComu('svc-cid', [], { url: 'mqtt://127.0.0.1', port, token: 'tk', timeReconnect: 300, clientId }),
                ]) {
                    let wpc = make()
                    wpc.on('error', () => {})
                    await Promise.race([wpc.clear(), sleepGuard(3000)])
                }
            }
            finally {
                spyC.restore()
                spyN.restore()
            }
            assert.ok(spyC.calls.length >= 2 && spyC.calls.every((c) => c === clientId), `${label}: 兩建構子皆須以原值發起連線`)
        }
        for (let [label, clientId] of over) {
            assert.ok(Buffer.byteLength(clientId) === 65524, `前提: ${label}應恰65524位元組`)
            await expectClientRejected(() => new WPubsubClient({ url: 'mqtt://127.0.0.1', port, token: 'tk', clientId }), m, `WPubsubClient ${label}`)
            await expectClientRejected(() => new WPubsubClientComu('svc-cid', ['f'], { url: 'mqtt://127.0.0.1', port, token: 'tk', clientId }), m, `WPubsubClientComu提供者 ${label}`)
            await expectClientRejected(() => new WPubsubClientComu('', [], { url: 'mqtt://127.0.0.1', port, token: 'tk', clientId }), m, `WPubsubClientComu僅調用 ${label}`)
        }
    })

    //無效port(兩建構子共用): 原改用預設8080(70000原使建構拋ERR_SOCKET_BAD_PORT), 現拒絕建構
    let badPorts = [
        ['0', 0],
        ['-1', -1],
        ['65536', 65536],
        ['70000', 70000],
        ['1.5', 1.5],
        ['0x10', '0x10'],
        ['0b10000', '0b10000'],
        ['空字串', ''],
        ['非數字字串', 'abc'],
        ['true', true],
        ['Infinity', Infinity],
        ['NaN', NaN],
        ['包裝物件', new Number(8773)], // eslint-disable-line no-new-wrappers
        ['陣列', [8773]],
        ['物件', {}],
    ]
    let mPort = 'invalid opt.port: must be an integer from 1 to 65535'

    it('R-OPT-04a: server之opt.port給了而無效即拒絕建構(決定服務開在何處, 不改用預設)', async function() {
        for (let [label, p] of badPorts) {
            await expectServerRejected({ port: p, storage: newStorage(), tokens: ['a'] }, mPort, `port=${label}`)
        }
    })

    it('R-OPT-04b: client之opt.port給了而無效即拒絕建構(決定憑證送往何處, 不改連預設埠)', async function() {
        for (let [label, p] of badPorts) {
            await expectClientRejected(() => new WPubsubClient({ url: 'mqtt://127.0.0.1', port: p, token: 'tk', clientId: 'opt-bad-port' }), mPort, `port=${label}`)
        }
        await expectClientRejected(() => new WPubsubClientComu('svc-opt', ['f'], { port: 70000, token: 'tk' }), mPort, 'WPubsubClientComu port=70000')
    })

    //startServerSpy, 建構server並記錄其net.Server實例(照常監聽), 等server-listen或server-error, 回傳{ wps, server, listen, error }
    let startServerSpy = async(opt) => {
        let spy = spyMethod(net.Server.prototype, 'listen', (self) => self)
        let wps = null
        try {
            wps = new WPubsubServer(opt)
        }
        finally {
            spy.restore()
        }
        let r = await new Promise((resolve, reject) => {
            let t = setTimeout(() => reject(new Error('server未發出server-listen亦未發出server-error')), 15000)
            wps.once('server-listen', (m) => {
                clearTimeout(t)
                resolve({ listen: m, error: null })
            })
            wps.once('server-error', (err) => {
                clearTimeout(t)
                resolve({ listen: null, error: err })
            })
        })
        return { wps, server: spy.calls[0], ...r }
    }

    it('T-HOST-01: server未給opt.host(含undefined、null)時監聽全部介面(維持), server-listen事件另帶實際之監聽位址', async function() {
        let cases = [
            ['未給', {}],
            ['undefined', { host: undefined }],
            ['null', { host: null }],
        ]
        for (let [label, o] of cases) {
            let s = await startServerSpy({ port, storage: newStorage(), ...o })
            let addr = null
            try {
                addr = s.server.address()
            }
            finally {
                await s.wps.clear()
            }
            assert.ok(s.listen !== null, `host=${label}: 須發出server-listen, 實得server-error: ${s.error && s.error.code}`)
            assert.ok(addr.address === '::' || addr.address === '0.0.0.0', `host=${label}: 須監聽全部介面, 實得${addr.address}`)
            assert.strict.deepStrictEqual(s.listen, { port, address: addr }, `host=${label}: server-listen事件須帶port與實際監聽位址`)
        }
    })

    it('T-HOST-02: server之opt.host給了有效位址即只在該位址監聽, server-listen事件帶該位址', async function() {
        let s = await startServerSpy({ port, host: '127.0.0.1', storage: newStorage() })
        let addr = null
        let c = null
        try {
            addr = s.server.address()
            c = await startClientConnected({ url: 'mqtt://127.0.0.1', port, clientId: 'opt-host-02', timeReconnect: 300 })
        }
        finally {
            if (c) {
                await c.wpc.clear()
            }
            await s.wps.clear()
        }
        assert.strict.equal(addr.address, '127.0.0.1', 'opt.host須為實際監聽位址')
        assert.strict.deepStrictEqual(s.listen, { port, address: addr }, 'server-listen事件須帶port與實際監聽位址')
    })

    it('T-HOST-03: server之opt.host給了而非非空字串(含讀取拋錯)即拒絕建構, 不開資料庫、不監聽', async function() {
        let m = 'invalid opt.host: must be a non-empty string'
        let cases = [
            ['空字串', ''],
            ['數字', 127],
            ['true', true],
            ['物件', {}],
            ['陣列', ['127.0.0.1']],
            ['包裝物件', new String('127.0.0.1')], // eslint-disable-line no-new-wrappers
        ]
        for (let [label, h] of cases) {
            let storage = newStorage()
            await expectServerRejected({ port, host: h, storage }, m, `host=${label}`)
            assert.ok(!fs.existsSync(storage), `host=${label}: 拋錯前不得建立storage`)
        }
        let optGetter = {
            port,
            storage: newStorage(),
            get host() {
                throw new Error('boom')
            },
        }
        await expectServerRejected(optGetter, m, 'host存取器拋錯')
    })

    it('T-HOST-04: server之opt.host為本機不存在之位址時, 以server-error通知(不發server-listen), clear()正常返回', async function() {
        //192.0.2.1為文件用位址(RFC 5737), 不屬本機任何介面; 只綁定、不送出封包
        let s = await startServerSpy({ port, host: '192.0.2.1', storage: newStorage() })
        await Promise.race([s.wps.clear(), sleepGuard(10000).then(() => {
            throw new Error('clear()未返回')
        })])
        assert.ok(s.listen === null, 'opt.host不存在時不得發出server-listen')
        assert.ok(s.error instanceof Error && typeof s.error.code === 'string', 'opt.host不存在時須以server-error通知監聽失敗')
    })

    it('R-OPT-05a: client之opt.url只收本套件支援之協定(其餘mqtt會靜默改用明文mqtt)', async function() {
        let m = 'invalid opt.url: must use one of the protocols mqtt, mqtts, tcp, ssl, tls, ws, wss'
        let urls = ['ftp://127.0.0.1', 'http://127.0.0.1', 'https://127.0.0.1', 'wx://127.0.0.1', 'alis://127.0.0.1', 'mqtt+unix://127.0.0.1', 'mqttx://127.0.0.1']
        for (let url of urls) {
            await expectClientRejected(() => new WPubsubClient({ url, port, token: 'tk' }), m, `url=${url}`)
        }
        await expectClientRejected(() => new WPubsubClientComu('svc-opt', ['f'], { url: 'ftp://127.0.0.1', port }), m, 'WPubsubClientComu url=ftp')
    })

    it('R-OPT-05b: client之opt.url不得帶帳密(原會覆蓋opt.token), 訊息不含帳密', async function() {
        let m = 'invalid opt.url: must not contain user info (use opt.token)'
        let urls = ['mqtt://user-x:p4ssw0rd@127.0.0.1', 'mqtt://user-x@127.0.0.1', 'mqtt://@127.0.0.1', 'ws://user-x:p4ssw0rd@127.0.0.1', 'mqtts://user-x:p4ssw0rd@']
        for (let url of urls) {
            for (let token of ['tk', '']) {
                let err = await expectClientRejected(() => new WPubsubClient({ url, port, token }), m, `url=${url} token=${token}`)
                assert.ok(!err.message.includes('p4ssw0rd') && !err.message.includes('user-x'), '訊息不得含帳密')
            }
        }
        await expectClientRejected(() => new WPubsubClientComu('svc-opt', ['f'], { url: urls[0], port }), m, 'WPubsubClientComu url帶帳密')
    })

    it('R-OPT-05c: client之opt.url須恰為<協定>://<主機>(埠由opt.port給; 原夾帶埠、路徑、查詢等會使opt.port失效或改變clientId)', async function() {
        let m = 'invalid opt.url: must be <protocol>://<host> without port, path, query or hash (use opt.port)'
        let urls = [
            'localhost', '127.0.0.1', 'mqtt:127.0.0.1', 'mqtt:\\\\127.0.0.1', 'mqtt://',
            'mqtt://127.0.0.1:1883', 'mqtt://[::1]:1883', 'mqtt://127.0.0.1/', 'ws://127.0.0.1/mqtt', 'mqtt://127.0.0.1?clientId=zzz', 'mqtt://127.0.0.1#x',
            ' mqtt://127.0.0.1', 'mqtt://127.0.0.1 ', 'mqtt://a b', 'mqtt://a^b', 'mqtt://127.0.0.1\\x', 'mqtt://[::1', 'mqtt://::1',
        ]
        for (let url of urls) {
            await expectClientRejected(() => new WPubsubClient({ url, port, token: 'tk' }), m, `url=${JSON.stringify(url)}`)
        }
    })

    it('R-OPT-05d: client之有效url寫法照用, 連往其主機與opt.port', async function() {
        let deadPort = await getFreePort()
        let cases = [
            ['mqtt://127.0.0.1', '127.0.0.1'],
            ['MQTT://127.0.0.1', '127.0.0.1'],
            ['tcp://localhost', 'localhost'],
            ['mqtt://[::1]', '::1'],
            ['mqtt://my-host_1.example', 'my-host_1.example'],
            ['mqtt://例子.測試', 'xn--fsqu00a.xn--g6w251d'],
        ]
        for (let [url, host] of cases) {
            let spy = spyConnect(deadPort)
            try {
                let wpc = new WPubsubClient({ url, port: 12345 })
                await Promise.race([wpc.clear(), sleepGuard(3000)])
            }
            finally {
                spy.restore()
            }
            assert.strict.deepStrictEqual(spy.calls[0], { port: 12345, host }, `url=${url}`)
        }
    })

    it('R-OPT-05e: 支援之各協定皆以其傳輸方式連往url主機之opt.port(mqtt與tcp送CONNECT含token, mqtts、ssl、tls、wss送TLS交握, ws送升級請求)', async function() {
        let raw = await startRawServer()
        try {
            let cases = [
                ['mqtt', 'connect'], ['tcp', 'connect'],
                ['mqtts', 'tls'], ['ssl', 'tls'], ['tls', 'tls'], ['wss', 'tls'],
                ['ws', 'http'],
            ]
            for (let [protocol, kind] of cases) {
                let wpc = new WPubsubClient({ url: `${protocol}://127.0.0.1`, port: raw.port, token: 'tk-proto', clientId: `opt-proto-${protocol}`, timeReconnect: 60000 })
                wpc.on('error', () => {})
                try {
                    let d = await raw.next(protocol)
                    if (kind === 'connect') {
                        //MQTT CONNECT封包: 首位元組0x10, 含協定名MQTT與username(即token)
                        assert.ok(d[0] === 0x10 && d.includes('MQTT') && d.includes('tk-proto'), `${protocol}: 應送出MQTT CONNECT, 實得首位元組${d[0]}`)
                    }
                    else if (kind === 'tls') {
                        //TLS交握紀錄: 首位元組0x16
                        assert.ok(d[0] === 0x16, `${protocol}: 應送出TLS交握, 實得首位元組${d[0]}`)
                    }
                    else {
                        let s = d.toString()
                        assert.ok(s.startsWith('GET ') && s.includes(`127.0.0.1:${raw.port}`), `${protocol}: 應送出WebSocket升級請求`)
                    }
                }
                finally {
                    await Promise.race([wpc.clear(), sleepGuard(3000)])
                }
            }
        }
        finally {
            await raw.close()
        }
    })

    it('R-OPT-05f: 瀏覽器版mqtt.js對mqtts、ssl、tls、wss皆以wss連線, 其餘以ws(已安裝之各建置檔; WebSocket為只記錄之替身)', async function() {
        let require = createRequire(import.meta.url)
        for (let name of ['mqtt', 'mqtt.min']) {
            let urls = []
            function FakeWebSocket(url) {
                urls.push(url)
                this.addEventListener = this.removeEventListener = this.close = this.send = () => {}
            }

            //於只有瀏覽器所具全域變數之環境載入
            let g = { console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, TextEncoder, TextDecoder, URL, URLSearchParams, AbortController, AbortSignal, Event, EventTarget, performance, crypto, Uint8Array, ArrayBuffer, Blob, WebSocket: FakeWebSocket, navigator: { userAgent: '' }, location: { protocol: 'https:', hostname: 'h' }, document: {} }
            g.window = g
            g.self = g
            vm.runInContext(fs.readFileSync(require.resolve(`mqtt/dist/${name}`), 'utf8'), vm.createContext(g))
            for (let [protocol, want] of [['mqtt', 'ws'], ['tcp', 'ws'], ['ws', 'ws'], ['mqtts', 'wss'], ['ssl', 'wss'], ['SSL', 'wss'], ['tls', 'wss'], ['wss', 'wss']]) {
                urls.length = 0
                let c = g.mqtt.connect(`${protocol}://h.invalid:8883`, { reconnectPeriod: 0, connectTimeout: 1000 })
                c.on('error', () => {})
                c.end(true)
                assert.strict.deepStrictEqual(urls, [`${want}://h.invalid:8883/`], `${name} ${protocol}`)
            }
        }
    })

    it('R-OPT-05g: 主機為[IPv6]者, 各協定皆以其傳輸方式連往該主機之opt.port; ws之升級請求帶方括號之主機', async function() {
        let raw = await startRawServer('::1')
        try {
            for (let [protocol, chk] of [
                ['ws', (d) => d.toString().startsWith('GET / HTTP/1.1\r\n') && d.toString().includes(`\r\nHost: [::1]:${raw.port}\r\n`)],
                ['wss', (d) => d[0] === 0x16],
                ['mqtt', (d) => d[0] === 0x10 && d.includes('tk-v6')],
                ['mqtts', (d) => d[0] === 0x16],
            ]) {
                let wpc = new WPubsubClient({ url: `${protocol}://[::1]`, port: raw.port, token: 'tk-v6', clientId: `opt-v6-${protocol}`, timeReconnect: 60000 })
                wpc.on('error', () => {})
                try {
                    let d = await raw.next(protocol)
                    assert.ok(chk(d), `${protocol}: 實得${d.subarray(0, 200).toString('latin1')}`)
                }
                finally {
                    await Promise.race([wpc.clear(), sleepGuard(3000)])
                }
            }
        }
        finally {
            await raw.close()
        }
    })

    it('R-OPT-03a: client之opt.url、opt.token給了而無效即拒絕建構(連線目標與憑證, 不靜默改連localhost或不帶憑證)', async function() {
        let mUrl = 'invalid opt.url: must be a non-empty string'
        let mTok = 'invalid opt.token: must be a string of at most 65535 bytes' //R-OPT-02: 非字串與超過65535位元組(MQTT字串欄位長度上限)同一固定訊息, 上限之邊界見api-token-limit.test.mjs
        let urls = [
            ['空字串', ''],
            ['數字', 123],
            ['URL物件', new URL('mqtt://127.0.0.1')],
            ['陣列', ['mqtt://127.0.0.1']],
        ]
        for (let [label, url] of urls) {
            await expectClientRejected(() => new WPubsubClient({ url, port, clientId: 'opt-bad-url' }), mUrl, `url=${label}`)
        }
        let tokens = [
            ['數字', 123],
            ['陣列', ['a']],
            ['布林', true],
            ['包裝物件', new String('a')], // eslint-disable-line no-new-wrappers
        ]
        for (let [label, token] of tokens) {
            await expectClientRejected(() => new WPubsubClient({ url: 'mqtt://127.0.0.1', port, token, clientId: 'opt-bad-tk' }), mTok, `token=${label}`)
        }
        //經WPubsubClientComu者同
        await expectClientRejected(() => new WPubsubClientComu('svc-opt', ['f'], { url: 123, port }), mUrl, 'WPubsubClientComu url=數字')
    })

    it('R-OPT-03b: client之opt本身非一般物件即拒絕建構(不得靜默改連localhost且不帶憑證)', async function() {
        let mOpt = 'invalid opt: must be a readable object'
        class Cfg {
            constructor() {
                this.url = 'mqtt://127.0.0.1'
            }
        }
        let cases = [
            ['字串', 'mqtt://127.0.0.1'],
            ['陣列', ['a']],
            ['類別實例', new Cfg()],
            ['url在原型上', Object.create({ url: 'mqtt://127.0.0.1' })],
            ['已撤銷之Proxy', revokedProxy({})],
        ]
        for (let [label, opt] of cases) {
            await expectClientRejected(() => new WPubsubClient(opt), mOpt, `opt=${label}`)
        }
        await expectClientRejected(() => new WPubsubClientComu('svc-opt', ['f'], new Cfg()), mOpt, 'WPubsubClientComu opt=類別實例')
    })

    it('R-OPT-03c: client之有效值照用, 未給與null之port取預設(連線目標以實際之TCP連線驗)', async function() {
        let deadPort = await getFreePort()
        let cases = [
            ['未給', {}, { port: 8080, host: 'localhost' }],
            ['null', null, { port: 8080, host: 'localhost' }],
            ['port為null', { url: 'mqtt://127.0.0.1', port: null }, { port: 8080, host: '127.0.0.1' }],
            ['有效值', { url: 'mqtt://127.0.0.1', port: 12345 }, { port: 12345, host: '127.0.0.1' }],
            ['port為數字字串', { url: 'mqtt://127.0.0.1', port: '12345' }, { port: 12345, host: '127.0.0.1' }],
            ['token為空字串', { url: 'mqtt://127.0.0.1', port: 12345, token: '' }, { port: 12345, host: '127.0.0.1' }],
            ['token為undefined(視同未給, 不拒絕)', { url: 'mqtt://127.0.0.1', port: 12345, token: undefined }, { port: 12345, host: '127.0.0.1' }],
            ['token為null(視同未給, 不拒絕)', { url: 'mqtt://127.0.0.1', port: 12345, token: null }, { port: 12345, host: '127.0.0.1' }],
        ]
        for (let [label, opt, expect] of cases) {
            for (let [name, make] of [['WPubsubClient', () => new WPubsubClient(opt)], ['WPubsubClientComu', () => new WPubsubClientComu('svc-opt', [], opt)]]) {
                let spy = spyConnect(deadPort)
                let wpc = null
                try {
                    wpc = make()
                    await Promise.race([wpc.clear(), sleepGuard(3000)])
                }
                finally {
                    spy.restore()
                }
                assert.strict.deepStrictEqual(spy.calls[0], expect, `${name} opt=${label}`)
            }
        }
    })

    it('R-OPT-03d: client之timeReconnect超過計時器上限(2147483647)時取預設2000, 不退化為1ms之重連迴圈', async function() {
        let overflow = []
        let onWarning = (w) => {
            if (w.name === 'TimeoutOverflowWarning') {
                overflow.push(w.message)
            }
        }
        process.on('warning', onWarning)
        let spyC = spyMethod(mqtt.MqttClient.prototype, 'connect', (self) => self.options.reconnectPeriod)
        let wpc = null
        try {
            wpc = new WPubsubClient({ url: 'mqtt://127.0.0.1', port: await getFreePort(), timeReconnect: 3000000000 })
            wpc.on('error', () => {})
            assert.strict.equal(spyC.calls[0], 2000, '傳給mqtt之reconnectPeriod須為預設2000')
            await waitEvent(wpc, 'reconnect', { ms: 20000 })
            await new Promise((resolve) => setImmediate(resolve))
            assert.ok(overflow.length === 0, `不得有計時器溢位警告, 實得: ${overflow[0]}`)
        }
        finally {
            spyC.restore()
            process.off('warning', onWarning)
            if (wpc) {
                await Promise.race([wpc.clear(), sleepGuard(3000)])
            }
        }
    })

    it('T-COMU-SVC-01a: WPubsubClientComu之serviceName以wpubsub/開頭即拒絕建構(提供者與僅調用者同規則), 不連線', async function() {
        let m = 'invalid serviceName: must be a string not starting with wpubsub/'
        let cases = [
            ['提供者 wpubsub/x', 'wpubsub/x', ['f']],
            ['提供者 wpubsub/res/v', 'wpubsub/res/v', ['f']],
            ['僅調用 wpubsub/', 'wpubsub/', []],
        ]
        for (let [label, name, funcs] of cases) {
            await expectClientRejected(() => new WPubsubClientComu(name, funcs, { url: 'mqtt://127.0.0.1', port, token: 'tk', clientId: 'opt-svc01' }), m, label)
        }
    })

    it('R-COMU-02: funcs為空(或無效)時不呼叫subscribe, 不印出雜訊, 仍可調用他人服務', async function() {
        let srv = await startServer({ port, storage: newStorage(), tokens: ['tk'] })
        let svc = null
        let reqs = []
        try {
            svc = new WPubsubClientComu('svc-empty', ['calc'], { port, token: 'tk', clientId: 'opt-svc', timeReconnect: 300 })
            svc.on('procFun', ({ input, pm }) => pm.resolve(input.p1 + input.p2))
            await waitEvent(svc, 'connect')
            await waitServerSubscribed(srv, 'opt-svc', 'svc-empty:calc')

            let funcsCases = [
                ['空陣列', []],
                ['單一空字串', ['']],
                ['未給', undefined],
                ['字串', 'calc'],
            ]
            for (let [i, [label, funcs]] of funcsCases.entries()) {
                let clientId = `opt-req-${i}`
                let log = captureLog()
                let spySub = spyMethod(mqtt.MqttClient.prototype, 'subscribe', (self, args) => args[0])
                let wpc = null
                try {
                    wpc = new WPubsubClientComu('svc-req', funcs, { port, token: 'tk', clientId, timeReconnect: 300 })
                    reqs.push(wpc)
                    await waitEvent(wpc, 'connect')
                    //以一次往返為同步點: funcs所引發之subscribe若有發出, 其回呼(setImmediate)必早於本SUBACK
                    await wpc.subscribe('probe/sync', 1)
                }
                finally {
                    spySub.restore()
                    log.restore()
                }
                assert.strict.deepStrictEqual(spySub.calls, ['probe/sync'], `funcs=${label}: 只有探針之訂閱, 不得呼叫subscribe([])`)
                assert.ok(!log.texts.some((s) => s.includes('subscribe topic[')), `funcs=${label}: 不得有訂閱失敗之輸出, 實得: ${log.texts.join(' | ')}`)
                await waitServerSubscribed(srv, clientId, 'probe/sync')
                let subs = srv.events.filter((e) => e.type === 'subscribe' && e.clientId === clientId).map((e) => e.subscriptions.map((s) => s.topic))
                assert.strict.deepStrictEqual(subs, [['probe/sync']], `funcs=${label}`)

                let r = await wpc.reqServiceFunc('svc-empty', 'calc', { p1: 2, p2: 3 })
                assert.strict.deepStrictEqual(r, 5, `funcs=${label}`)
            }
        }
        finally {
            for (let c of reqs) {
                await c.clear()
            }
            if (svc) {
                await svc.clear()
            }
            await srv.wps.clear()
        }
    })

    it('R-COMU-03: 服務端以任意值(含形似{ reason: \'cancelled\' }者)reject時, 調用端原樣收到該值而非懸置', async function() {
        let srv = await startServer({ port, storage: newStorage(), tokens: ['tk'] })
        let svc = null
        let req = null
        try {
            svc = new WPubsubClientComu('svc-rej', ['f'], { port, token: 'tk', clientId: 'opt-rej-svc', timeReconnect: 300 })
            let values = [{ reason: 'cancelled', code: 7 }, 'plain-error', 0, null]
            svc.on('procFun', ({ input, pm }) => pm.reject(values[input.i]))
            await waitEvent(svc, 'connect')
            await waitServerSubscribed(srv, 'opt-rej-svc', 'svc-rej:f')
            req = new WPubsubClientComu('svc-rej-req', [], { port, token: 'tk', clientId: 'opt-rej-req', timeReconnect: 300 })
            await waitEvent(req, 'connect')

            for (let [i, v] of values.entries()) {
                let timer = null
                let guard = new Promise((resolve, reject) => {
                    timer = setTimeout(() => reject(new Error(`reqServiceFunc未返回(第${i}案)`)), 10000)
                })
                let r = null
                try {
                    await Promise.race([req.reqServiceFunc('svc-rej', 'f', { i }), guard])
                    assert.fail(`第${i}案: 應reject`)
                }
                catch (e) {
                    r = e
                }
                finally {
                    clearTimeout(timer)
                }
                assert.strict.deepStrictEqual(r, v, `第${i}案`)
            }
        }
        finally {
            for (let c of [req, svc]) {
                if (c) {
                    await c.clear()
                }
            }
            await srv.wps.clear()
        }
    })

    it('R-LOG-01: console之輸出不含連線憑證(token): 訂閱失敗、無效訊息與連線被拒之路徑', async function() {
        let token = 'SECRET-token-ps894'
        let srv = await startServer({ port, storage: newStorage(), tokens: [token] })
        let clients = []
        let log = captureLog()
        try {
            //訂閱失敗(topic不合法): 走procSubscribe之catch
            let bad = new WPubsubClientComu('svc-log', ['a/#/b'], { port, token, clientId: 'opt-log-bad', timeReconnect: 300 })
            clients.push(bad)
            await log.waitText('subscribe topic[svc-log:a/#/b] catch')

            //無效訊息: 走procInput與procOutput之catch
            let svc = new WPubsubClientComu('svc-log', ['calc'], { port, token, clientId: 'opt-log-svc', timeReconnect: 300 })
            clients.push(svc)
            await waitEvent(svc, 'connect')
            await waitServerSubscribed(srv, 'opt-log-svc', 'svc-log:calc')
            let pub = await startClientConnected({ port, token, clientId: 'opt-log-pub', timeReconnect: 300 })
            clients.push(pub.wpc)
            await pub.wpc.publish('svc-log:calc', { func: 'calc', id: 'x1', mode: 'bogus' }, 1)
            await log.waitText('invalid mode')
            //服務端之procInput記錄(請求topic上之訊息只交procInput, 收件topic上者才交procOutput); 每則訊息恰為invalid mode, 不得附帶或改寫線上之值
            let modeTexts = log.texts.filter((s) => s.includes('invalid mode'))
            //captureLog以util.inspect記錄錯誤, 開頭為'[Error: <訊息>]'或'Error: <訊息>\n'
            assert.ok(modeTexts.every((s) => /^\[?Error: invalid mode(\]|\n)/.test(s)), `訊息須恰為invalid mode: ${modeTexts.join(' | ')}`)
            assert.ok(!log.texts.some((s) => s.toLowerCase().includes('bogus')), '無效mode之訊息不得回顯值')

            //連線被拒: 錯誤由error事件交給使用端
            let ng = startClient({ port, token: `${token}-wrong`, clientId: 'opt-log-ng', timeReconnect: 300 })
            clients.push(ng.wpc)
            await waitEvent(ng.wpc, 'close', { ms: 10000 })
        }
        finally {
            //收尾期間之輸出亦須納入檢查, 故清除完成後才還原console
            for (let c of clients) {
                await c.clear()
            }
            await srv.wps.clear()
            log.restore()
        }
        assert.ok(log.texts.length > 0, '前提: 須有console輸出')
        assert.ok(!log.texts.some((s) => s.includes('SECRET-token')), 'console輸出不得含token')
    })

})
