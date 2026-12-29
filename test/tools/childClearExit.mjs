import dns from 'dns'
import net from 'net'
import WPubsubClient from '../../src/WPubsubClient.mjs'
import WPubsubClientComu from '../../src/WPubsubClientComu.mjs'
import WPubsubServer from '../../src/WPubsubServer.mjs'
import { startServer, waitEvent, waitServerSubscribed } from './pubsubTestHelper.mjs'
import { bindLoopback, getFreePort, settle } from './childCommon.mjs'


//childClearExit, 供api-clear-waiters.test.mjs以子行程執行: 一情境內建立用戶端(或伺服端)並呼叫clear()後, 不呼叫process.exit, 讓行程依事件迴圈自然結束,
//由父行程量測自RESULT行起至行程結束之時間(clear()之後不得有未清之計時器或監聽拖住行程); 最後於stdout印一行RESULT <json>
//用法: node childClearExit.mjs <scene> <dir>
//背景: 離線期間呼叫subscribe、unsubscribe、publish之等待上線計時器(約201秒)於clear()後未清除, 使行程多活約201秒

let scene = process.argv[2]
let dir = process.argv[3]
let url = 'mqtt://127.0.0.1'

let delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

//console.log之輸出改為記錄(不印出), 供父行程斷言clear()不產生訂閱失敗之記錄
let logs = []
console.log = (...args) => {
    logs.push(args.map((v) => String(v)).join(' '))
}

//本檔建立之net.Server只綁127.0.0.1(測試不連外)
bindLoopback()

let obs = { scene, clearMs: null, calls: null, post: null, extra: null, logs }

//timed, 量測pm了結所需之毫秒數(逾時記pending, 僅防懸置)
let timed = async(pm) => {
    let t = Date.now()
    let r = await settle(pm, 3000)
    return { ms: Date.now() - t, ...r }
}

//track, 將{ 名稱: pm }立即掛上處理(不留未處理之拒絕)並收為{ 名稱: { ok } | { err } | { pending } }之Promise(逾時記pending, 僅防懸置)
let track = (kp) => {
    let o = {}
    for (let [k, pm] of Object.entries(kp)) {
        o[k] = settle(pm, 3000)
    }
    return o
}

//settleAll, 等待track之結果
let settleAll = async(kp) => {
    let o = {}
    for (let [k, pm] of Object.entries(kp)) {
        o[k] = await pm
    }
    return o
}

