import { startServer, captureBroker, guardPm } from './pubsubTestHelper.mjs'
import { bindLoopback, getFreePort, settle, armSafety, finish } from './childCommon.mjs'
import { encPacket, encField, encConnect, encPublish1, openRaw } from './mqttRaw.mjs'


//childDrain, 供api-broker-drain.test.mjs以子行程執行: 本行程不掛uncaughtException與unhandledRejection之處理器, 故任何逃逸之錯誤皆表現為行程結束(離開碼不為0, 無RESULT行);
//一個不讀取資料之訂閱者使broker同時派發中之訊息達其上限(aedes之concurrency, 100), 其後發布之n則無訂閱者之訊息即在broker內排隊; 該訂閱者中斷時, 排隊者一次排空
//情境結束後印一行RESULT <json>
//用法: node childDrain.mjs <dir> <n>

let dir = process.argv[2]
let n = Number(process.argv[3])
let host = '127.0.0.1'

bindLoopback()

let obs = { n, nQueued: 0, nLeft: null, acked: false, after: null, errors: [], clearRes: null }
armSafety(() => obs, 25000)

//until, 以事件迴圈逐輪檢查直到成立(僅以逾時防止懸置)
let until = async(f, desc) => {
    let t = Date.now()
    while (!f()) {
        if (Date.now() - t > 15000) {
            throw new Error(`timeout: ${desc}`)
        }
        await new Promise((resolve) => setTimeout(resolve, 5))
    }
}

let encPublish0 = (topic, payload) => encPacket(0x30, Buffer.concat([encField(topic), payload]))
let encSubscribe = (id, topic) => encPacket(0x82, Buffer.concat([Buffer.from([0, id]), encField(topic), Buffer.from([0])]))

let port = await getFreePort()
let cap = captureBroker()
let srv = await startServer({ port, host, storage: `${dir}/db` })
let broker = await cap.ready()
srv.wps.on('broker-error', (err) => obs.errors.push(String(err?.message)))

let connect = async(clientId) => {
    let c = await openRaw(port)
    c.write(encConnect({ clientId }))
    await c.waitBytes(4)
    return c
}

//不讀取資料之訂閱者
let slow = await connect('drain-slow')
slow.write(encSubscribe(1, 'big'))
await slow.waitBytes(9)
slow.sock.pause()

//占滿派發名額: 傳輸緩衝區填滿後, 其後各則皆等待寫出; 發布至有訊息開始排隊為止
let filler = await connect('drain-filler')
let big = encPublish0('big', Buffer.alloc(65536, 'b'))
for (let i = 0; i < 400 && broker.mq.length === 0; i++) {
    filler.write(big)
    await until(() => filler.sock.writableLength < 1048576 || broker.mq.length > 0, '發布端寫出')
}
await until(() => broker.mq.length > 0, '派發名額占滿')

//n則無訂閱者之訊息排隊: 每一連線須待前一段處理完才再讀取, 故分由數條連線各送至多5000則
let pub = await connect('drain-pub')
let pubs = []
let base = broker.mq.length
let one = encPublish0('t', Buffer.alloc(0))
for (let i = 0; i < n; i += 5000) {
    let p = await connect(`drain-pub-${i}`)
    p.write(Buffer.concat(Array.from({ length: Math.min(5000, n - i) }, () => one)))
    pubs.push(p)
}
await until(() => broker.mq.length >= base + n, '訊息排隊')
obs.nQueued = broker.mq.length - base

//訂閱者中斷, 派發名額一次釋放
slow.sock.destroy()
await until(() => broker.mq.length === 0, '排空')
obs.nLeft = broker.mq.length

//其後照常收發
pub.write(encPublish1('t', 7, 'after'))
obs.acked = (await pub.waitBytes(8)).subarray(4).equals(Buffer.from([0x40, 2, 0, 7]))
let sub = await connect('drain-sub')
sub.write(encSubscribe(1, 'z'))
await sub.waitBytes(9)
pub.write(encPublish0('z', Buffer.from('ok')))
obs.after = (await sub.waitBytes(9 + 7)).subarray(-2).toString()

for (let c of [filler, pub, sub, ...pubs]) {
    c.sock.destroy()
}
cap.restore()
obs.clearRes = await settle(guardPm(srv.wps.clear(), 15000, 'clear'), 16000)
await finish(obs)
