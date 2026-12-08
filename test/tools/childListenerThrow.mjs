import net from 'net'
import aedesPersistenceLevel from 'aedes-persistence-level'
import WPubsubServer from '../../src/WPubsubServer.mjs'
import WPubsubClient from '../../src/WPubsubClient.mjs'
import WPubsubClientComu from '../../src/WPubsubClientComu.mjs'
import { makeInbox, waitEvent, waitServerSubscribed, startServer, startClientConnected } from './pubsubTestHelper.mjs'


//childListenerThrow, 供api-listener-isolation.test.mjs以子行程執行: 在Node預設行為下(不攔截uncaughtException與unhandledRejection, 例外為trap=1)
//觀察事件監聽器拋錯時行程是否結束、其後之監聽器是否照收、其後之訊息是否照常收到
//用法: node childListenerThrow.mjs <scene> <dir> [qos] [trap]
//  目標事件掛兩個監聽器: 第一個必拋錯, 第二個記錄; 之後做一次收發; 最後於stdout印一行RESULT <json>
//  trap=1時模擬「使用端有全域攔截」(記錄uncaughtException與unhandledRejection而不結束行程)

let scene = process.argv[2]
let dir = process.argv[3]
let qos = Number(process.argv[4] || 1)
let trap = process.argv[5] === '1'

let obs = { first: 0, second: [], uncaught: [], unhandled: [], after: null, notes: {} }

if (trap) {
    process.on('uncaughtException', (err) => obs.uncaught.push(String(err && err.message)))
    process.on('unhandledRejection', (err) => obs.unhandled.push(String(err && err.message)))
}

//本檔建立之net.Server只綁127.0.0.1(測試不連外)
let origListen = net.Server.prototype.listen
net.Server.prototype.listen = function(p, ...args) {
    if (typeof p === 'number' && !args.some((a) => typeof a === 'string')) {
        let cb = args.find((a) => typeof a === 'function')
        return origListen.call(this, p, '127.0.0.1', ...(cb ? [cb] : []))
    }
    return origListen.call(this, p, ...args)
}

let url = 'mqtt://127.0.0.1'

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

let waiters = []
let notify = () => {
    waiters = waiters.filter((w) => {
        if (obs.second.length >= w.n) {
            clearTimeout(w.timer)
            w.resolve(true)
            return false
        }
        return true
    })
}

//pair, 目標事件掛兩個監聽器: 第一個必拋錯, 第二個記錄
let pair = (ev, name, rec) => {
    ev.on(name, () => {
        obs.first++
        throw new Error(`boom-${name}`)
    })
    ev.on(name, (...args) => {
        obs.second.push(rec ? rec(...args) : name)
        notify()
    })
}

//waitSecond, 等第二個監聽器累計收到n次; 逾時只記錄(僅防懸置), 由父行程之斷言判定
let waitSecond = (n, ms = 8000) => {
    if (obs.second.length >= n) {
        return Promise.resolve(true)
    }
    return new Promise((resolve) => {
        let w = { n, resolve, timer: null }
        w.timer = setTimeout(() => {
            obs.notes.timeoutSecond = `waited ${n}, got ${obs.second.length}`
            resolve(false)
        }, ms)
        waiters.push(w)
    })
}

//roundtrip, 其後收發: 以全新之訂閱端與發布端確認伺服端照常運作
let roundtrip = async(port, name = 'rt') => {
    let sub = await startClientConnected({ url, port, clientId: `${name}-sub`, timeReconnect: 200 })
    let pub = await startClientConnected({ url, port, clientId: `${name}-pub`, timeReconnect: 200 })
    await sub.wpc.subscribe(`${name}/t`, 1)
    await pub.wpc.publish(`${name}/t`, 'ok', 1)
    let msgs = await sub.inbox.waitCount(1, 8000)
    obs.after = msgs.map((m) => m.message)
    await sub.wpc.clear()
    await pub.wpc.clear()
}

//rawSocket, 以原始socket送CONNECT, 收到回應後送指定之位元組
let rawSocket = (port, clientId, bytes) => {
    let vh = Buffer.from([0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x3c])
    let cid = Buffer.from(clientId)
    let pl = Buffer.concat([Buffer.from([0x00, cid.length]), cid])
    let pkt = Buffer.concat([Buffer.from([0x10, vh.length + pl.length]), vh, pl])
    let s = net.createConnection({ port, host: '127.0.0.1' })
    s.on('connect', () => s.write(pkt))
    s.once('data', () => {
        if (bytes) {
            s.write(Buffer.from(bytes))
        }
    })
    s.on('error', () => {})
    return s
}

