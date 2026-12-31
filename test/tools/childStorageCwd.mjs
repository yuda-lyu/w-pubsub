import path from 'path'
import WPubsubServer from '../../src/WPubsubServer.mjs'
import { startClientConnected, waitEvent, guardPm } from './pubsubTestHelper.mjs'
import { bindLoopback, getFreePort, settle, armSafety, finish } from './childCommon.mjs'


//childStorageCwd, 供api-server-storage.test.mjs以子行程執行(工作目錄只能整個行程一起切換): 於甲夾建構伺服端, 同一輪內即切換工作目錄至乙夾, 其後寫入訂閱與保留訊息再關閉
//結束後印一行RESULT <json>; 其間有broker-error者(資料庫開不起來等)不等其餘步驟, 直接回報
//用法: node childStorageCwd.mjs <甲夾> <乙夾> <storage, 未給者為->

let [, , dirA, dirB, storage] = process.argv
bindLoopback()

let obs = { cwd: null, got: null, errors: [], clearRes: null }
armSafety(() => obs, 25000)

let port = await getFreePort()

process.chdir(dirA)
let wps = new WPubsubServer({ port, host: '127.0.0.1', funLog: () => {}, ...(storage === '-' ? {} : { storage }) })
process.chdir(dirB)
let pmError = new Promise((resolve) => {
    wps.on('broker-error', (err) => {
        obs.errors.push([err?.message, err?.cause?.message])
        resolve()
    })
})

let run = async() => {
    await waitEvent(wps, 'server-listen')
    let c = await startClientConnected({ url: 'mqtt://127.0.0.1', port, clientId: 'cwd-c', timeReconnect: 300 })
    await c.wpc.subscribe('cwd/#', 1)
    await c.wpc.publish('cwd/x', 'v', 1)
    obs.got = (await c.inbox.waitCount(1))[0].message
    await guardPm(c.wpc.clear(), 10000, 'client之clear')
    obs.clearRes = await settle(wps.clear(), 15000)
    obs.cwd = path.relative(dirB, process.cwd())
}
await Promise.race([run(), pmError])
await finish(obs)
