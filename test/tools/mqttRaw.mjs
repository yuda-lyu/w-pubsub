import net from 'net'
import { guardPm } from './pubsubTestHelper.mjs'


//mqttRaw, 以原始位元組組出MQTT 3.1.1封包並經TCP收送(不經mqtt.js與mqtt-packet): 供量測封包之線上大小、送出未完成之封包、觀察伺服端回覆之位元組數


//encRemLen, 剩餘長度之可變長度編碼(每位元組7位元, 至多4位元組)
function encRemLen(n) {
    let bs = []
    do {
        let b = n % 128
        n = Math.floor(n / 128)
        bs.push(n > 0 ? b | 128 : b)
    } while (n > 0)
    return Buffer.from(bs)
}


//encField, 2位元組長度加內容
function encField(v) {
    let b = Buffer.isBuffer(v) ? v : Buffer.from(v)
    return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b])
}


//encPacket, 固定標頭(首位元組與剩餘長度)加本體
function encPacket(first, body) {
    return Buffer.concat([Buffer.from([first]), encRemLen(body.length), body])
}


//encConnect, CONNECT(keepalive為0); clean為false者保留session, username與password未給者不帶該欄, will為{ topic, payload }
function encConnect({ clientId, username, password, will, clean = true }) {
    let flags = clean ? 2 : 0
    let fields = [encField(clientId)]
    if (will) {
        flags |= 4
        fields.push(encField(will.topic), encField(will.payload))
    }
    if (username !== undefined) {
        flags |= 128
        fields.push(encField(username))
    }
    if (password !== undefined) {
        flags |= 64
        fields.push(encField(password))
    }
    return encPacket(0x10, Buffer.concat([encField('MQTT'), Buffer.from([4, flags, 0, 0]), ...fields]))
}


//encPublish1, QoS 1之PUBLISH
function encPublish1(topic, id, payload) {
    return encPacket(0x32, Buffer.concat([encField(topic), Buffer.from([id >> 8, id & 255]), Buffer.from(payload)]))
}


//encPublish1Size, 線上大小恰為size位元組之QoS 1 PUBLISH(以a補足payload)
function encPublish1Size(topic, id, size) {
    for (let nLen of [1, 2, 3, 4]) {
        let n = size - 1 - nLen - 2 - Buffer.byteLength(topic) - 2
        if (n < 0) {
            continue
        }
        let b = encPublish1(topic, id, 'a'.repeat(n))
        if (b.length === size) {
            return b
        }
    }
    throw new Error(`encPublish1Size: 無法組出${size}位元組之封包`)
}


//openRaw, 建立TCP連線, 回傳{ sock, write, bytes(已收到之全部位元組), isClosed, waitBytes(n), waitClose }
async function openRaw(port, ms = 15000) {
    let sock = net.connect({ port, host: '127.0.0.1' })
    let bufs = []
    let closed = false
    let checks = new Set()
    let run = () => {
        for (let f of checks) {
            f()
        }
    }
    sock.on('error', () => {})
    sock.on('data', (b) => {
        bufs.push(b)
        run()
    })
    let pmClose = new Promise((resolve) => {
        sock.on('close', () => {
            closed = true
            run()
            resolve()
        })
    })
    await guardPm(new Promise((resolve) => sock.once('connect', resolve)), ms, 'TCP連線')
    let bytes = () => Buffer.concat(bufs)
    return {
        sock,
        write: (b) => sock.write(b),
        bytes,
        isClosed: () => closed,
        //waitBytes, 等到累計收到n位元組; 連線先關閉者拋錯
        waitBytes: (n) => guardPm(new Promise((resolve, reject) => {
            let f = () => {
                if (bytes().length >= n) {
                    checks.delete(f)
                    resolve(bytes())
                }
                else if (closed) {
                    checks.delete(f)
                    reject(new Error(`連線已關閉, 只收到${bytes().length}位元組`))
                }
            }
            checks.add(f)
            f()
        }), ms, `收到${n}位元組`),
        waitClose: () => guardPm(pmClose, ms, '連線關閉'),
    }
}


//splitPackets, 將連續之位元組依固定標頭切為完整之封包, 回傳{ packets, rest(末段未完成者) }
function splitPackets(buf) {
    let packets = []
    while (buf.length >= 2) {
        let n = 0
        let i = 1
        let done = false
        for (let mul = 1; i < buf.length && i <= 4 && !done; i++, mul *= 128) {
            n += (buf[i] & 127) * mul
            done = buf[i] < 128
        }
        if (!done || buf.length < i + n) {
            break
        }
        packets.push(buf.subarray(0, i + n))
        buf = buf.subarray(i + n)
    }
    return { packets, rest: buf }
}


export {
    encPacket,
    encRemLen,
    encField,
    encConnect,
    encPublish1,
    encPublish1Size,
    splitPackets,
    openRaw
}