//rawConnack, 送CONNECT(與位元組)後等伺服端關閉該連線; 回'closed'(連上後被關閉)、'refused'(未能連上)、'open'(逾時仍未關閉, 防懸置)
let rawConnack = (port, clientId, bytes, ms = 5000) => {
    return new Promise((resolve) => {
        let s = rawSocket(port, clientId, bytes)
        let connected = false
        s.on('connect', () => {
            connected = true
        })
        let timer = setTimeout(() => {
            s.destroy()
            resolve('open')
        }, ms)
        s.on('close', () => {
            clearTimeout(timer)
            resolve(connected ? 'closed' : 'refused')
        })
    })
}

//客戶端之連線生命週期事件(reconnect、offline、close、error): 先連無人監聽之port, 之後才啟動broker, 同一client其後照常收發
let sceneLifecycle = async(name) => {
    let port = await getFreePort()
    let wpc = new WPubsubClient({ url, port, clientId: `lc-${name}`, timeReconnect: 100 })
    let inbox = makeInbox(wpc)
    pair(wpc, name, (a) => (name === 'error' ? String(a && a.code) : name))
    await waitSecond(name === 'reconnect' ? 2 : 1, 30000)
    let srv = await startServer({ port, storage: `${dir}/db` })
    await waitEvent(wpc, 'connect', { ms: 30000 })
    await wpc.subscribe('after/t', 1)
    await wpc.publish('after/t', 'ok', 1)
    obs.after = (await inbox.waitCount(1, 8000)).map((m) => m.message)
    await wpc.clear()
    await srv.wps.clear()
}

