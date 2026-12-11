import WPubsubClient from '../../src/WPubsubClient.mjs'
import WPubsubClientComu from '../../src/WPubsubClientComu.mjs'
import { startServer, waitEvent, spyMqttConnect } from './pubsubTestHelper.mjs'
import { bindLoopback, getFreePort, settle, armSafety, finish } from './childCommon.mjs'


//childLongToken, 供api-token-limit.test.mjs以子行程執行: 在Node預設行為下(不攔截uncaughtException與unhandledRejection)給超過65535位元組之opt.token,
//觀察建構之結果(拋出之訊息)、是否已發起連線、同一行程其後之一般用戶端是否照常、clear是否返回; 最後於stdout印一行RESULT <json>(行程中途崩潰即無此行)
//用法: node childLongToken.mjs <scene> <dir>
//背景: 超長token使CONNECT封包無法編碼, 修前建構同步拋原生TypeError, 已發起之連線停在半個封包, 約30秒後(broker之CONNECT逾時)行程以未捕捉例外結束

let scene = process.argv[2]
let dir = process.argv[3]
let url = 'mqtt://127.0.0.1'

let tokens = {
    '單位元組65536': 'x'.repeat(65536),
    '多位元組65538': '中'.repeat(21846),
}

let obs = { ctor: null, connectsBad: null, after: null, clear: null }

//本檔建立之net.Server只綁127.0.0.1(測試不連外)
bindLoopback()

//計數mqtt.js之連線啟動(MqttClient.connect), 供斷言超長token之建構未發起任何連線
let spy = spyMqttConnect()

//runScene, 以make建構(應拋錯)後, 再建一個一般之用戶端驗證行程與broker照常
let runScene = async(make) => {
    let port = await getFreePort()
    let srv = await startServer({ port, storage: `${dir}/db` })
    try {
        make(port)
        obs.ctor = 'ok'
    }
    catch (e) {
        obs.ctor = String(e && e.message ? e.message : e)
    }
    obs.connectsBad = spy.calls
    let wpc = new WPubsubClient({ url, port, clientId: `child-ok-${scene}`, timeReconnect: 200 })
    await waitEvent(wpc, 'connect')
    obs.after = await settle(wpc.subscribe('child/after', 1))
    obs.clear = await settle(wpc.clear())
    await srv.wps.clear()
}

let scenes = {
    'client-single': () => runScene((port) => new WPubsubClient({ url, port, clientId: 'child-bad', token: tokens['單位元組65536'], timeReconnect: 200 })),
    'client-multi': () => runScene((port) => new WPubsubClient({ url, port, clientId: 'child-bad', token: tokens['多位元組65538'], timeReconnect: 200 })),
    'comu': () => runScene((port) => new WPubsubClientComu('svc-child', ['f'], { url, port, clientId: 'child-bad', token: tokens['單位元組65536'], timeReconnect: 200 })),
}

//安全上限: 仍有未釋放之資源而不結束時以代碼3結束(unref之計時器不撐住行程)
armSafety(() => obs)

await scenes[scene]()

//讓可能之uncaughtException與unhandledRejection先行發生後印RESULT
await finish(obs)
