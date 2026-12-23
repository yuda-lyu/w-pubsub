import assert from 'assert'
import net from 'net'
import path from 'path'
import { execFile } from 'child_process'
import { fileURLToPath } from 'url'
import WPubsubClient from '../src/WPubsubClient.mjs'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    getTmpDir,
    cleanDir,
    waitEvent,
    waitServerSubscribed,
    startServer
} from './tools/pubsubTestHelper.mjs'


//對應規則帳本R-EVENT-01~05: 事件監聽器拋錯(同步拋錯或回傳之Promise被reject)之隔離
//R-EVENT-01、02以子行程在Node預設行為下驗每個派發站點(第一個監聽器拋錯, 第二個照收, 行程不結束, 其後之訊息照常收到);
//R-EVENT-03~05於本行程驗通報去向與回覆型(procFun)之語意
describe('api-listener-isolation', function() {

    this.timeout(120000)

    let port = 8775 //各測試檔須使用不同port
    let dir = getTmpDir('api-listener-isolation')
    let url = 'mqtt://127.0.0.1'
    let child = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'tools', 'childListenerThrow.mjs')

    let srv = null
    let nId = 0
    let nextId = (p) => `${p}-${++nId}`

    //未處理之拒絕(R-EVENT-03d、05c斷言不得有)
    let unhandled = []
    let onUnhandled = (reason) => {
        unhandled.push(reason)
    }

    //forceLocalListen, 令本檔建立之net.Server只綁127.0.0.1(測試不連外)
    let restoreListen = null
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

    //flush, 讓微任務與setImmediate回調先執行
    let flush = async() => {
        await new Promise((resolve) => setImmediate(resolve))
        await new Promise((resolve) => setImmediate(resolve))
    }

    //captureError, 暫時攔截console.error並記錄引數(監聽器出錯之診斷出口寫console.error)
    let captureError = () => {
        let calls = []
        let orig = console.error
        console.error = (...args) => {
            calls.push(args)
        }
        return {
            calls,
            restore: () => {
                console.error = orig
            }
        }
    }

    //runScene, 以子行程執行情境; 回傳{ code, result, stderr }
    let runScene = (scene, opt = {}) => {
        let qos = opt.qos === undefined ? 1 : opt.qos
        let trap = opt.trap ? '1' : '0'
        let dirScene = `${dir}/${scene}-${qos}-${trap}`
        return new Promise((resolve) => {
            execFile(process.execPath, [child, scene, dirScene, String(qos), trap], { windowsHide: true, timeout: 80000 }, (err, stdout, stderr) => {
                let line = String(stdout).split('\n').find((s) => s.startsWith('RESULT '))
                resolve({
                    code: err ? err.code : 0,
                    result: line ? JSON.parse(line.slice(7)) : null,
                    stderr: String(stderr),
                })
            })
        })
    }

    //expectScene, 情境之共同斷言: 行程正常結束(未因監聽器拋錯而結束), 無uncaughtException與unhandledRejection(有全域攔截時亦同),
    //第一個監聽器確有拋錯, 診斷輸出只含固定詞彙label(不含拋出值之訊息)
    let expectScene = (r, side, desc) => {
        assert.ok(r.code === 0, `${desc}: 子行程須正常結束, code=${r.code}, stderr=${r.stderr.slice(0, 1500)}`)
        assert.ok(r.result, `${desc}: 須印出RESULT, stderr=${r.stderr.slice(0, 1500)}`)
        let o = r.result
        assert.strict.deepStrictEqual(o.uncaught, [], `${desc}: 不得有uncaughtException`)
        assert.strict.deepStrictEqual(o.unhandled, [], `${desc}: 不得有unhandledRejection`)
        assert.strict.deepStrictEqual(o.notes.sceneError, undefined, `${desc}: 情境不得出錯`)
        assert.strict.deepStrictEqual(o.notes.timeoutSecond, undefined, `${desc}: 第二個監聽器須照收`)
        assert.ok(o.first >= 1, `${desc}: 第一個監聽器須有被呼叫`)
        if (side) {
            assert.ok(r.stderr.includes(`[wsemi w-pubsub ${side}] listener threw`), `${desc}: 須經診斷出口通報, stderr=${r.stderr.slice(0, 1500)}`)
            assert.ok(!r.stderr.includes('boom-'), `${desc}: 診斷出口不得輸出拋出值之訊息`)
        }
        return o
    }

    before(async function() {
        cleanDir(dir)
        process.on('unhandledRejection', onUnhandled)
        restoreListen = forceLocalListen()
        srv = await startServer({ port, storage: `${dir}/db-main` })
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

    //---- R-EVENT-01: 伺服端各派發站點 ----

    it('R-EVENT-01a: server-listen之監聽器拋錯, 其後之監聽器照收, 行程不結束, 收發照常', async function() {
        let o = expectScene(await runScene('server-listen'), 'WPubsubServer', 'server-listen')
        assert.strict.deepStrictEqual(o.second, [true])
        assert.strict.deepStrictEqual(o.after, ['ok'])
    })

    //使用端有全域攔截時行程不結束, 修前之後果是該連線不再完成, 故兩種情境皆驗
    for (let trap of [false, true]) {
        it(`R-EVENT-01b${trap ? '-trap' : ''}: client-in之監聽器拋錯, 該連線照常完成(含client-error監聽仍有掛上), 行程不結束${trap ? '(使用端有全域攔截)' : ''}`, async function() {
            let o = expectScene(await runScene('server-client-in', { trap }), 'WPubsubServer', 'client-in')
            assert.strict.deepStrictEqual(o.second.slice().sort(), ['raw-in', 'rt-pub', 'rt-sub'])
            assert.strict.deepStrictEqual(o.notes.clientError, 'raw-in', '該連線之client-error監聽須有掛上')
            assert.strict.deepStrictEqual(o.after, ['ok'])
        })
    }

    it('R-EVENT-01c: client-error之監聽器拋錯, 其後之監聽器照收, 行程不結束, 收發照常', async function() {
        let o = expectScene(await runScene('server-client-error'), 'WPubsubServer', 'client-error')
        assert.strict.deepStrictEqual(o.second, [['raw-err', true]], '其後之監聽器收到clientId與原錯誤物件')
        assert.strict.deepStrictEqual(o.after, ['ok'])
    })

    it('R-EVENT-01d: subscribe之監聽器拋錯, 其後之監聽器照收, 行程不結束, 收發照常', async function() {
        let o = expectScene(await runScene('server-subscribe'), 'WPubsubServer', 'subscribe')
        assert.strict.deepStrictEqual(o.second, ['rt-sub:rt/t'])
        assert.strict.deepStrictEqual(o.after, ['ok'])
    })

    it('R-EVENT-01e: publish之監聽器每次皆拋錯, 其後之監聽器照收3則, 訂閱端照常收到3則', async function() {
        let o = expectScene(await runScene('server-publish'), 'WPubsubServer', 'publish')
        assert.strict.deepStrictEqual(o.first, 3)
        //連續發布之QoS1訊息送達先後不保證(R-BROKER-05), 比對內容與次數
        assert.strict.deepStrictEqual(o.second.slice().sort(), [1, 2, 3])
        assert.strict.deepStrictEqual(o.after.slice().sort(), [1, 2, 3])
    })

    it('R-EVENT-01f: client-out之監聽器拋錯, 其後之監聽器照收, 行程不結束, 收發照常', async function() {
        let o = expectScene(await runScene('server-client-out'), 'WPubsubServer', 'client-out')
        assert.ok(o.second.includes('o-1'), `second=${JSON.stringify(o.second)}`)
        assert.strict.deepStrictEqual(o.after, ['ok'])
    })

    it('R-EVENT-01g: broker之error轉發(broker-error)之監聽器拋錯, 其後之監聽器照收, 行程不結束, 收發照常', async function() {
        let o = expectScene(await runScene('server-broker-error'), 'WPubsubServer', 'broker-error')
        assert.strict.deepStrictEqual(o.second, ['persist-down'])
        assert.strict.deepStrictEqual(o.after, ['ok'])
    })

    it('R-EVENT-01h: server-error之監聽器拋錯, 其後之監聽器照收, 行程不結束, 收發照常', async function() {
        let o = expectScene(await runScene('server-server-error'), 'WPubsubServer', 'server-error')
        assert.strict.deepStrictEqual(o.second, ['EADDRINUSE'])
        assert.strict.deepStrictEqual(o.after, ['ok'])
    })

    for (let trap of [false, true]) {
        it(`R-EVENT-01i${trap ? '-trap' : ''}: broker啟動失敗之broker-error監聽器拋錯, 連線仍被關閉(不停在暫停狀態), clear可結束, 行程不結束${trap ? '(使用端有全域攔截)' : ''}`, async function() {
            let o = expectScene(await runScene('server-start-fail', { trap }), 'WPubsubServer', 'start-fail')
            assert.strict.deepStrictEqual(o.second, [true], '其後之監聽器收到啟動失敗之錯誤物件')
            assert.strict.deepStrictEqual(o.notes.socket, 'closed', 'broker啟動失敗之server須銷毀連入之socket')
            assert.strict.deepStrictEqual(o.notes.clear, 'ok')
            assert.strict.deepStrictEqual(o.notes.afterClear, 'refused', 'clear之後該server不得仍在監聽')
            assert.strict.deepStrictEqual(o.after, ['ok'])
        })
    }

    //---- R-EVENT-02: 用戶端各派發站點 ----

    it('R-EVENT-02a: connect之監聽器拋錯, 其後之監聽器照收, 行程不結束, 同一client照常收發', async function() {
        let o = expectScene(await runScene('client-connect'), 'WPubsubClient', 'connect')
        assert.strict.deepStrictEqual(o.second, ['connect'])
        assert.strict.deepStrictEqual(o.after, ['ok'])
    })

    it('R-EVENT-02b: reconnect之監聽器每次皆拋錯, 重連照常持續, 之後連上並照常收發', async function() {
        let o = expectScene(await runScene('client-reconnect'), 'WPubsubClient', 'reconnect')
        assert.ok(o.second.length >= 2, `second=${o.second.length}`)
        assert.strict.deepStrictEqual(o.after, ['ok'])
    })

    it('R-EVENT-02c: offline之監聽器拋錯, 其後之監聽器照收, 之後連上並照常收發', async function() {
        let o = expectScene(await runScene('client-offline'), 'WPubsubClient', 'offline')
        assert.ok(o.second.length >= 1, `second=${o.second.length}`)
        assert.strict.deepStrictEqual(o.after, ['ok'])
    })

    it('R-EVENT-02d: close之監聽器拋錯, 其後之監聽器照收, 之後連上並照常收發', async function() {
        let o = expectScene(await runScene('client-close'), 'WPubsubClient', 'close')
        assert.ok(o.second.length >= 1, `second=${o.second.length}`)
        assert.strict.deepStrictEqual(o.after, ['ok'])
    })

    it('R-EVENT-02e: error之監聽器拋錯, 其後之監聽器收到原錯誤, 行程不結束, 之後連上並照常收發', async function() {
        let o = expectScene(await runScene('client-error'), 'WPubsubClient', 'error')
        assert.strict.deepStrictEqual(o.second[0], 'ECONNREFUSED')
        assert.strict.deepStrictEqual(o.after, ['ok'])
    })

    it('R-EVENT-02f: end之監聽器拋錯, 其後之監聽器照收, clear()照常完成, 行程不結束', async function() {
        let o = expectScene(await runScene('client-end'), 'WPubsubClient', 'end')
        assert.strict.deepStrictEqual(o.second, ['end'])
        assert.strict.deepStrictEqual(o.notes.cleared, true)
        assert.strict.deepStrictEqual(o.after, ['ok'])
    })

    for (let qos of [0, 1, 2]) {
        for (let trap of [false, true]) {
            it(`R-EVENT-02g-q${qos}${trap ? '-trap' : ''}: message之監聽器每次皆拋錯, QoS ${qos}之3則訊息皆送達其後之監聽器, 行程不結束${trap ? '(使用端有全域攔截)' : ''}`, async function() {
                let o = expectScene(await runScene('client-message', { qos, trap }), 'WPubsubClient', `message q${qos}`)
                assert.strict.deepStrictEqual(o.first, 3)
                assert.strict.deepStrictEqual(o.second, [1, 2, 3]) //每則送達後才發下一則, 先後有因果保證
                assert.strict.deepStrictEqual(o.notes.subQos, [qos], 'server端所見之訂閱QoS')
                assert.strict.deepStrictEqual(o.notes.pubQos, [qos, qos, qos], 'server端所見之發布QoS')
            })
        }
    }

    //---- R-EVENT-03: 用戶端之通報去向 ----

    //startPair, 直接建立client(監聽器之掛載順序由案例決定), 回傳已連線者
    let startPair = async(setup) => {
        let wpc = new WPubsubClient({ url, port, clientId: nextId('ev-cl'), timeReconnect: 300 })
        setup(wpc)
        await waitEvent(wpc, 'connect')
        return wpc
    }

    //sendOne, 訂閱topic後發布一則, 等到最後掛上之message監聽器收到
    let sendOne = async(wpc, topic, msg) => {
        await wpc.subscribe(topic, 1)
        let pm = waitEvent(wpc, 'message', { ms: 8000 })
        await wpc.publish(topic, msg, 1)
        await pm
    }

    it('R-EVENT-03a: 有error監聽者時, 監聽器拋出之值原樣交給error監聽者(非診斷出口), 其後之監聽器照收', async function() {
        let boom = new Error('boom-03a')
        let got = []
        let errs = []
        let wpc = await startPair((c) => {
            c.on('message', () => {
                throw boom
            })
            c.on('message', (m) => got.push(m.message))
            c.on('error', (err) => errs.push(err))
        })
        let cap = captureError()
        try {
            await sendOne(wpc, 'ev/03a', 'x')
        }
        finally {
            cap.restore()
            await wpc.clear()
        }
        assert.strict.deepStrictEqual(got, ['x'])
        assert.strict.deepStrictEqual(errs.length, 1)
        assert.ok(errs[0] === boom, 'error監聽者須收到原拋出值')
        assert.strict.deepStrictEqual(cap.calls, [])
    })

    it('R-EVENT-03b: 無error監聽者時經診斷出口, 只輸出固定label與安全摘要(不含訊息)', async function() {
        let got = []
        let wpc = await startPair((c) => {
            c.on('message', () => {
                throw new Error('token=secret-03b')
            })
            c.on('message', (m) => got.push(m.message))
        })
        let cap = captureError()
        try {
            await sendOne(wpc, 'ev/03b', 'x')
        }
        finally {
            cap.restore()
            await wpc.clear()
        }
        assert.strict.deepStrictEqual(got, ['x'])
        assert.strict.deepStrictEqual(cap.calls, [['[wsemi w-pubsub WPubsubClient] listener threw', { errType: 'Error' }]])
    })

    it('R-EVENT-03c: error監聽器自身拋錯時走診斷出口、不遞迴, 其後之error監聽器照收原拋出值', async function() {
        let boom = new Error('boom-03c')
        let nErr = 0
        let errs = []
        let wpc = await startPair((c) => {
            c.on('message', () => {
                throw boom
            })
            c.on('error', () => {
                nErr++
                throw new TypeError('boom-in-error-listener')
            })
            c.on('error', (err) => errs.push(err))
        })
        let cap = captureError()
        try {
            await sendOne(wpc, 'ev/03c', 'x')
        }
        finally {
            cap.restore()
            await wpc.clear()
        }
        assert.strict.deepStrictEqual(nErr, 1, 'error監聽器只被呼叫一次(不遞迴)')
        assert.strict.deepStrictEqual(errs.length, 1)
        assert.ok(errs[0] === boom)
        assert.strict.deepStrictEqual(cap.calls, [['[wsemi w-pubsub WPubsubClient] listener threw', { errType: 'TypeError' }]])
    })

    it('R-EVENT-03d: async監聽器之拒絕由本套件通報給error監聽者, 不成unhandledRejection, 其後之監聽器照收', async function() {
        let boom = new Error('boom-03d')
        let got = []
        let errs = []
        unhandled.length = 0
        let wpc = await startPair((c) => {
            c.on('message', async() => {
                throw boom
            })
            c.on('message', (m) => got.push(m.message))
            c.on('error', (err) => errs.push(err))
        })
        try {
            await sendOne(wpc, 'ev/03d', 'x')
            await flush()
        }
        finally {
            await wpc.clear()
        }
        assert.strict.deepStrictEqual(got, ['x'])
        assert.strict.deepStrictEqual(errs.length, 1)
        assert.ok(errs[0] === boom)
        assert.strict.deepStrictEqual(unhandled, [])
    })

    it('R-EVENT-03e: 監聽器全部正常時, 呼叫順序、引數、this與once之移除不變, 無任何通報', async function() {
        let calls = []
        let errs = []
        let wpc = await startPair((c) => {
            c.once('message', function(m) {
                calls.push(['a', m, this === c])
            })
            c.on('message', function(m) {
                calls.push(['b', m, this === c])
            })
            c.on('message', (m) => calls.push(['c', m, true]))
            c.on('error', (err) => errs.push(err))
        })
        let cap = captureError()
        try {
            await sendOne(wpc, 'ev/03e', 1)
            await sendOne(wpc, 'ev/03e', 2)
        }
        finally {
            cap.restore()
            await wpc.clear()
        }
        let m1 = { topic: 'ev/03e', message: 1 }
        let m2 = { topic: 'ev/03e', message: 2 }
        assert.strict.deepStrictEqual(calls, [['a', m1, true], ['b', m1, true], ['c', m1, true], ['b', m2, true], ['c', m2, true]])
        assert.strict.deepStrictEqual(errs, [])
        assert.strict.deepStrictEqual(cap.calls, [])
    })

    it('R-EVENT-03f: 非message事件(connect)之async監聽器拒絕且無error監聽者: 經診斷出口(不含訊息), 其後之監聽器照收, 不成unhandledRejection', async function() {
        let got = []
        unhandled.length = 0
        let cap = captureError()
        let wpc = null
        try {
            wpc = await startPair((c) => {
                c.on('connect', async() => {
                    throw new Error('token=secret-03f')
                })
                c.on('connect', () => got.push('connect'))
            })
            await flush()
        }
        finally {
            cap.restore()
            if (wpc) {
                await wpc.clear()
            }
        }
        assert.strict.deepStrictEqual(got, ['connect'])
        assert.strict.deepStrictEqual(cap.calls, [['[wsemi w-pubsub WPubsubClient] listener threw', { errType: 'Error' }]])
        assert.strict.deepStrictEqual(unhandled, [])
    })

    it('R-EVENT-03g: error監聽器為async且拒絕時走診斷出口、不遞迴、不成unhandledRejection, 其後之error監聽器照收原拋出值', async function() {
        let boom = new Error('boom-03g')
        let nErr = 0
        let errs = []
        unhandled.length = 0
        let wpc = await startPair((c) => {
            c.on('message', () => {
                throw boom
            })
            c.on('error', async() => {
                nErr++
                throw new TypeError('boom-in-async-error-listener')
            })
            c.on('error', (err) => errs.push(err))
        })
        let cap = captureError()
        try {
            await sendOne(wpc, 'ev/03g', 'x')
            await flush()
        }
        finally {
            cap.restore()
            await wpc.clear()
        }
        assert.strict.deepStrictEqual(nErr, 1, 'error監聽器只被呼叫一次(不遞迴)')
        assert.strict.deepStrictEqual(errs.length, 1)
        assert.ok(errs[0] === boom)
        assert.strict.deepStrictEqual(cap.calls, [['[wsemi w-pubsub WPubsubClient] listener threw', { errType: 'TypeError' }]])
        assert.strict.deepStrictEqual(unhandled, [])
    })

    //---- R-EVENT-04: 伺服端之通報去向 ----

    //startOwnServer, 另起一台server與一個已連線之client; publishAndWait發布一則並等該server之publish事件(須先掛上受測之監聽器)
    let startOwnServer = async(name) => {
        let portA = await getFreePort()
        let s = await startServer({ port: portA, storage: `${dir}/db-${name}` })
        let wpc = new WPubsubClient({ url, port: portA, clientId: nextId('ev-cl'), timeReconnect: 300 })
        await waitEvent(wpc, 'connect')
        let publishAndWait = async(msg) => {
            let pm = waitEvent(s.wps, 'publish', { ms: 8000 })
            await wpc.publish(`ev/${name}`, msg, 1)
            await pm
            await flush()
        }
        return { s, wpc, publishAndWait }
    }

    it('R-EVENT-04a: 伺服端監聽器拋錯, 無error監聽者時經診斷出口; 有者以{fun:listener,name,msg,args}交給error監聽者', async function() {
        let portA = await getFreePort()
        let s = await startServer({ port: portA, storage: `${dir}/db-04a` })
        let boom = new Error('boom-04a')
        s.wps.on('publish', () => {
            throw boom
        })
        let wpc = await (async() => {
            let c = new WPubsubClient({ url, port: portA, clientId: nextId('ev-cl'), timeReconnect: 300 })
            await waitEvent(c, 'connect')
            return c
        })()
        let cap = captureError()
        let infos = []
        try {
            let pm = waitEvent(s.wps, 'publish', { ms: 8000 })
            await wpc.publish('ev/04a', 'x', 1)
            await pm
            let calls = cap.calls.slice()
            assert.strict.deepStrictEqual(calls, [['[wsemi w-pubsub WPubsubServer] listener threw', { errType: 'Error' }]])
            s.wps.on('error', (info) => infos.push(info))
            let pm2 = waitEvent(s.wps, 'publish', { ms: 8000 })
            await wpc.publish('ev/04a', 'y', 1)
            await pm2
            assert.strict.deepStrictEqual(cap.calls.length, 1, '有error監聽者時不再寫診斷出口')
        }
        finally {
            cap.restore()
            await wpc.clear()
            await s.wps.clear()
        }
        assert.strict.deepStrictEqual(infos.length, 1)
        assert.strict.deepStrictEqual(infos[0].fun, 'listener')
        assert.strict.deepStrictEqual(infos[0].name, 'publish')
        assert.ok(infos[0].msg === boom)
        assert.strict.deepStrictEqual(infos[0].args.slice(1), ['ev/04a', 'y', 1])
    })

    it('R-EVENT-04b: 伺服端async監聽器拒絕: 無error監聽者經診斷出口, 有者交給error監聽者; 其後之監聽器照收, 不成unhandledRejection', async function() {
        let boom = new Error('boom-04b')
        let got = []
        let infos = []
        unhandled.length = 0
        let { s, wpc, publishAndWait } = await startOwnServer('04b')
        s.wps.on('publish', async() => {
            throw boom
        })
        s.wps.on('publish', (clientId, topic, payload) => got.push(payload))
        let cap = captureError()
        try {
            await publishAndWait('x')
            assert.strict.deepStrictEqual(cap.calls, [['[wsemi w-pubsub WPubsubServer] listener threw', { errType: 'Error' }]])
            s.wps.on('error', (info) => infos.push(info))
            await publishAndWait('y')
            assert.strict.deepStrictEqual(cap.calls.length, 1, '有error監聽者時不再寫診斷出口')
        }
        finally {
            cap.restore()
            await wpc.clear()
            await s.wps.clear()
        }
        assert.strict.deepStrictEqual(got, ['x', 'y'])
        assert.strict.deepStrictEqual(infos.length, 1)
        assert.strict.deepStrictEqual(infos[0].name, 'publish')
        assert.ok(infos[0].msg === boom)
        assert.strict.deepStrictEqual(unhandled, [])
    })

    it('R-EVENT-04c: 伺服端error監聽器自身出錯(同步與async)走診斷出口且label註明通報亦出錯, 其後之error監聽器照收, 不遞迴', async function() {
        let boom = new Error('boom-04c')
        let nSync = 0
        let nAsync = 0
        let infos = []
        unhandled.length = 0
        let { s, wpc, publishAndWait } = await startOwnServer('04c')
        s.wps.on('publish', () => {
            throw boom
        })
        s.wps.on('error', () => {
            nSync++
            throw new TypeError('boom-in-error-listener')
        })
        s.wps.on('error', async() => {
            nAsync++
            throw new RangeError('boom-in-async-error-listener')
        })
        s.wps.on('error', (info) => infos.push(info))
        let cap = captureError()
        try {
            await publishAndWait('x')
        }
        finally {
            cap.restore()
            await wpc.clear()
            await s.wps.clear()
        }
        assert.strict.deepStrictEqual([nSync, nAsync], [1, 1])
        assert.strict.deepStrictEqual(infos.length, 1)
        assert.ok(infos[0].msg === boom)
        let label = '[wsemi w-pubsub WPubsubServer] listener threw, and reporting it also threw'
        assert.strict.deepStrictEqual(cap.calls, [
            [label, { errType: 'TypeError', origErrType: 'Error' }],
            [label, { errType: 'RangeError', origErrType: 'Error' }],
        ])
        assert.strict.deepStrictEqual(unhandled, [])
    })

    //---- R-EVENT-05: 服務端procFun(回覆型) ----

    //startService, 建立服務端(等connect與func之server訂閱確認); setup於掛載procFun監聽器
    let startService = async(serviceName, setup) => {
        let clientId = nextId('ev-svc')
        let svc = new WPubsubClientComu(serviceName, ['f'], { url, port, clientId, timeReconnect: 300 })
        setup(svc)
        await waitEvent(svc, 'connect')
        await waitServerSubscribed(srv, clientId, `${serviceName}:f`, 8000)
        return svc
    }

    let startReq = async() => {
        let req = new WPubsubClientComu(nextId('ev-req'), [], { url, port, clientId: nextId('ev-req-cl'), timeReconnect: 300 })
        await waitEvent(req, 'connect')
        return req
    }

    let settle = (pm) => pm.then((v) => ({ ok: v }), (err) => ({ err }))

    it('R-EVENT-05a: procFun監聽器同步拋錯: 遠端收到錯誤回覆, 其後之procFun監聽器不被呼叫, 本端error監聽者收到原拋出值, 其後之請求照常', async function() {
        let boom = new Error('boom-05a')
        let second = []
        let errs = []
        let svc = await startService('svc-05ea', (s) => {
            s.on('procFun', ({ input, pm }) => {
                if (input.k === 'throw') {
                    throw boom
                }
                pm.resolve(`ok:${input.k}`)
            })
            s.on('procFun', ({ input }) => second.push(input.k))
            s.on('error', (err) => errs.push(err))
        })
        let req = await startReq()
        let r1 = null
        let r2 = null
        try {
            r1 = await settle(req.reqServiceFunc('svc-05ea', 'f', { k: 'throw' }, { timeout: 8000 }))
            r2 = await settle(req.reqServiceFunc('svc-05ea', 'f', { k: 'next' }, { timeout: 8000 }))
        }
        finally {
            await req.clear()
            await svc.clear()
        }
        assert.strict.deepStrictEqual(r1, { err: { name: 'Error', message: 'boom-05a' } })
        assert.strict.deepStrictEqual(r2, { ok: 'ok:next' })
        assert.strict.deepStrictEqual(second, ['next'], '同步拋錯即中止其後之procFun監聽器')
        assert.strict.deepStrictEqual(errs.length, 1)
        assert.ok(errs[0] === boom)
    })

    it('R-EVENT-05b: procFun監聽器拋錯而本端無error監聽者時經診斷出口(不含訊息), 遠端照常收到錯誤回覆', async function() {
        let svc = await startService('svc-05eb', (s) => {
            s.on('procFun', () => {
                throw new Error('boom-05b')
            })
        })
        let req = await startReq()
        let cap = captureError()
        let r = null
        try {
            r = await settle(req.reqServiceFunc('svc-05eb', 'f', {}, { timeout: 8000 }))
        }
        finally {
            cap.restore()
            await req.clear()
            await svc.clear()
        }
        assert.strict.deepStrictEqual(r, { err: { name: 'Error', message: 'boom-05b' } })
        assert.strict.deepStrictEqual(cap.calls, [['[wsemi w-pubsub WPubsubClientComu] listener threw', { errType: 'Error' }]])
    })

    it('R-EVENT-05c: procFun之async監聽器拒絕: 遠端收到錯誤回覆(非逾時), 其後之監聽器照呼叫, 不成unhandledRejection', async function() {
        let boom = new Error('boom-05c')
        let second = []
        let errs = []
        unhandled.length = 0
        let svc = await startService('svc-05ec', (s) => {
            s.on('procFun', async() => {
                throw boom
            })
            s.on('procFun', () => second.push('called'))
            s.on('error', (err) => errs.push(err))
        })
        let req = await startReq()
        let r = null
        try {
            r = await settle(req.reqServiceFunc('svc-05ec', 'f', {}, { timeout: 8000 }))
            await flush()
        }
        finally {
            await req.clear()
            await svc.clear()
        }
        assert.strict.deepStrictEqual(r, { err: { name: 'Error', message: 'boom-05c' } })
        assert.strict.deepStrictEqual(second, ['called'])
        assert.strict.deepStrictEqual(errs.length, 1)
        assert.ok(errs[0] === boom)
        assert.strict.deepStrictEqual(unhandled, [])
    })

    it('R-EVENT-05d: procFun監聽器先回覆再拋錯時, 遠端收到先前之回覆, 拋出值仍通報本端', async function() {
        let boom = new Error('boom-05d')
        let errs = []
        let svc = await startService('svc-05ed', (s) => {
            s.on('procFun', ({ pm }) => {
                pm.resolve('first-reply')
                throw boom
            })
            s.on('error', (err) => errs.push(err))
        })
        let req = await startReq()
        let r = null
        try {
            r = await settle(req.reqServiceFunc('svc-05ed', 'f', {}, { timeout: 8000 }))
        }
        finally {
            await req.clear()
            await svc.clear()
        }
        assert.strict.deepStrictEqual(r, { ok: 'first-reply' })
        assert.strict.deepStrictEqual(errs.length, 1)
        assert.ok(errs[0] === boom)
    })

    //原為「不回覆, 由呼叫端逾時」, 依裁定改為立即回覆固定訊息(R-COMU-09; 逾時與clear之案見api-comu-wait.test.mjs)
    it('R-EVENT-05e: 沒有procFun監聽器時, 遠端立即收到固定訊息之錯誤回覆(非逾時), 本端不通報任何錯誤', async function() {
        let errs = []
        let svc = await startService('svc-05ee', (s) => {
            s.on('error', (err) => errs.push(err))
        })
        let req = await startReq()
        let cap = captureError()
        let r = null
        try {
            r = await settle(req.reqServiceFunc('svc-05ee', 'f', {}, { timeout: 8000 }))
        }
        finally {
            cap.restore()
            await req.clear()
            await svc.clear()
        }
        assert.strict.deepStrictEqual(r, { err: 'no procFun listener' })
        assert.strict.deepStrictEqual(errs, [])
        assert.strict.deepStrictEqual(cap.calls, [])
    })

    //通報端自身故障(evEmit所稱「ev已損壞」): 以listenerCount拋錯模擬
    it('R-EVENT-05f: 通報本身拋錯時不外拋: 遠端照常收到錯誤回覆, 診斷出口之label仍帶套件名且不含訊息', async function() {
        let svc = await startService('svc-05ef', (s) => {
            s.on('procFun', () => {
                throw new Error('boom-05f')
            })
        })
        let req = await startReq()
        let count = svc.listenerCount
        svc.listenerCount = () => {
            throw new TypeError('count-broken')
        }
        let cap = captureError()
        let r = null
        try {
            r = await settle(req.reqServiceFunc('svc-05ef', 'f', {}, { timeout: 8000 }))
        }
        finally {
            cap.restore()
            svc.listenerCount = count
            await req.clear()
            await svc.clear()
        }
        assert.strict.deepStrictEqual(r, { err: { name: 'Error', message: 'boom-05f' } })
        assert.strict.deepStrictEqual(cap.calls, [['[wsemi w-pubsub WPubsubClientComu] listener threw, and reporting it also threw', { errType: 'TypeError', origErrType: 'Error' }]])
    })

    it('R-EVENT-05g: procFun之async監聽器拒絕且無error監聽者(Node預設行為): 行程不結束, 遠端收到錯誤回覆, 其後之請求照常', async function() {
        let o = expectScene(await runScene('comu-procfun-async'), 'WPubsubClientComu', 'procfun-async')
        assert.strict.deepStrictEqual(o.notes.reply, { err: { name: 'Error', message: 'boom-async' } })
        assert.strict.deepStrictEqual(o.second, ['boom', 'next'], 'async監聽器拒絕時其後之監聽器照呼叫')
        assert.strict.deepStrictEqual(o.after, 'ok:next')
    })

    it('R-EVENT-05h: async監聽器拒絕前其後之監聽器已回覆者, 遠端收到先到之回覆, 拒絕值仍通報本端', async function() {
        let boom = new Error('boom-05h')
        let errs = []
        unhandled.length = 0
        let svc = await startService('svc-05eh', (s) => {
            s.on('procFun', async() => {
                throw boom
            })
            s.on('procFun', ({ pm }) => pm.resolve('second-reply'))
            s.on('error', (err) => errs.push(err))
        })
        let req = await startReq()
        let r = null
        try {
            r = await settle(req.reqServiceFunc('svc-05eh', 'f', {}, { timeout: 8000 }))
            await flush()
        }
        finally {
            await req.clear()
            await svc.clear()
        }
        assert.strict.deepStrictEqual(r, { ok: 'second-reply' })
        assert.strict.deepStrictEqual(errs.length, 1)
        assert.ok(errs[0] === boom)
        assert.strict.deepStrictEqual(unhandled, [])
    })

})