let scenes = {

    'client-connect': async() => {
        let port = await getFreePort()
        let srv = await startServer({ port, storage: `${dir}/db` })
        let wpc = new WPubsubClient({ url, port, clientId: 'c-connect', timeReconnect: 200 })
        let inbox = makeInbox(wpc)
        pair(wpc, 'connect')
        await waitSecond(1)
        await wpc.subscribe('after/t', 1)
        await wpc.publish('after/t', 'ok', 1)
        obs.after = (await inbox.waitCount(1, 8000)).map((m) => m.message)
        await wpc.clear()
        await srv.wps.clear()
    },

    'client-reconnect': async() => {
        await sceneLifecycle('reconnect')
    },

    'client-offline': async() => {
        await sceneLifecycle('offline')
    },

    'client-close': async() => {
        await sceneLifecycle('close')
    },

    'client-error': async() => {
        await sceneLifecycle('error')
    },

    'client-end': async() => {
        let port = await getFreePort()
        let srv = await startServer({ port, storage: `${dir}/db` })
        let wpc = new WPubsubClient({ url, port, clientId: 'c-end', timeReconnect: 200 })
        await waitEvent(wpc, 'connect')
        pair(wpc, 'end')
        await wpc.clear()
        await waitSecond(1)
        obs.notes.cleared = true
        await roundtrip(port)
        await srv.wps.clear()
    },

    //訂閱端之message監聽器每次皆拋錯, 連續3則訊息(各QoS)皆須送達第二個監聽器
    'client-message': async() => {
        let port = await getFreePort()
        let srv = await startServer({ port, storage: `${dir}/db` })
        //記錄server端所見之訂閱與發布QoS, 證明各QoS確實走到對應之協定路徑
        let pubQos = []
        let pmPubQos = new Promise((resolve) => {
            srv.wps.on('publish', (clientId, topic, payload, q) => {
                if (clientId === 'm-pub') {
                    pubQos.push(q)
                    if (pubQos.length === 3) {
                        resolve()
                    }
                }
            })
        })
        srv.wps.on('subscribe', (clientId, subscriptions) => {
            if (clientId === 'm-sub') {
                obs.notes.subQos = subscriptions.map((s) => s.qos)
            }
        })
        let sub = new WPubsubClient({ url, port, clientId: 'm-sub', timeReconnect: 60000 })
        pair(sub, 'message', (m) => m.message)
        await waitEvent(sub, 'connect')
        await sub.subscribe('m/t', qos)
        let pub = await startClientConnected({ url, port, clientId: 'm-pub', timeReconnect: 60000 })
        for (let i = 1; i <= 3; i++) {
            await pub.wpc.publish('m/t', i, qos)
            if (!await waitSecond(i, 5000)) {
                break
            }
        }
        obs.after = obs.second.slice()
        await Promise.race([pmPubQos, new Promise((resolve) => setTimeout(resolve, 5000).unref())]) //僅防懸置, 由父行程斷言筆數
        obs.notes.pubQos = pubQos
        await sub.clear()
        await pub.wpc.clear()
        await srv.wps.clear()
    },

    'server-listen': async() => {
        let port = await getFreePort()
        let wps = new WPubsubServer({ port, storage: `${dir}/db` })
        pair(wps, 'server-listen', (m) => m.port === port)
        await waitSecond(1)
        await roundtrip(port)
        await wps.clear()
    },

    //client-in之監聽器拋錯時, 該連線照常完成, 且該連線之client-error監聽仍有掛上
    'server-client-in': async() => {
        let port = await getFreePort()
        let srv = await startServer({ port, storage: `${dir}/db` })
        pair(srv.wps, 'client-in', (clientId) => clientId)
        let pmErr = waitEvent(srv.wps, 'client-error', { ms: 8000 })
            .then(([clientId]) => clientId)
            .catch(() => 'no-client-error')
        await rawConnack(port, 'raw-in', [0x00, 0x00])
        obs.notes.clientError = await pmErr
        await roundtrip(port)
        await srv.wps.clear()
    },

    'server-client-error': async() => {
        let port = await getFreePort()
        let srv = await startServer({ port, storage: `${dir}/db` })
        pair(srv.wps, 'client-error', (clientId, err) => [clientId, err instanceof Error])
        await rawConnack(port, 'raw-err', [0x00, 0x00])
        await waitSecond(1)
        await roundtrip(port)
        await srv.wps.clear()
    },

    'server-subscribe': async() => {
        let port = await getFreePort()
        let srv = await startServer({ port, storage: `${dir}/db` })
        pair(srv.wps, 'subscribe', (clientId, subscriptions) => `${clientId}:${subscriptions.map((s) => s.topic).join(',')}`)
        await roundtrip(port)
        await waitSecond(1)
        await srv.wps.clear()
    },

    'server-publish': async() => {
        let port = await getFreePort()
        let srv = await startServer({ port, storage: `${dir}/db` })
        pair(srv.wps, 'publish', (clientId, topic, payload) => payload)
        let sub = await startClientConnected({ url, port, clientId: 'p-sub', timeReconnect: 200 })
        let pub = await startClientConnected({ url, port, clientId: 'p-pub', timeReconnect: 200 })
        await sub.wpc.subscribe('p/t', 1)
        for (let i = 1; i <= 3; i++) {
            await pub.wpc.publish('p/t', i, 1)
        }
        obs.after = (await sub.inbox.waitCount(3, 8000)).map((m) => m.message)
        await waitSecond(3)
        await sub.wpc.clear()
        await pub.wpc.clear()
        await srv.wps.clear()
    },

    'server-client-out': async() => {
        let port = await getFreePort()
        let srv = await startServer({ port, storage: `${dir}/db` })
        pair(srv.wps, 'client-out', (clientId) => clientId)
        let c = await startClientConnected({ url, port, clientId: 'o-1', timeReconnect: 200 })
        await c.wpc.clear()
        await waitSecond(1)
        await roundtrip(port)
        await srv.wps.clear()
    },

    //broker之error事件: QoS1/2發布時持久化層之subscriptionsByTopic失敗, aedes對broker發error(該則發布不回確認, 故以原始socket發布)
    'server-broker-error': async() => {
        let proto = Object.getPrototypeOf(aedesPersistenceLevel({}).asyncPersistence)
        let orig = proto.subscriptionsByTopic
        proto.subscriptionsByTopic = async function(topic) {
            if (topic === 'boom/t') {
                throw new Error('persist-down')
            }
            return orig.call(this, topic)
        }
        let port = await getFreePort()
        let srv = await startServer({ port, storage: `${dir}/db` })
        pair(srv.wps, 'broker-error', (err) => String(err && err.message))
        //PUBLISH QoS1, topic 'boom/t', 封包識別碼1, 內容'x'
        let s = rawSocket(port, 'be-raw', [0x32, 0x0b, 0x00, 0x06, 0x62, 0x6f, 0x6f, 0x6d, 0x2f, 0x74, 0x00, 0x01, 0x78])
        await waitSecond(1)
        s.destroy()
        await roundtrip(port)
        await srv.wps.clear()
        proto.subscriptionsByTopic = orig
    },

    //server之error事件: port已被占用
    'server-server-error': async() => {
        let port = await getFreePort()
        let srv = await startServer({ port, storage: `${dir}/db` })
        let wpsB = new WPubsubServer({ port, storage: `${dir}/dbB` })
        pair(wpsB, 'server-error', (err) => String(err && err.code))
        await waitSecond(1)
        await roundtrip(port)
        await wpsB.clear()
        await srv.wps.clear()
    },

    //broker啟動失敗(storage被另一server占用)時, broker-error監聽器拋錯: 該server之連線須被關閉(不得停在暫停狀態), clear可結束
    'server-start-fail': async() => {
        let port = await getFreePort()
        let portB = await getFreePort()
        while (portB === port) {
            portB = await getFreePort()
        }
        let srv = await startServer({ port, storage: `${dir}/db` })
        //server-listen時broker未必已開啟storage; 先完成一次連線, 確保占用storage者為本server
        let first = await startClientConnected({ url, port, clientId: 'sf-first', timeReconnect: 200 })
        await first.wpc.clear()
        let wpsB = new WPubsubServer({ port: portB, storage: `${dir}/db` })
        pair(wpsB, 'broker-error', (err) => err instanceof Error)
        await waitSecond(1)
        obs.notes.socket = await rawConnack(portB, 'raw-fail', null, 4000)
        obs.notes.clear = await Promise.race([
            wpsB.clear().then(() => 'ok', (err) => `rejected:${err && err.message}`),
            new Promise((resolve) => setTimeout(() => resolve('pending'), 5000).unref()),
        ])
        //clear之後該port不得仍在監聽(本行程結束前以process.exit收尾, 殘留之監聽不會自行現形)
        obs.notes.afterClear = await rawConnack(portB, 'raw-after', null, 10000)
        await roundtrip(port)
        await srv.wps.clear()
    },

    //procFun之async監聽器拋錯: 遠端收到錯誤回覆, 行程照常
    'comu-procfun-async': async() => {
        let port = await getFreePort()
        let srv = await startServer({ port, storage: `${dir}/db` })
        let svc = new WPubsubClientComu('svc-c', ['f'], { url, port, clientId: 'svc-c-1', timeReconnect: 200 })
        svc.on('procFun', async({ input, pm }) => {
            if (input.k === 'boom') {
                obs.first++
                throw new Error('boom-async')
            }
            pm.resolve(`ok:${input.k}`)
        })
        svc.on('procFun', ({ input }) => {
            obs.second.push(input.k)
        })
        await waitServerSubscribed(srv, 'svc-c-1', 'svc-c:f', 8000)
        let req = new WPubsubClientComu('svc-r', [], { url, port, clientId: 'req-c-1', timeReconnect: 200 })
        obs.notes.reply = await req.reqServiceFunc('svc-c', 'f', { k: 'boom' }, { timeout: 5000 })
            .then((v) => ({ ok: v }), (err) => ({ err }))
        obs.after = await req.reqServiceFunc('svc-c', 'f', { k: 'next' }, { timeout: 5000 })
        await req.clear()
        await svc.clear()
        await srv.wps.clear()
    },

}

//安全上限: 仍有未釋放之資源而不結束時以代碼3結束(unref之計時器不撐住行程)
setTimeout(() => {
    process.stdout.write(`RESULT ${JSON.stringify({ ...obs, hang: true })}\n`, () => process.exit(3))
}, 50000).unref()

try {
    await scenes[scene]()
}
catch (err) {
    obs.notes.sceneError = String(err && err.message ? err.message : err)
}

//讓可能之uncaughtException與unhandledRejection先行發生
await new Promise((resolve) => setImmediate(resolve))
await new Promise((resolve) => setImmediate(resolve))

process.stdout.write(`RESULT ${JSON.stringify(obs)}\n`, () => process.exit(0))
