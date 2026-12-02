import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import aedesPersistenceLevel from 'aedes-persistence-level'
import WPubsubServer from '../../src/WPubsubServer.mjs'
import WPubsubClient from '../../src/WPubsubClient.mjs'


//整合測試共用輔助: 本機起broker與client, 不連外; 以事件同步(不以固定延時偵測), 僅以逾時防止懸置

let dirTools = path.dirname(fileURLToPath(import.meta.url))


//sleep, 僅供injectPersistenceDelay模擬變慢之I/O, 不作為測試之同步點
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms))
}


//injectPersistenceDelay, 測試替身: 於持久化層(aedes-persistence-level之async實作)暫時注入延遲, 模擬高負載下broker啟動變慢或LevelDB寫入變慢, 不改變產品行為; 回傳restore函數還原(須於after或finally呼叫)
//opt.setupMs: 延遲持久化setup(broker就緒與CONNACK因而延後, 使client之連線與subscribe晚於預期)
//opt.enqueueMs: 延遲outgoingEnqueueCombi(QoS1/2發布後, broker派發前之持久化寫入), 使較早發布者被較晚發布者超車
//opt.enqueueMatch: 只延遲payload字串含此子字串者, 未給則全部
//opt.enqueueDelayFn: (packet) => ms, 依訊息(如brokerCounter)決定延遲毫秒, 供產生決定性之亂序超車; 給了則取代enqueueMs與enqueueMatch
//opt.incomingDelHook: async (client, packet) => {}, 於incomingDelPacket(QoS2發布者之PUBREL處理, 其後broker才回PUBCOMP)前呼叫並等待, 供測試以事件閘門(而非延時)扣住特定client之PUBCOMP, 使發布確認晚於其他事件
function injectPersistenceDelay(opt = {}) {
    let setupMs = Number(opt.setupMs) || 0
    let enqueueMs = Number(opt.enqueueMs) || 0
    let enqueueMatch = typeof opt.enqueueMatch === 'string' ? opt.enqueueMatch : ''
    let enqueueDelayFn = typeof opt.enqueueDelayFn === 'function' ? opt.enqueueDelayFn : null
    let incomingDelHook = typeof opt.incomingDelHook === 'function' ? opt.incomingDelHook : null

    //經公開工廠建立一個空實例, 取其async實作之prototype(依賴升級後結構不符時明確失敗, 不靜默失效)
    let proto = Object.getPrototypeOf(aedesPersistenceLevel({}).asyncPersistence)
    if (typeof proto.setup !== 'function' || typeof proto.outgoingEnqueueCombi !== 'function' || typeof proto.incomingDelPacket !== 'function') {
        throw new Error('injectPersistenceDelay: aedes-persistence-level之async實作缺少setup, outgoingEnqueueCombi或incomingDelPacket, 須依升級後之結構調整測試替身')
    }

    let origSetup = proto.setup
    let origEnqueue = proto.outgoingEnqueueCombi
    let origIncomingDel = proto.incomingDelPacket
    if (incomingDelHook) {
        proto.incomingDelPacket = async function(client, packet) {
            await incomingDelHook(client, packet)
            return origIncomingDel.call(this, client, packet)
        }
    }
    if (setupMs > 0) {
        proto.setup = async function(broker) {
            await sleep(setupMs)
            return origSetup.call(this, broker)
        }
    }
    if (enqueueDelayFn) {
        proto.outgoingEnqueueCombi = async function(subs, packet) {
            let ms = Number(enqueueDelayFn(packet)) || 0
            if (ms > 0) {
                await sleep(ms)
            }
            return origEnqueue.call(this, subs, packet)
        }
    }
    else if (enqueueMs > 0) {
        proto.outgoingEnqueueCombi = async function(subs, packet) {
            if (!enqueueMatch || String(packet.payload).includes(enqueueMatch)) {
                await sleep(enqueueMs)
            }
            return origEnqueue.call(this, subs, packet)
        }
    }

    return () => {
        proto.setup = origSetup
        proto.outgoingEnqueueCombi = origEnqueue
        proto.incomingDelPacket = origIncomingDel
    }
}


//getTmpDir, 測試中之臨時資料一律放test/_tmp/<案名>/
function getTmpDir(name) {
    return path.resolve(dirTools, '..', '_tmp', name)
}


//cleanDir, 刪除臨時資料夾(不存在亦可)
function cleanDir(dir) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}


