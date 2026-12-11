import net from 'net'
import WPubsubClient from '../../src/WPubsubClient.mjs'
import WPubsubClientComu from '../../src/WPubsubClientComu.mjs'
import { guardPm, startServer, waitEvent, waitServerSubscribed } from './pubsubTestHelper.mjs'


//childLongTopic, 供api-topic-limit.test.mjs以子行程執行: 在Node預設行為下(不攔截uncaughtException與unhandledRejection)給超過65535位元組之主題,
//觀察行程是否存活、該呼叫之結果、同一連線其後是否照常、clear是否返回; 最後於stdout印一行RESULT <json>(行程中途崩潰即無此行)
//用法: node childLongTopic.mjs <scene> <dir>

let scene = process.argv[2]
let dir = process.argv[3]
let url = 'mqtt://127.0.0.1'
let long = 'x'.repeat(65536)

let obs = { reply: null, after: null, clear: null }

//本檔建立之net.Server只綁127.0.0.1(測試不連外)
let origListen = net.Server.prototype.listen
net.Server.prototype.listen = function(p, ...args) {
    if (typeof p === 'number' && !args.some((a) => typeof a === 'string')) {
        let cb = args.find((a) => typeof a === 'function')
        return origListen.call(this, p, '127.0.0.1', ...(cb ? [cb] : []))
    }
    return origListen.call(this, p, ...args)
}

let getFreePort = () => {
    return new Promise((resolve, reject) => {
        let s = net.createServer()
        s.once('error', reject)
        s.listen(0, () => {
            let p = s.address().port
            s.close(() => resolve(p))
        })
    })
}

//settle, 呼叫之結果: ok(值)或err(拒絕值之文字); 逾時記pending(僅防懸置, 由父行程斷言)
let settle = (pm, ms = 5000) => {
    return guardPm(pm, ms, 'child').then(
        (v) => ({ ok: v === undefined ? null : v }),
        (e) => (e instanceof Error && e.message.startsWith('GUARD(') ? { pending: true } : { err: String(e && e.message ? e.message : e) })
    )
}

let runClient = async(call) => {
    let port = await getFreePort()
    let srv = await startServer({ port, storage: `${dir}/db` })
    let wpc = new WPubsubClient({ url, port, clientId: `child-${scene}`, timeReconnect: 200 })
    await waitEvent(wpc, 'connect')
    obs.reply = await settle(call(wpc))
    obs.after = await settle(wpc.subscribe('child/after', 1))
    obs.clear = await settle(wpc.clear())
    await srv.wps.clear()
}

let scenes = {
    'subscribe': () => runClient((w) => w.subscribe(long, 2)),
    'subscribe-array': () => runClient((w) => w.subscribe(['child/a', long], 2)),
    'subscribe-object': () => runClient((w) => w.subscribe({ [long]: { qos: 2 } }, 2)),
    'unsubscribe': () => runClient((w) => w.unsubscribe(long)),
    'unsubscribe-array': () => runClient((w) => w.unsubscribe(['child/a', long])),
    //服務端之func組出之請求topic超過65535位元組: 建構照常, 其餘func照常訂閱
    'comu-func': async() => {
        let port = await getFreePort()
        let srv = await startServer({ port, storage: `${dir}/db` })
        let svc = new WPubsubClientComu('svc-child', [long, 'f'], { url, port, clientId: 'child-comu', timeReconnect: 200 })
        await waitEvent(svc, 'connect')
        await waitServerSubscribed(srv, 'child-comu', 'svc-child:f', 5000)
        obs.after = await settle(svc.subscribe('child/after', 1))
        obs.clear = await settle(svc.clear())
        await srv.wps.clear()
    },
}

//安全上限: 仍有未釋放之資源而不結束時以代碼3結束(unref之計時器不撐住行程)
setTimeout(() => {
    process.stdout.write(`RESULT ${JSON.stringify({ ...obs, hang: true })}\n`, () => process.exit(3))
}, 40000).unref()

await scenes[scene]()

//讓可能之uncaughtException與unhandledRejection先行發生
await new Promise((resolve) => setImmediate(resolve))
await new Promise((resolve) => setImmediate(resolve))

process.stdout.write(`RESULT ${JSON.stringify(obs)}\n`, () => process.exit(0))
