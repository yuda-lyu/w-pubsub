import { Level } from 'level'
import mqtt from 'mqtt'
import WPubsubServer from '../../src/WPubsubServer.mjs'
import { startServer, waitEvent, guardPm } from './pubsubTestHelper.mjs'
import { bindLoopback, getFreePort, settle, armSafety, finish } from './childCommon.mjs'


//childWill, 供api-will-error.test.mjs以子行程執行: 本行程不掛uncaughtException與unhandledRejection之處理器, 故任何逃逸之錯誤皆表現為行程結束(離開碼不為0, 無RESULT行);
//情境結束後印一行RESULT <json>
//用法: node childWill.mjs <scene> <dir>
//  close-race: 扣住遺囑紀錄之讀取(key前綴will:), 連線處理中clear()伺服器, 再放行讀取(資料庫已關)
//  bad-record: 持久化目錄先寫入一筆無法解碼之遺囑紀錄, 以該clientId(帶遺囑)連線, 其後異常斷線
//  bad-record-silent: 同bad-record之連線, 但伺服器無任何事件監聽者

let scene = process.argv[2]
let dir = process.argv[3]
let host = '127.0.0.1'
let token = 'token-for-will'

//本檔建立之net.Server只綁127.0.0.1(測試不連外)
bindLoopback()

let obs = { scene, held: 0, clearRes: null, errors: [], connack: false, will: null }
armSafety(() => obs)

//遺囑紀錄之資料庫讀取(key前綴will:): gate非null者讀取前先等待放行
let gate = null
let onHeld = null
let pmHeld = new Promise((resolve) => {
    onHeld = resolve
})
let origGet = Level.prototype.get
Level.prototype.get = function(key, ...args) {
    if (gate && typeof key === 'string' && key.startsWith('will:')) {
        obs.held++
        onHeld()
        return gate.then(() => origGet.call(this, key, ...args))
    }
    return origGet.call(this, key, ...args)
}

//brief, broker-error之拒絕值摘要
let brief = (err) => ({ code: err?.code ?? null, message: String(err?.message) })

//open, mqtt.js連線(不重連), opt為附加之連線選項
let open = (port, clientId, opt = {}) => mqtt.connect(`mqtt://${host}:${port}`, { clientId, username: token, reconnectPeriod: 0, ...opt })

//connected, 等到CONNACK
let connected = (c) => guardPm(new Promise((resolve, reject) => {
    c.once('connect', resolve)
    c.once('error', reject)
}), 15000, 'connect')

//writeBadWill, 於持久化目錄寫入一筆無法解碼(msgpack保留位元組0xc1)之遺囑紀錄
async function writeBadWill(clientId) {
    let db = new Level(`${dir}/db`)
    await db.put(`will:${clientId}`, Buffer.from([0xc1]), { valueEncoding: 'buffer' })
    await db.close()
}

//connectWithWill, 以帶遺囑之連線接上(該clientId之舊紀錄無法解碼), 異常斷線後訂閱者須收到該遺囑
async function connectWithWill(port) {
    let sub = open(port, 'will-sub')
    await connected(sub)
    let pmWill = guardPm(new Promise((resolve) => {
        sub.on('message', (topic, payload) => resolve(`${topic}=${payload.toString()}`))
    }), 15000, '遺囑送達')
    await sub.subscribeAsync('w/topic', { qos: 1 })
    let c = open(port, 'will-bad', { will: { topic: 'w/topic', payload: 'bye', qos: 1 } })
    c.on('error', () => {})
    await connected(c)
    obs.connack = true
    c.stream.destroy()
    obs.will = await pmWill
    await c.endAsync(true)
    await sub.endAsync(true)
}

let scenes = {

    'close-race': async() => {
        let release = null
        gate = new Promise((resolve) => {
            release = resolve
        })
        let port = await getFreePort()
        let srv = await startServer({ port, host, storage: `${dir}/db`, tokens: [token] })
        let c = open(port, 'will-race')
        c.on('error', () => {})
        await guardPm(pmHeld, 15000, '遺囑讀取被扣住')
        //連線仍在建立(broker尚未登錄該用戶端), clear()須等其socket關閉, 故由用戶端先斷
        let pmClear = settle(srv.wps.clear(), 20000)
        await c.endAsync(true)
        obs.clearRes = await pmClear
        //clear()已返回(資料庫已關), 放行遺囑紀錄之讀取, 等broker-error
        let pmErr = settle(waitEvent(srv.wps, 'broker-error', { ms: 8000 }), 10000)
        release()
        await pmErr
        obs.errors = srv.errors.filter((e) => e.type === 'broker-error').map((e) => brief(e.err))
    },

    'bad-record': async() => {
        await writeBadWill('will-bad')
        let port = await getFreePort()
        let srv = await startServer({ port, host, storage: `${dir}/db`, tokens: [token] })
        await connectWithWill(port)
        obs.clearRes = await settle(srv.wps.clear(), 20000)
        obs.errors = srv.errors.filter((e) => e.type === 'broker-error').map((e) => brief(e.err))
    },

    'bad-record-silent': async() => {
        await writeBadWill('will-bad')
        let port = await getFreePort()
        let wps = new WPubsubServer({ port, host, storage: `${dir}/db`, tokens: [token] })
        await waitEvent(wps, 'server-listen')
        await connectWithWill(port)
        obs.clearRes = await settle(wps.clear(), 20000)
    },

}

await scenes[scene]()
await finish(obs)