let scenes = {

    //離線(連不上)之用戶端: 三種操作各有一個等待上線者, clear()後再呼叫一次
    'client-offline': async() => {
        let port = await getFreePort()
        let wpc = new WPubsubClient({ url, port, clientId: 'cw-off', timeReconnect: 100 })
        wpc.on('error', () => {})
        let calls = track({
            subscribe: wpc.subscribe('cw/t', 1),
            unsubscribe: wpc.unsubscribe('cw/t'),
            publish: wpc.publish('cw/t', 'm', 1),
        })
        await delay(300)
        obs.clearMs = (await timed(wpc.clear())).ms
        obs.calls = await settleAll(calls)
        obs.post = await settle(wpc.subscribe('cw/post', 1), 3000)
    },

    //曾上線而後broker關閉(離線): 有等待上線之發布, clear()
    'client-broker-down': async() => {
        let port = await getFreePort()
        let srv = await startServer({ port, host: '127.0.0.1', storage: `${dir}/db` })
        let wpc = new WPubsubClient({ url, port, clientId: 'cw-down', timeReconnect: 100 })
        wpc.on('error', () => {})
        await waitEvent(wpc, 'connect')
        let pmClose = waitEvent(wpc, 'close')
        await srv.wps.clear()
        await pmClose
        let calls = track({
            publish: wpc.publish('cw/t', 'm', 1),
        })
        await delay(300)
        obs.clearMs = (await timed(wpc.clear())).ms
        obs.calls = await settleAll(calls)
    },

    //離線之服務調用用戶端(有funcs): 請求中, clear()
    'comu-offline': async() => {
        let port = await getFreePort()
        let wpc = new WPubsubClientComu('svc-cw', ['f1', 'f2'], { url, port, clientId: 'cw-comu-off', timeReconnect: 100 })
        wpc.on('error', () => {})
        let calls = track({
            req: wpc.reqServiceFunc('svc-other', 'f', { a: 1 }),
        })
        await delay(300)
        obs.clearMs = (await timed(wpc.clear())).ms
        obs.calls = await settleAll(calls)
    },

    //已連線之服務調用用戶端: 無提供者之請求(預設逾時300000毫秒)進行中, clear()
    'comu-online': async() => {
        let port = await getFreePort()
        let srv = await startServer({ port, host: '127.0.0.1', storage: `${dir}/db` })
        let wpc = new WPubsubClientComu('svc-cw', ['f1'], { url, port, clientId: 'cw-comu-on', timeReconnect: 100 })
        await waitEvent(wpc, 'connect')
        let calls = track({
            req: wpc.reqServiceFunc('svc-none', 'f', { a: 1 }),
        })
        await delay(300)
        obs.clearMs = (await timed(wpc.clear())).ms
        obs.calls = await settleAll(calls)
        await srv.wps.clear()
    },

    //提供服務者: 收到請求而監聽器不回覆(等待上限為預設300000毫秒), clear()
    'comu-provider': async() => {
        let port = await getFreePort()
        let srv = await startServer({ port, host: '127.0.0.1', storage: `${dir}/db` })
        let svc = new WPubsubClientComu('svc-cw', ['f1'], { url, port, clientId: 'cw-prov', timeReconnect: 100 })
        let received = 0
        let pmReceived = new Promise((resolve) => {
            svc.on('procFun', () => {
                received++
                resolve()
            })
        })
        await waitServerSubscribed(srv, 'cw-prov', 'svc-cw:f1')
        let req = new WPubsubClientComu('svc-cw-req', [], { url, port, clientId: 'cw-prov-req', timeReconnect: 100 })
        let calls = track({
            req: req.reqServiceFunc('svc-cw', 'f1', { a: 1 }),
        })
        await pmReceived
        await delay(50)
        obs.extra = { received }
        obs.clearMs = (await timed(svc.clear())).ms
        await req.clear()
        obs.calls = await settleAll(calls)
        await srv.wps.clear()
    },

    //埠已被占用而啟動失敗之伺服端: clear()
    'server-port-busy': async() => {
        let blocker = net.createServer()
        await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve))
        let port = blocker.address().port
        let wps = new WPubsubServer({ port, host: '127.0.0.1', storage: `${dir}/db` })
        let pmErr = waitEvent(wps, 'server-error')
        let [err] = await pmErr
        obs.extra = { code: err.code }
        obs.clearMs = (await timed(wps.clear())).ms
        await new Promise((resolve) => blocker.close(resolve))
    },

    //監聽前之位址解析較慢(以替身延後, 不連外)之伺服端: 解析未完成時clear()
    'server-slow-lookup': async() => {
        let port = await getFreePort()
        dns.lookup = (hostname, options, callback) => {
            //options.all為true者之結果須為陣列, 給單一位址會使其改聽全部介面
            let bAll = options !== null && typeof options === 'object' && options.all === true
            setTimeout(() => (bAll ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4)), 500)
        }
        let events = []
        let wps = new WPubsubServer({ port, host: 'slow-host', storage: `${dir}/db`, tokens: ['t'] })
        wps.on('server-listen', () => events.push('server-listen'))
        wps.on('server-error', () => events.push('server-error'))
        obs.clearMs = (await timed(wps.clear())).ms
        let connected = await new Promise((resolve) => {
            let s = net.connect(port, '127.0.0.1')
            s.once('connect', () => {
                s.destroy()
                resolve(true)
            })
            s.once('error', () => resolve(false))
        })
        obs.extra = { connected, events }
    },

}

await scenes[scene]()
obs.logs = logs

//不呼叫process.exit: 其後行程是否自然結束由父行程量測
process.stdout.write(`RESULT ${JSON.stringify(obs)}\n`)
