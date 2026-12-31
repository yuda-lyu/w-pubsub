import assert from 'assert/strict'
import mqtt from 'mqtt'
import WPubsubClient from '../src/WPubsubClient.mjs'
import {
    guardPm,
    getTmpDir,
    cleanDir,
    captureLog,
    waitEvent,
    startServer,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'
import { getFreePort } from './tools/childCommon.mjs'


//整合測試(本機起broker與client, 不連外): 非本套件格式之訊息, 收訊三處(用戶端message事件、opt.handleMessage、伺服器端publish事件)之message照舊為空字串而另帶raw(payload位元組之副本); 本套件格式者不帶raw
//對應規則帳本R-MSG-01; 埠以listen(0)取得之空埠, 只綁127.0.0.1
//他方之用戶端以mqtt.js直接發布任意位元組模擬
describe('api-raw-payload', function() {

    this.timeout(60000)

    let url = 'mqtt://127.0.0.1'
    let token = 'token-for-raw'
    let dir = getTmpDir('api-raw-payload')
    let port = null
    let srv = null
    let foreign = null
    let sub = null
    let subFun = null
    let pub = null
    let funArgs = []
    let pubArgs = []

    //until, 逐輪檢查直到成立(逾15秒即拋錯, 僅防懸置)
    let until = async(f, desc) => {
        let t = Date.now()
        while (!f()) {
            assert.ok(Date.now() - t < 15000, `GUARD(${desc})`)
            await new Promise((resolve) => setImmediate(resolve))
        }
    }

    let sendForeign = (topic, payload) => new Promise((resolve, reject) => {
        foreign.publish(topic, payload, { qos: 1 }, (err) => (err ? reject(err) : resolve()))
    })

    before(async function() {
        cleanDir(dir)
        port = await getFreePort()
        srv = await startServer({ port, host: '127.0.0.1', storage: `${dir}/db`, tokens: [token] })
        srv.wps.on('publish', (...args) => pubArgs.push(args))
        sub = await startClientConnected({ url, port, token, clientId: 'raw-sub', timeReconnect: 300 })
        await sub.wpc.subscribe('raw/t', 1)
        subFun = new WPubsubClient({
            url,
            port,
            token,
            clientId: 'raw-fun',
            timeReconnect: 300,
            handleMessage: (...args) => {
                funArgs.push(args)
            }
        })
        await waitEvent(subFun, 'connect')
        await subFun.subscribe('raw/t', 1)
        pub = await startClientConnected({ url, port, token, clientId: 'raw-pub', timeReconnect: 300 })
        foreign = mqtt.connect(`${url}:${port}`, { clientId: 'raw-foreign', username: token, clean: true, reconnectPeriod: 300 })
        await new Promise((resolve) => foreign.once('connect', resolve))
    })

    beforeEach(function() {
        sub.inbox.msgs.length = 0
        funArgs.length = 0
        pubArgs.length = 0
    })

    after(async function() {
        if (foreign) {
            await new Promise((resolve) => foreign.end(true, {}, resolve))
        }
        for (let c of [pub && pub.wpc, subFun, sub && sub.wpc]) {
            if (c) {
                await guardPm(c.clear(), 10000, 'client之clear')
            }
        }
        if (srv) {
            await guardPm(srv.wps.clear(), 10000, 'server之clear')
        }
        cleanDir(dir)
    })

    //recv, 三處各收到n則
    let recv = (n) => until(() => sub.inbox.msgs.length >= n && funArgs.length >= n && pubArgs.length >= n, `三處各收到${n}則`)

    for (let [desc, bytes] of [
        ['非UTF-8之位元組', Buffer.from([0, 255, 254, 128, 10])],
        ['空內容', Buffer.alloc(0)],
        ['一般文字', Buffer.from('SECRET-TEXT not json')],
        ['JSON物件而無__msg__', Buffer.from('{"x":1}')],
        ['JSON之字串、數字、null、陣列', [Buffer.from('"__msg__"'), Buffer.from('12'), Buffer.from('null'), Buffer.from('["__msg__"]')]],
        ['含空白之空物件', Buffer.from('{ }')],
        ['__msg__非自有鍵', Buffer.from('{"__proto__":{"__msg__":1}}')],
    ]) {
        it(`T-RAW-01[${desc}]: 三處之message皆為空字串且raw為原位元組(Uint8Array), 不於主控台輸出`, async function() {
            let list = Array.isArray(bytes) ? bytes : [bytes]
            let cap = captureLog()
            try {
                for (let i = 0; i < list.length; i++) {
                    await sendForeign('raw/t', list[i])
                    await recv(i + 1)
                }
            }
            finally {
                cap.restore()
            }
            assert.deepStrictEqual(cap.texts, [], '不得輸出內容或解析錯誤')
            for (let i = 0; i < list.length; i++) {
                let raw = new Uint8Array(list[i])
                assert.deepStrictEqual(sub.inbox.msgs[i], { topic: 'raw/t', message: '', raw })
                assert.deepStrictEqual(funArgs[i], [{ topic: 'raw/t', message: '', raw }])
                assert.deepStrictEqual(pubArgs[i], ['raw-foreign', 'raw/t', '', 1, raw])
                for (let r of [sub.inbox.msgs[i].raw, funArgs[i][0].raw, pubArgs[i][4]]) {
                    assert.strictEqual(Object.getPrototypeOf(r), Uint8Array.prototype)
                }
            }
        })
    }

    it('T-RAW-02: 本套件發布者不帶raw(含空字串、null、undefined、看似他方格式之內容), 伺服器端publish事件恰4個引數', async function() {
        let msgs = ['', null, 0, 'not json {', { x: 1 }, { __msg__: 2 }, 'a\ud800b']
        for (let i = 0; i < msgs.length; i++) {
            await pub.wpc.publish('raw/t', msgs[i], 1)
            await recv(i + 1)
        }
        await pub.wpc.publish('raw/t', undefined, 1)
        await recv(msgs.length + 1)
        let expect = [...msgs, '']
        assert.deepStrictEqual(sub.inbox.msgs, expect.map((message) => ({ topic: 'raw/t', message })))
        assert.deepStrictEqual(funArgs, expect.map((message) => [{ topic: 'raw/t', message }]))
        assert.deepStrictEqual(pubArgs, expect.map((message) => ['raw-pub', 'raw/t', message, 1]))
    })

    it('T-RAW-03: 他方以本套件格式發布者(自有之__msg__)取得其值, 不帶raw', async function() {
        await sendForeign('raw/t', '{"other":1,"__msg__":{"a":[1]}}')
        await recv(1)
        assert.deepStrictEqual(sub.inbox.msgs, [{ topic: 'raw/t', message: { a: [1] } }])
        assert.deepStrictEqual(pubArgs, [['raw-foreign', 'raw/t', { a: [1] }, 1]])
    })

    it('T-RAW-04: raw為副本: 伺服器端publish監聽器改寫它, 不影響送往訂閱者之內容', async function() {
        let bytes = Buffer.from('original bytes')
        let h = (id, topic, message, qos, raw) => raw.fill(0)
        srv.wps.on('publish', h)
        try {
            await sendForeign('raw/t', bytes)
            await recv(1)
        }
        finally {
            srv.wps.off('publish', h)
        }
        assert.deepStrictEqual(sub.inbox.msgs, [{ topic: 'raw/t', message: '', raw: new Uint8Array(bytes) }])
    })

    it('T-RAW-05: 改寫message事件之內容物件, 處理函數所得者不變', async function() {
        let h = (m) => {
            m.message = 'changed'
            delete m.raw
        }
        subFun.on('message', h)
        try {
            await sendForeign('raw/t', 'plain')
            await recv(1)
        }
        finally {
            subFun.off('message', h)
        }
        assert.deepStrictEqual(funArgs, [[{ topic: 'raw/t', message: '', raw: new Uint8Array(Buffer.from('plain')) }]])
    })

    it('T-RAW-05b: message事件與處理函數所得之raw各為一份: 任一方就地改寫位元組, 另一方所得者不變', async function() {
        let bytes = new Uint8Array(Buffer.from('plain'))
        let kept = []
        let seen = [] //處理函數被呼叫當下之內容
        let h = (m) => {
            kept.push(m.raw)
            m.raw.fill(0)
        }
        let push = funArgs.push
        funArgs.push = function(...args) { //處理函數收到時先留存內容, 再就地改寫
            seen.push(args[0][0].raw.slice())
            let r = push.apply(this, args)
            args[0][0].raw.fill(1)
            return r
        }
        subFun.on('message', h)
        try {
            await sendForeign('raw/t', 'plain')
            await recv(1)
        }
        finally {
            subFun.off('message', h)
            funArgs.push = push
        }
        assert.deepStrictEqual(seen, [bytes])
        assert.deepStrictEqual(kept, [new Uint8Array(5)])
        assert.deepStrictEqual(funArgs[0][0].raw, new Uint8Array(5).fill(1))
    })

    it('T-RAW-06: message監聽器與處理函數並存時才多複製一份raw, 只有其一或為本套件格式者不多複製', async function() {
        let size = 4321
        let proto = Object.getPrototypeOf(Uint8Array.prototype)
        let orig = proto.slice
        let n = 0
        let count = async(f) => {
            n = 0
            proto.slice = function(...args) {
                if (Object.getPrototypeOf(this) === Uint8Array.prototype && this.length === size) {
                    n++
                }
                return orig.apply(this, args)
            }
            try {
                await f()
            }
            finally {
                proto.slice = orig
            }
            return n
        }
        let h = () => {}
        //sub只有監聽器, subFun只有處理函數
        assert.strictEqual(await count(async() => {
            await sendForeign('raw/t', Buffer.alloc(size, 'x'))
            await recv(1)
        }), 0)
        subFun.on('message', h)
        try {
            assert.strictEqual(await count(async() => {
                await sendForeign('raw/t', Buffer.alloc(size, 'x'))
                await recv(2)
            }), 1)
            assert.strictEqual(await count(async() => {
                await sendForeign('raw/t', JSON.stringify({ __msg__: 'x'.repeat(size - 14) }))
                await recv(3)
            }), 0)
        }
        finally {
            subFun.off('message', h)
        }
    })

    it('T-RAW-07: 使用端覆寫emit而沒有message監聽器者, 事件與處理函數所得之raw亦各為一份; 還原為原emit後不再多複製', async function() {
        let evs = []
        let emitOrigin = subFun.emit
        subFun.emit = function(name, ...args) {
            if (name === 'message') {
                let text = Buffer.from(args[0].raw).toString()
                args[0].raw.fill(0)
                evs.push([text, args[0].raw])
            }
            return emitOrigin.call(this, name, ...args)
        }
        try {
            assert.strictEqual(subFun.listenerCount('message'), 0, '前提: 沒有message監聽器')
            await sendForeign('raw/t', 'plain')
            await recv(1)
        }
        finally {
            subFun.emit = emitOrigin
        }
        assert.strictEqual(evs.length, 1)
        assert.strictEqual(evs[0][0], 'plain')
        assert.deepStrictEqual([...funArgs], [[{ topic: 'raw/t', message: '', raw: new Uint8Array(Buffer.from('plain')) }]])
        assert.ok(evs[0][1].buffer !== funArgs[0][0].raw.buffer, '各有自己之位元組')

        //還原後, 以位元組陣列之slice次數計
        let size = 4322
        let proto = Object.getPrototypeOf(Uint8Array.prototype)
        let orig = proto.slice
        let n = 0
        proto.slice = function(...args) {
            if (Object.getPrototypeOf(this) === Uint8Array.prototype && this.length === size) {
                n++
            }
            return orig.apply(this, args)
        }
        try {
            await sendForeign('raw/t', Buffer.alloc(size, 'x'))
            await recv(2)
        }
        finally {
            proto.slice = orig
        }
        assert.strictEqual(n, 0)
    })

})
