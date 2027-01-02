import assert from 'assert/strict'
import fs from 'fs'
import net from 'net'
import WPubsubServer from '../src/WPubsubServer.mjs'
import { getTmpDir, cleanDir, guardPm, captureBroker, startServer, startClient, startClientConnected, waitEvent, waitServerSubscribed } from './tools/pubsubTestHelper.mjs'
import { encConnect, encField, encPacket, openRaw } from './tools/mqttRaw.mjs'
import { withStallClock } from './tools/stallClock.mjs'


//spec(src/WPubsubServer.mjs jsdoc之opt.stallTimeoutMs; sgud/rule/rulebook_broker.md R-BROKER-15):
//  待送給用戶端之資料連續opt.stallTimeoutMs毫秒沒有任何進度之連線會被中斷, 並以'client-error'通知(訊息為'drain timeout'); 有進度者不論送多久皆不中斷
//  用戶端自行重連; 指定clientId者, 尚未確認之QoS 1、2訊息於重連後補收
//  opt.stallTimeoutMs為1~2147483647之整數(可為數字字串), 未給者20000, 給了而無效即拒絕建構
//  中斷時於opt.debug為true者以固定訊息提示, 每行程一次; clear()後沒有檢查用之計時器


let KB = 1024
let host = '127.0.0.1'
let port = 8790 //各測試檔須使用不同port
let token = 'tk-stall'


//until, 等到f()成立, 逾時僅為防止懸置
async function until(f, desc, ms = 20000) {
    let t = Date.now()
    while (!f()) {
        if (Date.now() - t > ms) {
            throw new Error(`timeout waiting ${desc} in ${ms}ms`)
        }
        await new Promise((resolve) => setTimeout(resolve, 10))
    }
}


//encSubscribe, 單一主題(QoS 1)之SUBSCRIBE
function encSubscribe(topic) {
    return encPacket(0x82, Buffer.concat([Buffer.from([0, 1]), encField(topic), Buffer.from([1])]))
}


//encPublish0, QoS 0之PUBLISH
function encPublish0(topic, payload) {
    return encPacket(0x30, Buffer.concat([encField(topic), payload]))
}


