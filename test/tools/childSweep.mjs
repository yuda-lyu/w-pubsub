import { Readable } from 'stream'
import { Level } from 'level'
import aedesPersistenceLevel from 'aedes-persistence-level'
import mqtt from 'mqtt'
import { Aedes } from 'aedes'
import { startServer, guardPm } from './pubsubTestHelper.mjs'
import { bindLoopback, getFreePort, settle, armSafety, finish } from './childCommon.mjs'


//childSweep, 供api-will-sweep.test.mjs以子行程執行: 本行程不掛uncaughtException與unhandledRejection之處理器, 故任何逃逸之錯誤皆表現為行程結束(離開碼不為0, 無RESULT行);
//情境結束後印一行RESULT <json>
//各情境先以持久化之API寫入遺囑紀錄(brokerId為已不存在之'dead-broker', 即伺服端非正常結束所遺留者), 再起新伺服端, 由aedes之遺囑清理處理
//用法: node childSweep.mjs <scene> <dir>
//  default: 預設授權, 遺囑含$SYS/主題、101層主題與一般主題
//  custom: 使用端自訂授權(於aedes之authorizePublish注入)拒絕與拋錯, 另有改寫主題之授權
//  publish-fail: 授權通過之遺囑於發布時(保留訊息寫入)先同步拋錯, 次輪reject, 第三輪成功
//  invalid-name: 遺囑主題不是合法主題名(空字串、含#或+、非字串), 另有一般主題
//  del-fail: 發不出之遺囑移除時(delWill)前兩次reject, 第三次成功; 同批另有發不出與一般之遺囑

let scene = process.argv[2]
let dir = process.argv[3]
let host = '127.0.0.1'

//本檔建立之net.Server只綁127.0.0.1(測試不連外)
bindLoopback()

let obs = { scene, received: [], errors: [], errorSweeps: [], calls: {}, clientSeen: {}, left: {}, sweeps: 0, keptAtError: [], removedAtReport: [], thisIsBroker: null, liveKept: null, otherLeft: null, alive: false, clearRes: null }
armSafety(() => obs)

let secretDeep = Array(101).fill('d').join('/')
let edgeTopic = Array(100).fill('e').join('/') //恰為層數上限, 須照常發布
let liveDeep = Array(101).fill('l').join('/') //本伺服端(brokerId仍存活)之超過層數遺囑紀錄, 清理不得動
let wills = {
    'default': [
        { id: 'dead-sys', topic: '$SYS/orphan-secret', payload: 'SECRET-SYS' },
        { id: 'dead-deep', topic: secretDeep, payload: 'SECRET-DEEP' },
        { id: 'dead-ok', topic: 'w/ok', payload: 'bye-ok' },
        { id: 'dead-edge', topic: edgeTopic, payload: 'bye-edge' },
    ],
    'custom': [
        { id: 'dead-deny', topic: 'deny/x-secret', payload: 'SECRET-DENY' },
        { id: 'dead-throw', topic: 'throw/x-secret', payload: 'SECRET-THROW' },
        { id: 'dead-sys', topic: '$SYS/y-secret', payload: 'SECRET-SYS' },
        { id: 'dead-rw', topic: 'rw/x', payload: 'bye-rw' },
    ],
    'publish-fail': [
        { id: 'dead-keep', topic: 'w/keep', payload: 'bye-keep', retain: true },
    ],
    'invalid-name': [
        { id: 'dead-empty', topic: '', payload: 'SECRET-EMPTY' },
        { id: 'dead-hash', topic: '#', payload: 'SECRET-HASH', retain: true },
        { id: 'dead-plus', topic: '+', payload: 'SECRET-PLUS' },
        { id: 'dead-tail', topic: 'a/#', payload: 'SECRET-TAIL' },
        { id: 'dead-mid', topic: 'a/+/b', payload: 'SECRET-MID' },
        { id: 'dead-nontopic', topic: null, payload: 'SECRET-NULL' },
        { id: 'dead-fine', topic: 'a//b', payload: 'bye-fine' },
    ],
    //紀錄依鍵(clientId)序讀出, dead-deep最先: 其移除失敗時, 同批之後者仍須處理
    'del-fail': [
        { id: 'dead-deep', topic: secretDeep, payload: 'SECRET-DEEP' },
        { id: 'dead-ok', topic: 'w/ok', payload: 'bye-ok' },
        { id: 'dead-sys', topic: '$SYS/stuck-secret', payload: 'SECRET-SYS' },
    ],
}[scene]

