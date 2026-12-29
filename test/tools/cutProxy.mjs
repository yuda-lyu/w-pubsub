import net from 'net'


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

    let forward = (dir, from, to) => {
        from.on('data', (d) => {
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
