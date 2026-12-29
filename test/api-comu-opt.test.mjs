import assert from 'assert/strict'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    guardPm,
    expectReject,
    spyMqttConnect,
    getTmpDir,
    cleanDir,
    waitEvent,
    waitServerSubscribed,
    startServer
} from './tools/pubsubTestHelper.mjs'
import { getFreePort } from './tools/childCommon.mjs'


//整合測試(本機起broker與client, 不連外): WPubsubClientComu之opt於入口各鍵只讀一次, 本層與其內之WPubsubClient用同一份
//對應規則帳本R-OPT-02; 埠以listen(0)取得之空埠, 只綁127.0.0.1
describe('api-comu-opt', function() {

    this.timeout(60000)

    let host = '127.0.0.1'
    let url = 'mqtt://127.0.0.1'
    let token = 'token-for-comu-opt'
    let dir = getTmpDir('api-comu-opt')
    let port = null
    let srv = null
    let closers = []

    //genOpt, 各鍵皆為存取器之opt: 第n次讀取某鍵得kp[鍵][n-1](用盡後沿用最末者; 為函數throwIt者拋錯); reads為各鍵之讀取次數
    let throwIt = () => {
        throw new Error('unreadable')
    }
    let genOpt = (kp, enumerable = true) => {
        let reads = {}
        let opt = {}
        for (let k of Object.keys(kp)) {
            reads[k] = 0
            Object.defineProperty(opt, k, {
                enumerable,
                get: () => {
                    let v = kp[k][Math.min(reads[k], kp[k].length - 1)]
                    reads[k]++
                    return v === throwIt ? throwIt() : v
                },
            })
        }
        return { opt, reads }
    }

    let track = (c) => {
        closers.push(() => guardPm(c.clear(), 10000, 'client之clear'))
        return c
    }

    before(async function() {
        cleanDir(dir)
        port = await getFreePort()
        srv = await startServer({ port, host, storage: `${dir}/db`, tokens: [token] })
    })

    after(async function() {
        if (srv) {
            await guardPm(srv.wps.clear(), 10000, 'server之clear')
        }
        cleanDir(dir)
    })

    afterEach(async function() {
        for (let f of closers.splice(0).reverse()) {
            await f()
        }
    })

    for (let enumerable of [true, false]) {
        it(`T-COPT-01[存取器${enumerable ? '可列舉' : '不可列舉'}]: 全部宣告之鍵各只讀一次, 皆以第一次之值運作`, async function() {
            getOptReader.resetWarned()
            let logs = []
            let id = `copt-01-${enumerable}`
            let { opt, reads } = genOpt({
                url: [url, 'mqtt://localhost.invalid'],
                port: [port, 1],
                token: [token, 'wrong'],
                clientId: [id, 'other'],
                timeReconnect: [100, 60000],
                maxMessageBytes: [2000, 1],
                timeout: [5000, 1],
                debug: [true, false],
                funLog: [(...args) => logs.push(args), 5],
                handleMessage: [undefined, () => {}],
            }, enumerable)
            let c = track(new WPubsubClientComu('copt-svc', ['f'], opt))
            assert.deepStrictEqual(reads, { url: 1, port: 1, token: 1, clientId: 1, timeReconnect: 1, maxMessageBytes: 1, timeout: 1, debug: 1, funLog: 1, handleMessage: 1 })
            c.on('procFun', ({ input, pm }) => pm.resolve(input))
            await waitServerSubscribed(srv, id, 'copt-svc:f')
            assert.strictEqual(await guardPm(c.reqServiceFunc('copt-svc', 'f', 'x'), 10000, '請求'), 'x')
            assert.deepStrictEqual(logs, [])
        })
    }

    it('T-COPT-02: 連線所用之token與遮罩拒絕值所用者為同一份: 每次讀取得不同值時, 拒絕值內不含連線所用之token', async function() {
        let { opt } = genOpt({ url: [url], port: [port], token: [token, 'another-token'], clientId: ['copt-02'], timeReconnect: [100] })
        let c = track(new WPubsubClientComu('copt-svc2', ['f'], opt))
        c.on('procFun', ({ pm }) => pm.reject(new Error(`bad ${token} end`)))
        await waitServerSubscribed(srv, 'copt-02', 'copt-svc2:f')
        assert.deepStrictEqual(await expectReject(c.reqServiceFunc('copt-svc2', 'f', 1), 10000, '請求'), { name: 'Error', message: 'bad *** end' })
    })

    it('T-COPT-03: 讀取拋錯之鍵依該鍵之規則處置: 嚴格之鍵(含第二次才讀得出者)拒絕建構且不連線, 一般之鍵改用預設並於debug時警告', async function() {
        let spy = spyMqttConnect()
        try {
            for (let [k, msg] of [
                ['url', 'invalid opt.url: must be a non-empty string'],
                ['port', 'invalid opt.port: must be an integer from 1 to 65535'],
                ['token', 'invalid opt.token: must be a string of at most 65535 bytes'],
                ['clientId', 'invalid opt.clientId: must be a non-empty string without +, # or / of at most 65523 bytes'],
                ['maxMessageBytes', 'invalid opt.maxMessageBytes: must be an integer from 1 to 2147483647'],
                ['handleMessage', 'invalid opt.handleMessage: must not be given to WPubsubClientComu'],
            ]) {
                let { opt } = genOpt({ url: [url], port: [port], token: [token], [k]: [throwIt, { url, port, token, clientId: 'x' }[k]] })
                assert.throws(() => new WPubsubClientComu('s', [], opt), { message: msg }, k)
            }
            assert.strictEqual(spy.calls, 0)
        }
        finally {
            spy.restore()
        }
        getOptReader.resetWarned()
        let logs = []
        let { opt } = genOpt({ url: [url], port: [port], token: [token], timeReconnect: [throwIt, 100], timeout: [throwIt, 1], debug: [true], funLog: [(...args) => logs.push(args)] })
        let c = track(new WPubsubClientComu('s', [], opt))
        await waitEvent(c, 'connect')
        assert.deepStrictEqual(logs.map(([msg]) => msg.replace(/^\[[^\]]*\] /, '').replace(/:.*$/, '')).sort(), ['invalid opt.timeReconnect', 'invalid opt.timeout'])
    })

    it('T-COPT-04: opt本身給了而非一般物件者拒絕建構(訊息同WPubsubClient), 不連線', async function() {
        let spy = spyMqttConnect()
        try {
            for (let bad of [[], 1, 'x', true, () => {}, new Map(), new (class A {})(), Object.create({ token })]) {
                assert.throws(() => new WPubsubClientComu('s', [], bad), { message: 'invalid opt: must be a readable object' })
            }
            assert.strictEqual(spy.calls, 0)
        }
        finally {
            spy.restore()
        }
    })

})