//custom情境之使用端授權: 拒絕deny/與$SYS/(訊息帶主題與內容, 供驗回報不帶遺囑內容), 對throw/拋錯, 對rw/改寫主題.
//另記錄收到之client引數(清理端須與aedes同: broker.clients[clientId]或null)與呼叫時之this(須仍為broker)
let custom = function(client, packet, callback) {
    let topic = packet.topic
    obs.calls[topic] = (obs.calls[topic] || 0) + 1
    obs.clientSeen[topic] = client === null ? 'null' : String(client?.id)
    if (topic === 'w/alive') {
        obs.thisIsBroker = this === broker
    }
    if (topic.startsWith('deny/') || topic.startsWith('$SYS/')) {
        return callback(new Error(`denied ${topic} ${packet.payload}`))
    }
    if (topic.startsWith('throw/')) {
        throw new Error(`throwing ${topic} ${packet.payload}`)
    }
    if (topic.startsWith('rw/')) {
        packet.topic = `rewritten/${topic}`
    }
    return callback(null)
}

//armed: 訂閱者就緒後才放行遺囑清理讀取紀錄, 故清理之發布必定有訂閱者; 替身掛於async實作(產品之包裝之下)
let armed = false
let injected = false
let removedDropped = 0
let broker = null
let attempt = 0
let origCreate = Aedes.createBroker
Aedes.createBroker = async(o) => {
    let b = await origCreate.call(Aedes, { ...o, heartbeatInterval: 100, ...(scene === 'custom' ? { authorizePublish: custom } : {}) })
    let ap = b.persistence.asyncPersistence
    let origStream = ap.streamWill.bind(ap)
    ap.streamWill = (brokers) => {
        if (!armed) {
            return Readable.from([])
        }
        obs.sweeps++
        //custom情境: 首次清理另交出一筆已死broker之紀錄, 其clientId恰為連線中之用戶端(清理中途用戶端以同id重新連上時之狀態)
        if (scene === 'custom' && !injected) {
            injected = true
            return Readable.from((async function*() {
                yield { cmd: 'publish', topic: 'live/x', payload: Buffer.from('bye-live'), qos: 1, retain: false, clientId: 'live-id', brokerId: 'dead-broker' }
                yield * origStream(brokers)
            })())
        }
        return origStream(brokers)
    }
    if (scene === 'default') {
        //刪除紀錄放慢, 供驗回報在紀錄移除之後
        let origDel = ap.delWill.bind(ap)
        ap.delWill = async(c) => {
            await new Promise((resolve) => setTimeout(resolve, 30))
            let r = await origDel(c)
            if (c.id === 'dead-sys' || c.id === 'dead-deep') {
                removedDropped++
            }
            return r
        }
    }
    if (scene === 'del-fail') {
        //dead-deep之移除前兩次reject(模擬資料庫暫時寫入失敗), 其後成功; 經async實作注入, 在產品之delWill取用路徑之下
        let origDel = ap.delWill.bind(ap)
        let failed = 0
        ap.delWill = async(c) => {
            if (c.id === 'dead-deep' && failed < 2) {
                failed++
                throw new Error('boom-del')
            }
            return origDel(c)
        }
    }
    if (scene === 'publish-fail') {
        let origStore = b.persistence.storeRetained.bind(b.persistence)
        b.persistence.storeRetained = (packet) => {
            if (packet.topic !== 'w/keep') {
                return origStore(packet)
            }
            attempt++
            if (attempt === 1) {
                throw new Error('boom-sync')
            }
            if (attempt === 2) {
                return Promise.reject(new Error('boom-async'))
            }
            return origStore(packet)
        }
    }
    broker = b
    return b
}

//writeWills, 以持久化之API寫入遺囑紀錄
async function writeWills() {
    let db = new Level(`${dir}/db`)
    let p = aedesPersistenceLevel(db)
    await p.setup({ id: 'dead-broker' })
    for (let w of wills) {
        await p.putWill({ id: w.id }, { cmd: 'publish', topic: w.topic, payload: Buffer.from(w.payload), qos: 1, retain: w.retain === true })
    }
    await db.close()
}