//waitEvent, 等待ev發出name事件(可帶判斷函數pred), 逾時ms僅為防止懸置, 回傳該事件之參數陣列; opt.desc為逾時訊息補述缺少什麼
function waitEvent(ev, name, opt = {}) {
    let pred = opt.pred || (() => true)
    let ms = opt.ms || 30000
    let desc = opt.desc ? `(${opt.desc})` : ''
    return new Promise((resolve, reject) => {
        let timer = null
        let h = (...args) => {
            if (!pred(...args)) {
                return
            }
            clearTimeout(timer)
            ev.off(name, h)
            resolve(args)
        }
        timer = setTimeout(() => {
            ev.off(name, h)
            reject(new Error(`timeout waiting event[${name}]${desc} in ${ms}ms`))
        }, ms)
        ev.on(name, h)
    })
}


//makeInbox, 收集client之message事件
//waitCount(n)等待累計收到n筆, waitMatch(pred)等待收到符合pred之訊息(已收到者亦算), 兩者皆回傳當下全部訊息之副本
function makeInbox(wpc) {
    let msgs = []
    let waiters = []
    let check = () => {
        waiters = waiters.filter((w) => {
            if (w.ok()) {
                clearTimeout(w.timer)
                w.resolve(msgs.slice())
                return false
            }
            return true
        })
    }
    wpc.on('message', (m) => {
        msgs.push(m)
        check()
    })
    let wait = (ok, desc, ms) => {
        return new Promise((resolve, reject) => {
            if (ok()) {
                return resolve(msgs.slice())
            }
            let w = { ok, resolve, timer: null }
            w.timer = setTimeout(() => {
                waiters = waiters.filter((x) => x !== w)
                reject(new Error(`timeout waiting ${desc} in ${ms}ms, got ${msgs.length}: ${JSON.stringify(msgs)}`))
            }, ms)
            waiters.push(w)
        })
    }
    let waitCount = (n, ms = 30000) => {
        return wait(() => msgs.length >= n, `${n} messages`, ms)
    }
    let waitMatch = (pred, ms = 30000) => {
        return wait(() => msgs.some(pred), 'matched message', ms)
    }
    return { msgs, waitCount, waitMatch }
}


//waitServerSubscribed, 等到server端已確認clientId訂閱了topic; 先查startServer紀錄之事件, 無才等待(查與掛監聽之間無await, 不會漏)
async function waitServerSubscribed(srv, clientId, topic, ms) {
    let isSub = (id, subscriptions) => {
        return id === clientId && subscriptions.some((s) => s.topic === topic)
    }
    let has = srv.events.some((e) => {
        return e.type === 'subscribe' && isSub(e.clientId, e.subscriptions)
    })
    if (!has) {
        await waitEvent(srv.wps, 'subscribe', { pred: isSub, ms })
    }
}


//startServer, 啟動WPubsubServer並等到server-listen, 回傳{ wps, events, errors }
//events為server端事件(client-in,client-out,subscribe,publish)依序紀錄, errors為server-error,broker-error,client-error之紀錄
async function startServer(opt) {
    let wps = new WPubsubServer(opt)
    let events = []
    let errors = []
    wps.on('client-in', (clientId) => {
        events.push({ type: 'client-in', clientId })
    })
    wps.on('client-out', (clientId) => {
        events.push({ type: 'client-out', clientId })
    })
    wps.on('subscribe', (clientId, subscriptions) => {
        events.push({ type: 'subscribe', clientId, subscriptions })
    })
    wps.on('publish', (clientId, topic, payload, qos) => {
        events.push({ type: 'publish', clientId, topic, payload, qos })
    })
    wps.on('server-error', (err) => {
        errors.push({ type: 'server-error', err })
    })
    wps.on('broker-error', (err) => {
        errors.push({ type: 'broker-error', err })
    })
    wps.on('client-error', (clientId, err) => {
        errors.push({ type: 'client-error', clientId, err })
    })
    await waitEvent(wps, 'server-listen')
    return { wps, events, errors }
}


//startClient, 建立WPubsubClient並附收件匣, 回傳{ wpc, inbox, errors }, 需連線完成者另以waitEvent(wpc, 'connect')等待
function startClient(opt) {
    let wpc = new WPubsubClient(opt)
    let inbox = makeInbox(wpc)
    let errors = []
    wpc.on('error', (err) => {
        errors.push(err)
    })
    return { wpc, inbox, errors }
}


//startClientConnected, 建立client並等到connect
async function startClientConnected(opt) {
    let c = startClient(opt)
    await waitEvent(c.wpc, 'connect')
    return c
}


export {
    getTmpDir,
    cleanDir,
    injectPersistenceDelay,
    waitEvent,
    makeInbox,
    waitServerSubscribed,
    startServer,
    startClient,
    startClientConnected
}
