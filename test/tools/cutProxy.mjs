import net from 'net'
import { splitPackets } from './mqttRaw.mjs'


//startCutProxy, 用戶端與broker間之TCP轉送(皆127.0.0.1), 供測試使連線停在指定之階段後中斷:
//up、down為false時丟棄該方向(用戶端→broker、broker→用戶端)之位元組; open為false時收到新連線即關閉(用戶端維持離線)
//waitDrop(dir)等待該方向自呼叫pass(dir, false)起丟棄過資料, 逾時僅為防止懸置
async function startCutProxy(portTo) {
    let host = '127.0.0.1'
    let flow = { up: true, down: true }
    let dropped = { up: 0, down: 0 }
    let open = true
    let socks = new Set()
    let checks = new Set()

    //rule, cutAt所設之條件(未設者null); rest, 設條件後該方向尚未湊成完整封包之位元組
    let rule = null

    //deads, 已由cutAt中斷之連線兩側: restore()之後才讀到之殘留位元組不得再轉送
    let deads = new WeakSet()

    let forward = (dir, from, to) => {
        from.on('data', (d) => {
            if (deads.has(from)) {
                return
            }
            if (rule && rule.dir === dir) {
                forwardUntil(from, to, d)
                return
            }
            if (flow[dir]) {
                to.write(d)
                return
            }
            dropped[dir] += d.length
            for (let check of [...checks]) {
                check()
            }
        })
    }

    //forwardUntil, 逐一封包轉送, 遇指定型別者即中斷並維持離線: when為before者該封包不送達, 為after者送達後才中斷
    let forwardUntil = (from, to, d) => {
        let { packets, rest } = splitPackets(Buffer.concat([rule.rest, d]))
        rule.rest = rest
        for (let p of packets) {
            if (p[0] >> 4 !== rule.type || --rule.nth > 0) {
                to.write(p)
                continue
            }
            let { when, resolve } = rule
            rule = null
            open = false
            deads.add(from)
            deads.add(to)
            if (when === 'after') {
                to.end(p) //對方讀完後自行關閉, 兩側隨之關閉
            }
            else {
                to.destroy()
            }
            resolve()
            return
        }
    }

    let server = net.createServer((a) => {
        if (!open) {
            a.on('error', () => {})
            a.destroy()
            return
        }
        let b = net.connect(portTo, host)
        for (let [s, other] of [[a, b], [b, a]]) {
            socks.add(s)
            s.on('error', () => {})
            s.on('close', () => {
                socks.delete(s)
                other.destroy()
            })
        }
        forward('up', a, b)
        forward('down', b, a)
    })
    await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, host, resolve)
    })

    let pass = (dir, b) => {
        flow[dir] = b
        dropped[dir] = 0
    }

    let waitDrop = (dir, ms = 10000) => new Promise((resolve, reject) => {
        let timer = null
        let check = () => {
            if (dropped[dir] > 0) {
                clearTimeout(timer)
                checks.delete(check)
                resolve()
            }
        }
        timer = setTimeout(() => {
            checks.delete(check)
            reject(new Error(`GUARD(cutProxy之${dir}於${ms}ms內未丟棄任何資料)`))
        }, ms)
        checks.add(check)
        check()
    })

    return {
        port: server.address().port,
        pass,
        waitDrop,
        //cutAt, 於dir方向遇第nth個型別type(MQTT封包型別: 3為PUBLISH, 5為PUBREC, 6為PUBREL, 7為PUBCOMP)之封包時, 於其送達之前(when為before)或之後(after)中斷並維持離線, 直到restore();
        //須於用戶端連線之前呼叫(封包自連線之起點切分), 回傳之Promise於中斷時完成
        cutAt: (dir, type, when, nth) => new Promise((resolve) => {
            rule = { dir, type, when, nth, resolve, rest: Buffer.alloc(0) }
        }),
        //setTarget, 其後之新連線改轉送至另一埠
        setTarget: (port) => {
            portTo = port
        },
        //cut, 中斷現有連線並維持離線, 直到restore()
        cut: () => {
            open = false
            for (let s of [...socks]) {
                s.destroy()
            }
        },
        restore: () => {
            pass('up', true)
            pass('down', true)
            open = true
        },
        close: () => new Promise((resolve) => {
            for (let s of [...socks]) {
                s.destroy()
            }
            server.close(() => resolve())
        }),
    }
}


export {
    startCutProxy
}