//until, 等到fn(可為async)回傳真值; 僅以逾時防止懸置
async function until(fn, desc, ms = 15000) {
    let end = Date.now() + ms
    while (!await fn()) {
        if (Date.now() > end) {
            throw new Error(`timeout: ${desc}`)
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
    }
}

let hasWill = async(id) => (await broker.persistence.getWill({ id })) !== undefined

await writeWills()
let port = await getFreePort()
let srv = await startServer({ port, host, storage: `${dir}/db` })
srv.wps.on('broker-error', (err) => {
    obs.errors.push(String(err?.message))
    obs.errorSweeps.push(obs.sweeps)
    if (scene === 'del-fail' && err?.message === 'boom-del') {
        //移除失敗回報之當下紀錄仍在
        hasWill('dead-deep').then((b) => obs.keptAtError.push(b), (e) => obs.keptAtError.push(String(e?.message)))
    }
    if (scene === 'default') {
        obs.removedAtReport.push(removedDropped)
    }
    if (scene === 'publish-fail') {
        //發布失敗回報之當下另刪一筆他人之紀錄(如他用戶端連線時aedes刪其舊遺囑): 須照常刪除, 且不得消掉本筆之保留
        if (obs.errors.length === 1) {
            broker.persistence.delWill({ id: 'own-other', brokerId: broker.id }).catch((e) => obs.errors.push(String(e?.message)))
        }
        //回報當下紀錄仍在(發布失敗不得刪除)
        hasWill('dead-keep').then((b) => obs.keptAtError.push(b), (e) => obs.keptAtError.push(String(e?.message)))
    }
})

//connect, 以mqtt.js連上本行程之伺服端(不重連)
async function connect(clientId, opt = {}) {
    let c = mqtt.connect(`mqtt://${host}:${port}`, { clientId, reconnectPeriod: 0, ...opt })
    await guardPm(new Promise((resolve, reject) => {
        c.once('connect', resolve)
        c.once('error', reject)
    }), 15000, `connect ${clientId}`)
    return c
}

let sub = await connect('sweep-sub')
sub.on('message', (topic, payload) => obs.received.push(`${topic}=${payload.toString()}`))
await sub.subscribeAsync('#', { qos: 1 })
let others = []
if (scene === 'default') {
    //CONNECT端拒絕超過層數之遺囑, 故以持久化之API寫入本伺服端之紀錄
    await broker.persistence.putWill({ id: 'live-deep' }, { cmd: 'publish', topic: liveDeep, payload: Buffer.from('bye-live-deep'), qos: 1, retain: false })
}
if (scene === 'custom') {
    others.push(await connect('live-id'))
}
if (scene === 'publish-fail') {
    //brokerId為本伺服端者, 清理不讀取
    await broker.persistence.putWill({ id: 'own-other' }, { cmd: 'publish', topic: 'w/other', payload: Buffer.from('other'), qos: 0, retain: false })
}
armed = true

//等到清理完成: 全部紀錄移除(publish-fail為第三輪發布後移除), 且其後至少再清理2輪(驗不重複處理)
await until(async() => {
    for (let w of wills) {
        if (await hasWill(w.id)) {
            return false
        }
    }
    return true
}, '遺囑紀錄移除')
let done = obs.sweeps
await until(() => obs.sweeps >= done + 2, '其後再清理2輪')

//伺服端仍照常收發
await sub.publishAsync('w/alive', 'alive', { qos: 1 })
await until(() => obs.received.includes('w/alive=alive'), '收發')
obs.alive = true
obs.received = obs.received.filter((s) => s !== 'w/alive=alive')
for (let w of wills) {
    obs.left[w.id] = await hasWill(w.id)
}
if (scene === 'default') {
    obs.liveKept = await hasWill('live-deep')
}
if (scene === 'publish-fail') {
    obs.otherLeft = await hasWill('own-other')
}
if (scene === 'invalid-name') {
    //無效主題之遺囑帶retain者, 不得寫入保留訊息
    obs.retained = []
    for await (let p of broker.persistence.createRetainedStream('#')) {
        obs.retained.push(p.topic)
    }
}

for (let c of others) {
    await c.endAsync(false) //正常斷線, 不發布遺囑
}
await sub.endAsync(true)
obs.clearRes = await settle(srv.wps.clear(), 20000)
await finish(obs)
