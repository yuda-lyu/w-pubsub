import fs from 'fs'
import path from 'path'
import util from 'util'
import { fileURLToPath } from 'url'
import mqtt from 'mqtt'
import { Aedes } from 'aedes'
import aedesPersistenceLevel from 'aedes-persistence-level'
import WPubsubServer from '../../src/WPubsubServer.mjs'
import WPubsubClient from '../../src/WPubsubClient.mjs'
import clientInner from '../../src/clientInner.mjs'


//整合測試共用輔助: 本機起broker與client, 不連外; 以事件同步(不以固定延時偵測), 僅以逾時防止懸置

let dirTools = path.dirname(fileURLToPath(import.meta.url))

//真實計時器(測試啟用假時鐘時, 防懸置之上限仍用真實計時器)
let realSetTimeout = globalThis.setTimeout
let realClearTimeout = globalThis.clearTimeout


//guardPm, 防懸置上限(僅防測試懸置, 不表達規格): pm於ms內未完成即拋出GUARD(...)之Error
function guardPm(pm, ms, desc) {
    let timer = null
    let g = new Promise((resolve, reject) => {
        timer = realSetTimeout(() => {
            reject(new Error(`GUARD(${desc}; ${ms}ms內未完成)`))
        }, ms)
    })
    return Promise.race([pm, g]).finally(() => {
        realClearTimeout(timer)
    })
}


//expectReject, 等待pm被reject並回傳其拒絕值; resolve或防懸置上限到期皆拋GUARD(...)之Error(不誤認為被測之reject)
async function expectReject(pm, ms, desc) {
    try {
        await guardPm(pm, ms, desc)
    }
    catch (err) {
        if (err instanceof Error && err.message.startsWith('GUARD(')) {
            throw err
        }
        return err
    }
    throw new Error(`GUARD(${desc}; 應reject卻resolve)`)
}


//captureLog, 暫時攔截console之輸出(log, warn, error, info, debug)並記錄(非字串以util.inspect深層檢視); waitText等到出現指定子字串, waitCount等到含指定子字串之輸出達n則; 回傳{ texts, waitText, waitCount, restore }
function captureLog() {
    let texts = []
    let waiters = []
    let names = ['log', 'warn', 'error', 'info', 'debug']
    let origs = names.map((n) => console[n])
    let count = (sub) => texts.filter((s) => s.includes(sub)).length
    let check = () => {
        for (let w of waiters.slice()) {
            if (count(w.sub) >= w.n) {
                waiters.splice(waiters.indexOf(w), 1)
                realClearTimeout(w.timer)
                w.resolve()
            }
        }
    }
    let record = (...args) => {
        let s = args.map((a) => typeof a === 'string' ? a : util.inspect(a, { depth: 10, showHidden: true })).join(' ')
        texts.push(s)
        check()
    }
    for (let n of names) {
        console[n] = record
    }
    let waitCount = (sub, n, ms = 10000) => {
        if (count(sub) >= n) {
            return Promise.resolve()
        }
        return new Promise((resolve, reject) => {
            let w = { sub, n, resolve, timer: null }
            w.timer = realSetTimeout(() => {
                waiters.splice(waiters.indexOf(w), 1)
                reject(new Error(`console未出現${n}則「${sub}」(實得${count(sub)}則)`))
            }, ms)
            waiters.push(w)
        })
    }
    let waitText = (sub, ms = 10000) => waitCount(sub, 1, ms)
    return {
        texts,
        waitText,
        waitCount,
        restore: () => {
            names.forEach((n, i) => {
                console[n] = origs[i]
            })
        }
    }
}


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


//captureBroker, 測試替身(只觀察與暫扣, 不改變產品行為): 攔截Aedes.createBroker以取得WPubsubServer內部之broker實例, 並於其handle外加新連線之閘門;
//閘門關閉(close)期間交給broker.handle之新連線暫扣(socket維持pauseOnConnect之暫停, broker尚未讀取其CONNECT), 開啟(open)時依序交還broker處理;
//供測試以事件閘門(而非延時)保證「某用戶端斷線期間」之發布確實發生於其重連之前; 回傳{ get(), ready(ms), close(), open(), held(), restore() }, restore須於after或finally呼叫
//ready: 等到broker已建立(WPubsubServer於監聽後才非同步建立broker, server-listen事件不保證broker已建立)
function captureBroker() {
    let origCreate = Aedes.createBroker
    if (typeof origCreate !== 'function') {
        throw new Error('captureBroker: aedes之Aedes.createBroker不存在, 須依升級後之結構調整測試替身')
    }
    let st = { broker: null, closed: false, held: [] }
    let readyWaiters = []
    Aedes.createBroker = async function(...args) {
        let b = await origCreate.apply(this, args)
        let origHandle = b.handle
        if (typeof origHandle !== 'function') {
            throw new Error('captureBroker: broker.handle不存在, 須依升級後之結構調整測試替身')
        }
        b.handle = function(conn, req) {
            if (st.closed) {
                st.held.push([conn, req, origHandle])
                return
            }
            return origHandle.call(b, conn, req)
        }
        st.broker = b
        for (let w of readyWaiters.splice(0)) {
            realClearTimeout(w.timer)
            w.resolve(b)
        }
        return b
    }
    let ready = (ms = 15000) => {
        if (st.broker) {
            return Promise.resolve(st.broker)
        }
        return new Promise((resolve, reject) => {
            let w = { resolve, timer: null }
            w.timer = realSetTimeout(() => {
                readyWaiters.splice(readyWaiters.indexOf(w), 1)
                reject(new Error(`captureBroker: ${ms}ms內未建立broker`))
            }, ms)
            readyWaiters.push(w)
        })
    }
    let open = () => {
        st.closed = false
        let hs = st.held
        st.held = []
        for (let [conn, req, h] of hs) {
            h.call(st.broker, conn, req)
        }
    }
    return {
        get: () => st.broker,
        ready,
        close: () => {
            st.closed = true
        },
        open,
        held: () => st.held.length,
        restore: () => {
            Aedes.createBroker = origCreate
            if (st.closed) {
                open()
            }
        },
    }
}


