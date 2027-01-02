import assert from 'assert/strict'
import net from 'net'
import WPubsubClient from '../src/WPubsubClient.mjs'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import { getTmpDir, cleanDir, guardPm, startServer, waitEvent } from './tools/pubsubTestHelper.mjs'


//spec(src/WPubsubClient.mjs jsdoc; sgud/rule/rulebook_client.md R-CLIENT-14):
//  連線未獲接受即中斷者(對端接受連線後隨即關閉、WebSocket握手被拒等), 於每一段連不上之期間以error事件通知一次固定訊息, 先於該次之close事件, 其後照常重連
//  已有其他錯誤者(連線被拒、token不符)不另通知; 上線後才中斷者不通知
//埠: 伺服端8791, 其餘由listen(0)取得


let host = '127.0.0.1'
let port = 8791 //各測試檔須使用不同port
let token = 'tk-unaccepted'
let message = 'connection is closed before it is accepted, will reconnect'


describe('api-client-unaccepted', function() {

    this.timeout(60000)

    let dir = getTmpDir('api-client-unaccepted')
    let closers = []

    after(function() {
        cleanDir(dir)
    })

    afterEach(async function() {
        for (let f of closers.splice(0).reverse()) {
            await f()
        }
    })

    //startGate, 起一個於伺服端之前之轉送者, 回傳{ port, n, pass, drop }: n為收到之連線數; pass為false時不接受連線(ws者對升級請求回401, 其餘接受後隨即關閉), 為true時轉送; drop()正常關閉目前全部連線
    async function startGate(ws) {
        let socks = []
        let g = { n: 0, pass: false, drop: () => socks.forEach((sock) => sock.end()) }
        let server = net.createServer((sock) => {
            g.n++
            socks.push(sock)
            sock.on('error', () => {})
            if (g.pass) {
                let up = net.connect(port, host)
                socks.push(up)
                up.on('error', () => {})
                sock.pipe(up).pipe(sock)
            }
            else if (ws) {
                sock.once('data', () => sock.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'))
            }
            else {
                sock.end()
            }
        })
        await new Promise((resolve) => server.listen(0, host, resolve))
        g.port = server.address().port
        closers.push(() => new Promise((resolve) => {
            socks.forEach((sock) => sock.destroy())
            server.close(resolve)
        }))
        return g
    }

    //track, 依序記錄各事件之名稱, 回傳{ log, errs, wait(name, n) }
    function track(wpc) {
        let r = { wpc, log: [], errs: [] }
        for (let name of ['connect', 'close', 'error']) {
            wpc.on(name, (err) => {
                r.log.push(name)
                if (name === 'error') {
                    r.errs.push(err)
                }
            })
        }
        r.wait = (name, n) => guardPm((async() => {
            while (r.log.filter((v) => v === name).length < n) {
                await waitEvent(wpc, name)
            }
        })(), 20000, `${name}第${n}次`)
        closers.push(() => guardPm(wpc.clear(), 10000, 'client之clear'))
        return r
    }

    let client = (opt) => track(new WPubsubClient({ url: `mqtt://${host}`, token, timeReconnect: 100, ...opt }))

    for (let [ws, name] of [[true, 'WebSocket, 握手被反向代理拒絕(401)'], [false, 'TCP, 對端接受連線後隨即關閉']]) {

        it(`T-UNACC-01 ${name}: 反覆連不上之期間以error事件通知恰一次, 先於該次之close事件; 每次嘗試仍各有close事件並重連`, async function() {
            let g = await startGate(ws)
            let c = client({ url: `${ws ? 'ws' : 'mqtt'}://${host}`, port: g.port })
            await c.wait('close', 3)
            assert.deepEqual(c.log.slice(0, 4), ['error', 'close', 'close', 'close'])
            assert.ok(g.n >= 3)
            assert.equal(c.errs[0] instanceof Error, true)
            assert.equal(c.errs[0].message, message)
        })

        it(`T-UNACC-02 ${name}: 於error監聽器內呼叫clear()者, 其後不再連線亦不再通知`, async function() {
            let g = await startGate(ws)
            let wpc = new WPubsubClient({ url: `${ws ? 'ws' : 'mqtt'}://${host}`, port: g.port, token, timeReconnect: 100 })
            let pm = new Promise((resolve) => wpc.once('error', () => resolve(wpc.clear())))
            let c = track(wpc)
            await guardPm(pm, 10000, 'clear')
            await new Promise((resolve) => setTimeout(resolve, 500)) //重連間隔之5倍
            assert.deepEqual([g.n, c.errs.length], [1, 1])
        })

    }

    it('T-UNACC-03 上線後才中斷者不通知, 其後又連不上者再通知一次', async function() {
        let srv = await startServer({ port, host, storage: `${dir}/db`, tokens: [token] })
        closers.push(() => guardPm(srv.wps.clear(), 10000, 'server之clear'))
        let g = await startGate(false)
        let c = client({ port: g.port })
        await c.wait('close', 2)
        g.pass = true
        await c.wait('connect', 1)
        let i = c.log.length
        assert.equal(c.log.filter((v) => v === 'error').length, 1)
        g.pass = false
        g.drop()
        await c.wait('close', c.log.filter((v) => v === 'close').length + 3)
        assert.deepEqual(c.log.slice(i, i + 4), ['close', 'error', 'close', 'close'])
        assert.deepEqual(c.errs.map((err) => err.message), [message, message])
    })

    it('T-UNACC-04 已有其他錯誤者不另通知: 連線被拒、token不符', async function() {
        let srv = await startServer({ port, host, storage: `${dir}/db2`, tokens: [token] })
        closers.push(() => guardPm(srv.wps.clear(), 10000, 'server之clear'))
        for (let [opt, want, n] of [
            [{ port: 1 }, /ECONNREFUSED/, 2],
            [{ port: 1, url: `ws://${host}` }, /ECONNREFUSED/, 2],
            [{ port, token: 'bad' }, /Connection refused: Bad username or password/, 1], //token不符者不自行重連
        ]) {
            let c = client(opt)
            await c.wait('close', n)
            assert.deepEqual(c.log.slice(0, n * 2), Array.from({ length: n }, () => ['error', 'close']).flat())
            c.errs.forEach((err) => assert.match(`${err.code} ${err.message}`, want))
        }
    })

    it('T-UNACC-05 服務調用(WPubsubClientComu)之用戶端亦以error事件通知', async function() {
        let g = await startGate(false)
        let c = track(new WPubsubClientComu('unaccepted-svc', [], { url: `mqtt://${host}`, port: g.port, token, timeReconnect: 100 }))
        await c.wait('close', 2)
        assert.deepEqual(c.log.slice(0, 3), ['error', 'close', 'close'])
        assert.equal(c.errs[0].message, message)
    })

})