describe('api-stall', function() {

    this.timeout(60000)

    let dir = getTmpDir('api-stall')
    let nStorage = 0
    let closers = []

    before(function() {
        cleanDir(dir)
        fs.mkdirSync(dir, { recursive: true })
    })

    after(function() {
        cleanDir(dir)
    })

    afterEach(async function() {
        for (let f of closers.splice(0).reverse()) {
            await f()
        }
    })

    //newServer, 起伺服端, 回傳{ srv, broker, publish }; publish由broker直接發布(不占用任何用戶端之連線)
    async function newServer(opt = {}) {
        let cap = captureBroker()
        let srv = null
        try {
            srv = await startServer({ port, host, storage: `${dir}/db${++nStorage}`, tokens: [token], ...opt })
            closers.push(() => guardPm(srv.wps.clear(), 15000, 'server之clear'))
            let broker = await cap.ready()
            return { srv, broker, publish: (topic, payload, qos = 0) => broker.publish({ cmd: 'publish', topic, payload, qos, retain: false }, () => {}) }
        }
        finally {
            cap.restore()
        }
    }

    //openSub, 以原始連線登入並訂閱topic, 回傳{ raw, conn }; conn為伺服端之該連線
    async function openSub({ broker }, clientId, topic, connectOpt = {}) {
        let raw = await openRaw(port)
        closers.push(() => raw.sock.destroy())
        raw.write(encConnect({ clientId, username: token, ...connectOpt }))
        await raw.waitBytes(4)
        raw.write(encSubscribe(topic))
        await raw.waitBytes(9)
        return { raw, conn: broker.clients[clientId].conn }
    }

    //fill, 使該連線不再讀取, 並每次發布n則各100KB之訊息, 至雙方之緩衝皆滿(送往該連線之資料不再增減而仍有未送出者)後返回; 緩衝之大小依平台而異
    async function fill(s, sub, n = 300) {
        sub.raw.sock.pause()
        let sent = 0
        do {
            for (let i = 0; i < n; i++) {
                s.publish('big', Buffer.alloc(100 * KB, 'b'))
            }
            sent += n
            await settled(sub)
        } while (sub.conn.bytesWritten >= sent * 100 * KB)
    }

    //settled, 等到送往該連線之資料不再增減
    async function settled(sub) {
        let last = -1
        let same = 0
        await until(() => {
            same = sub.conn.bytesWritten === last ? same + 1 : 0
            last = sub.conn.bytesWritten
            return same >= 15 && last > 100 * KB
        }, '資料不再送出')
    }

    it('T-STALL-01: 完全不讀取者於時限後被中斷並以client-error通知, 其他用戶端照常收發', async function() {
        let s = await newServer({ stallTimeoutMs: 2000 })
        let good = await startClientConnected({ url: `mqtt://${host}`, port, token })
        closers.push(() => good.wpc.clear())
        await good.wpc.subscribe('ok', 1)
        let bad = await openSub(s, 'stall-bad', 'big')
        await fill(s, bad)
        assert.equal(s.broker.mq.current, s.broker.mq.concurrency, '前提')
        assert.equal(bad.conn.destroyed, false)
        good.wpc.publish('ok', 'hello', 1)
        await good.inbox.waitCount(1, 15000)
        assert.deepEqual(good.inbox.msgs, [{ topic: 'ok', message: 'hello' }])
        assert.equal(bad.conn.destroyed, true)
        await until(() => s.broker.mq.current === 0, 'broker無待辦')
        assert.deepEqual(s.srv.errors.map((e) => [e.type, e.clientId, e.err.message]), [['client-error', 'stall-bad', 'drain timeout']])
        assert.deepEqual(s.srv.events.filter((e) => e.type === 'client-out').map((e) => e.clientId), ['stall-bad'])
    })

    it('T-STALL-02: 讀得慢而有進度者: 傳送總時長為時限之3倍以上仍不中斷, 內容完整, 其後照常收訊', async function() {
        let ms = 2000
        let s = await newServer({ stallTimeoutMs: ms })
        let { raw, conn } = await openSub(s, 'stall-slow', 'big')

        //aedes自身之時限須關閉: 其預設60000毫秒且不看進度, 本案之傳送不足該時間
        assert.equal(s.broker.opts.drainTimeout, 0)

        //每50毫秒至多讀取100KB(約每秒2MB)
        let left = 0
        raw.sock.pause()
        raw.sock.on('data', (b) => {
            left -= b.length
            if (left <= 0) {
                raw.sock.pause()
            }
        })
        let timer = setInterval(() => {
            left = Math.min(left, 0) + 100 * KB
            if (left > 0) {
                raw.sock.resume()
            }
        }, 50)
        let body = Buffer.from(Uint8Array.from({ length: 14 * KB * KB }, (v, i) => (i * 7 + (i >> 8)) & 255))
        let want = encPublish0('big', body)
        let n = 0
        raw.sock.on('data', (b) => {
            n += b.length
        })
        let t = Date.now()
        try {
            s.publish('big', body)
            await until(() => n >= want.length || conn.destroyed, '收完', 50000)
        }
        finally {
            clearInterval(timer)
        }
        assert.ok(Date.now() - t >= ms * 3, `前提: 傳送費時${Date.now() - t}毫秒`)
        assert.equal(conn.destroyed, false)
        left = Infinity
        raw.sock.resume()
        let tail = encPublish0('big', Buffer.from('tail'))
        s.publish('big', Buffer.from('tail'))
        let got = (await raw.waitBytes(9 + want.length + tail.length)).subarray(9)
        assert.ok(got.equals(Buffer.concat([want, tail])), '內容與次序不變')
        assert.deepEqual(s.srv.errors, [])
    })

    it('T-STALL-06: 一條連線有大量資料未送完時, 其他用戶端照常收發; 該連線恢復讀取後全部送達而次序不變', async function() {
        let s = await newServer({ stallTimeoutMs: 2147483647 })
        let good = await startClientConnected({ url: `mqtt://${host}`, port, token })
        closers.push(() => good.wpc.clear())
        await good.wpc.subscribe('ok', 1)
        let slow = await openSub(s, 'stall-slow', 'big')

        //不讀取而逐則發布至broker之待辦達上限
        let mq = s.broker.mq
        let bodies = []
        slow.raw.sock.pause()
        while (mq.current < mq.concurrency) {
            let b = Buffer.from(`${bodies.length}-`.padEnd(200 * KB, 'x'))
            bodies.push(b)
            s.publish('big', b)
            await new Promise((resolve) => setTimeout(resolve, 5))
        }
        let want = Buffer.concat(bodies.map((b) => encPublish0('big', b)))

        //讀取至待辦減少後不再讀取, 此時大部分尚未送出
        let n = 0
        let stopped = false
        slow.raw.sock.on('data', (b) => {
            n += b.length
            if (!stopped && mq.current < mq.concurrency) {
                stopped = true
                slow.raw.sock.pause()
            }
        })
        slow.raw.sock.resume()
        await until(() => stopped, '停止讀取')
        await settled(slow)
        assert.ok(want.length - slow.conn.bytesWritten > 5 * KB * KB, `前提: 尚有${want.length - slow.conn.bytesWritten}位元組未送出`)
        good.wpc.publish('ok', 'hello', 1)
        await good.inbox.waitCount(1, 10000)
        slow.raw.sock.resume()
        await until(() => n >= want.length || slow.conn.destroyed, '收完')
        let got = (await slow.raw.waitBytes(9 + want.length)).subarray(9)
        assert.ok(got.equals(want), '內容與次序不變')
        assert.deepEqual(s.srv.errors, [])
    })

    it('T-STALL-03: 本套件之用戶端(指定clientId)被中斷: 自行重連, 尚未確認之QoS 1訊息補收, 其後照常收訊', async function() {
        let s = await newServer({ stallTimeoutMs: 1000 })
        let ups = []

        //front, 用戶端與伺服端之間之轉送者, 供停止讀取伺服端送來之資料
        let front = net.createServer((sock) => {
            let up = net.connect(port, host)
            ups.push(up)
            for (let [a, b] of [[sock, up], [up, sock]]) {
                a.on('error', () => {})
                a.on('close', () => b.destroy())
                a.on('data', (d) => b.write(d))
            }
        })
        await new Promise((resolve) => front.listen(0, host, resolve))
        closers.push(() => new Promise((resolve) => {
            ups.forEach((up) => up.destroy())
            front.close(resolve)
        }))
        let c = startClient({ url: `mqtt://${host}`, port: front.address().port, token, clientId: 'stall-own', timeReconnect: 200 })
        closers.push(() => guardPm(c.wpc.clear(), 10000, 'client之clear'))
        await waitEvent(c.wpc, 'connect')
        await c.wpc.subscribe('big', 1)
        await waitServerSubscribed(s.srv, 'stall-own', 'big')
        let conn = s.broker.clients['stall-own'].conn
        ups[0].pause()
        let pub = await startClientConnected({ url: `mqtt://${host}`, port, token })
        closers.push(() => pub.wpc.clear())
        let ids = Array.from({ length: 30 }, (v, i) => i)
        ids.forEach((id) => pub.wpc.publish('big', { id, v: 'x'.repeat(100 * KB) }, 1))
        let pmAgain = waitEvent(c.wpc, 'connect')
        await until(() => conn.destroyed, '由伺服端中斷')
        assert.ok(c.inbox.msgs.length < ids.length, '前提: 中斷時仍有未送達者')
        ups[0].resume() //恢復讀取, 才得知伺服端已中斷
        await pmAgain
        let has = (id) => c.inbox.msgs.some((m) => m.message.id === id)
        await until(() => ids.every(has), '全部補收')
        await pub.wpc.publish('big', { id: 'after' }, 1)
        await c.inbox.waitMatch((m) => m.message.id === 'after')

        //中斷時仍在送出之各則QoS 1訊息, aedes另各以'connection closed'通知(其後由session補送)
        assert.deepEqual(s.srv.errors.map((e) => [e.clientId, e.err.message]).filter((v) => v[1] !== 'connection closed'), [['stall-own', 'drain timeout']])
    })

    //以下各情形之時限為最大值, 故結果與時限無關
    for (let [what, act, connectOpt] of [
        ['用戶端中斷連線', (sub) => sub.raw.sock.destroy()],
        ['保留session(clean為false)之用戶端離線', (sub) => sub.raw.sock.destroy(), { clean: false }],
        ['以同一clientId之另一連線接手', async(sub) => {
            let raw = await openRaw(port)
            closers.push(() => raw.sock.destroy())
            raw.write(encConnect({ clientId: 'stall-slot', username: token }))
        }],
    ]) {
        it(`T-STALL-04: 待送之資料未送完時${what}: 伺服端無殘留之待辦, 其他用戶端照常收發`, async function() {
            let s = await newServer({ stallTimeoutMs: 2147483647 })
            let sub = await openSub(s, 'stall-slot', 'big', connectOpt)
            await fill(s, sub)
            assert.equal(s.broker.mq.current, s.broker.mq.concurrency, '前提')
            await act(sub)
            await until(() => s.broker.mq.current === 0, 'broker無待辦')
            let good = await startClientConnected({ url: `mqtt://${host}`, port, token })
            closers.push(() => good.wpc.clear())
            await good.wpc.subscribe('ok', 1)
            await good.wpc.publish('ok', 'hello', 1)
            await good.inbox.waitCount(1, 10000)
        })
    }

    for (let [what, act] of [
        ['送出DISCONNECT', (raw) => raw.write(Buffer.from([0xe0, 0]))],
        ['只結束本端之送出', (raw) => raw.sock.end()],
    ]) {
        it(`T-STALL-05: 用戶端${what}而不再讀取: 至遲於時限後中斷, 伺服端無殘留之待辦`, async function() {
            let s = await newServer({ stallTimeoutMs: 1500 })
            let sub = await openSub(s, 'stall-bye', 'big')
            await fill(s, sub, 50)
            act(sub.raw)
            await until(() => sub.conn.destroyed, '由伺服端中斷')
            await until(() => s.broker.mq.current === 0 && s.broker.clients['stall-bye'] === undefined, 'broker無待辦')
        })
    }

    //withStalled, 以stallTimeoutMs為value起伺服端, 使一條連線之待送資料停住, 其後之時間由測試推進(clock); 檢查之間隔至多1000毫秒, 其餘計時器(如aedes之keepalive檢查)不接管
    async function withStalled(extra, fn) {
        await withStallClock(async(clock) => {
            let s = await newServer(extra)
            let sub = await openSub(s, 'stall-clock', 'big')
            await fill(s, sub, 20)
            await fn(clock, sub.conn, s)
            sub.raw.sock.destroy()
            await guardPm(s.srv.wps.clear(), 15000, 'server之clear')
        }, (delay) => delay <= 1000)
    }

    for (let [label, extra, ms] of [
        ['未給', {}, 20000],
        ['undefined', { stallTimeoutMs: undefined }, 20000],
        ['null', { stallTimeoutMs: null }, 20000],
        ['1(下限)', { stallTimeoutMs: 1 }, 1],
        ['1500', { stallTimeoutMs: 1500 }, 1500],
        ['數字字串30000', { stallTimeoutMs: '30000' }, 30000],
    ]) {
        it(`T-STALL-11: opt.stallTimeoutMs為${label}者, 時限恰為${ms}毫秒`, async function() {
            await withStalled(extra, async(clock, conn) => {
                await clock.advance(ms - 1)
                assert.equal(conn.destroyed, false)
                await clock.advance(1)
                assert.equal(conn.destroyed, true)
            })
        })
    }

    it('T-STALL-11: 未給opt.stallTimeoutMs者, 晚1毫秒停住之另一連線於同一次檢查時不中斷', async function() {
        await withStalled({}, async(clock, conn, s) => {

            //檢查每1000毫秒一次, 前者滿20000毫秒之該次檢查時後者為19999毫秒
            await clock.advance(1)
            let sub = await openSub(s, 'stall-clock-2', 'big')
            await fill(s, sub, 20)
            let states = () => [conn.destroyed, sub.conn.destroyed]

            await clock.advance(19998)
            assert.deepEqual(states(), [false, false])
            await clock.advance(1)
            assert.deepEqual(states(), [true, false])
            await clock.advance(999)
            assert.deepEqual(states(), [true, false])
            await clock.advance(1)
            assert.deepEqual(states(), [true, true])
            sub.raw.sock.destroy()
        })
    })

    it('T-STALL-12: opt.stallTimeoutMs為上限2147483647者依所給', async function() {
        await withStalled({ stallTimeoutMs: 2147483647 }, async(clock, conn) => {
            await clock.advance(200000)
            assert.equal(conn.destroyed, false)
            clock.jump(2147483647)
            await clock.advance(1000)
            assert.equal(conn.destroyed, true)
        })
    })

    it('T-STALL-13: opt.stallTimeoutMs給了而無效即拒絕建構(0亦然, 沒有「不檢查」之值), 訊息固定而不含傳入之值, 不開啟資料庫', async function() {
        let storage = `${dir}/db-bad`
        for (let v of [0, -1, 1.5, 2147483648, 'abc', '', ' ', NaN, Infinity, true, [], {}, () => {}]) {
            assert.throws(() => new WPubsubServer({ port, host, storage, tokens: [token], stallTimeoutMs: v }), { message: 'invalid opt.stallTimeoutMs: must be an integer from 1 to 2147483647' }, String(v))
        }
        await new Promise((resolve) => setImmediate(resolve))
        assert.equal(fs.existsSync(storage), false)
    })

    it('T-STALL-15: clear(): 仍有資料待送時關閉, 其後檢查用之計時器為0個', async function() {
        await withStalled({}, async(clock, conn, s) => {
            assert.deepEqual(clock.timers().map((t) => [t.delay, t.unref]), [[1000, true]])
            await guardPm(s.srv.wps.clear(), 15000, 'server之clear')
            assert.equal(conn.destroyed, true)
            assert.equal(clock.timers().length, 0)
        })
    })

    it('T-STALL-16: 中斷之提示: 未開opt.debug者不輸出; 開啟者每行程恰一次(未給opt.funLog者以console.warn), 內容固定', async function() {
        for (let debug of [false, true]) {
            let logs = []
            let warn = console.warn
            let s = await newServer({ stallTimeoutMs: 500, debug })
            let subs = []
            try {
                console.warn = (...args) => logs.push(args)
                for (let id of ['a', 'b']) {
                    subs.push(await openSub(s, `stall-log-${id}`, 'big'))
                }
                await Promise.all(subs.map((sub) => fill(s, sub, 20).catch(() => {})))
                await until(() => subs.every((sub) => sub.conn.destroyed), '兩者皆中斷')
            }
            finally {
                console.warn = warn
            }
            assert.equal(s.srv.errors.length, 2)
            let tag = 'w-pubsub WPubsubServer'
            assert.deepEqual(logs, debug ? [[`[${tag}] a connection is closed, no data could be sent to it within opt.stallTimeoutMs`, { fn: tag, reason: 'stallTimeoutMs' }]] : [])
            await guardPm(s.srv.wps.clear(), 15000, 'server之clear')
        }
    })

})