//capturePersistence, 測試替身(只觀察): 取aedes-persistence-level之async實作之prototype, 記錄其setup之實例(即broker所用之持久化),
//供以outgoingStream查某clientId之離線排隊訊息數、以subscriptionsByClient查其持久訂閱; 另記錄每次outgoingEnqueueCombi(替離線之持久session排隊)完成後之對象clientId,
//供以waitEnq(id, n)事件同步等到某clientId累計被排入n則; 回傳{ get(), countOutgoing(id), subsOf(id), countEnq(id), waitEnq(id, n, ms), restore() }
function capturePersistence() {
    let proto = Object.getPrototypeOf(aedesPersistenceLevel({}).asyncPersistence)
    if (typeof proto.setup !== 'function' || typeof proto.outgoingStream !== 'function' || typeof proto.subscriptionsByClient !== 'function' || typeof proto.outgoingEnqueueCombi !== 'function') {
        throw new Error('capturePersistence: aedes-persistence-level之async實作缺少setup, outgoingStream, subscriptionsByClient或outgoingEnqueueCombi, 須依升級後之結構調整測試替身')
    }
    let st = { inst: null }
    let origSetup = proto.setup
    proto.setup = async function(...args) {
        st.inst = this
        return origSetup.apply(this, args)
    }
    let enq = [] //每次排隊之對象clientId陣列
    let enqWaiters = []
    let countEnq = (id) => enq.filter((ids) => ids.includes(id)).length
    let origCombi = proto.outgoingEnqueueCombi
    proto.outgoingEnqueueCombi = async function(subs, packet) {
        let r = await origCombi.call(this, subs, packet)
        enq.push((subs || []).map((s) => s.clientId))
        for (let w of enqWaiters.slice()) {
            if (countEnq(w.id) >= w.n) {
                enqWaiters.splice(enqWaiters.indexOf(w), 1)
                realClearTimeout(w.timer)
                w.resolve()
            }
        }
        return r
    }
    let waitEnq = (id, n, ms = 15000) => {
        if (countEnq(id) >= n) {
            return Promise.resolve()
        }
        return new Promise((resolve, reject) => {
            let w = { id, n, resolve, timer: null }
            w.timer = realSetTimeout(() => {
                enqWaiters.splice(enqWaiters.indexOf(w), 1)
                reject(new Error(`timeout waiting enqueue for ${id} >= ${n} in ${ms}ms, got ${countEnq(id)}`))
            }, ms)
            enqWaiters.push(w)
        })
    }
    let need = () => {
        if (!st.inst) {
            throw new Error('capturePersistence: 尚未取得持久化實例(須於server啟動前呼叫)')
        }
        return st.inst
    }
    //countOutgoing, 某clientId之離線排隊訊息數(QoS 2之送達中狀態PUBREL無payload, 不算入)
    let countOutgoing = async(id) => {
        let n = 0
        for await (let p of need().outgoingStream({ id })) {
            if (p.cmd === 'publish' && p.payload !== undefined) {
                n++
            }
        }
        return n
    }
    //subsOf, 某clientId之持久訂閱之topic(排序)
    let subsOf = async(id) => {
        let subs = await need().subscriptionsByClient({ id })
        return (subs || []).map((s) => s.topic).sort()
    }
    return {
        get: () => st.inst,
        countOutgoing,
        subsOf,
        countEnq,
        waitEnq,
        restore: () => {
            proto.setup = origSetup
            proto.outgoingEnqueueCombi = origCombi
        },
    }
}


//countWaiters, 用戶端目前「等待上線中之呼叫數」(白箱: src/clientInner.mjs之waiters)
function countWaiters(wpc) {
    return clientInner.get(wpc).waiters.size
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


//spyMqttConnect, 暫時攔截mqtt.js之連線啟動(MqttClient.connect, 任何協定皆經之), 只計數不改變行為; 回傳{ calls(讀取時之累計次數), restore }, restore須於finally呼叫
function spyMqttConnect() {
    let n = 0
    let orig = mqtt.MqttClient.prototype.connect
    mqtt.MqttClient.prototype.connect = function(...args) {
        n++
        return orig.apply(this, args)
    }
    return {
        get calls() {
            return n
        },
        restore: () => {
            mqtt.MqttClient.prototype.connect = orig
        }
    }
}


export {
    guardPm,
    expectReject,
    captureLog,
    spyMqttConnect,
    countWaiters,
    getTmpDir,
    cleanDir,
    injectPersistenceDelay,
    captureBroker,
    capturePersistence,
    waitEvent,
    makeInbox,
    waitServerSubscribed,
    startServer,
    startClient,
    startClientConnected
}
