import WPubsubClient from '../../src/WPubsubClient.mjs'
import WPubsubClientComu from '../../src/WPubsubClientComu.mjs'
import { startServer, waitEvent, waitServerSubscribed } from './pubsubTestHelper.mjs'
import { bindLoopback, getFreePort, settle, armSafety, finish } from './childCommon.mjs'


//childLongTopic, 供api-topic-limit.test.mjs以子行程執行: 在Node預設行為下(不攔截uncaughtException與unhandledRejection)給超過65535位元組之主題,
//觀察行程是否存活、該呼叫之結果、同一連線其後是否照常、clear是否返回; 最後於stdout印一行RESULT <json>(行程中途崩潰即無此行)
//用法: node childLongTopic.mjs <scene> <dir>

let scene = process.argv[2]
let dir = process.argv[3]
let url = 'mqtt://127.0.0.1'
let long = 'x'.repeat(65536)

let obs = { reply: null, after: null, clear: null }

//本檔建立之net.Server只綁127.0.0.1(測試不連外)
bindLoopback()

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
armSafety(() => obs)

await scenes[scene]()

//讓可能之uncaughtException與unhandledRejection先行發生後印RESULT
await finish(obs)
