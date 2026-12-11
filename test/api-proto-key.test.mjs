import assert from 'assert'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    getTmpDir,
    cleanDir,
    injectPersistenceDelay,
    waitEvent,
    waitServerSubscribed,
    startServer,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): 以Object.prototype既有之名稱(__proto__, constructor等)作為clientId或topic,
//broker須如一般名稱處理而不崩潰(aedes 1.1.3修補之broker.clients/client.subscriptions改為null-prototype)
//對應規則帳本R-BROKER-04
describe('api-proto-key', function() {

    this.timeout(60000)

    let port = 8764 //各測試檔須使用不同port
    let dir = getTmpDir('api-proto-key')
    let token = 'token-for-proto-key'

    //Object.prototype上既有之名稱, 以及會被當成物件鍵取值之名稱
    let keys = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'prototype']

    let srv = null
    let clients = []
    let uncaught = []
    let onUncaught = (err) => {
        uncaught.push(err)
    }

    //newClient, 建立已連線之client並登記待清除
    let newClient = async(clientId) => {
        let c = await startClientConnected({ port, token, clientId, timeReconnect: 300 })
        clients.push(c)
        return c
    }

    before(async function() {
        cleanDir(dir)

        //broker若崩潰(未捕捉例外)會落於此, 於測試結尾斷言為空
        process.on('uncaughtException', onUncaught)

        srv = await startServer({ port, storage: `${dir}/db`, tokens: [token] })
    })

    after(async function() {
        process.off('uncaughtException', onUncaught)
        for (let c of clients) {
            await c.wpc.clear()
        }
        await srv.wps.clear()
        cleanDir(dir)
    })

    it('R-BROKER-04a: 以Object.prototype既有名稱作為clientId, 可正常連線, 訂閱, 發布與收訊, broker不崩潰', async function() {
        let pub = await newClient('pk-pub-a')

        for (let key of keys) {
            //clientId為key之client
            let sub = await newClient(key)
            assert.ok(srv.events.some((e) => e.type === 'client-in' && e.clientId === key), `client-in[${key}]`)

            let topic = `pk/a/${key}`
            await sub.wpc.subscribe(topic, 1)
            await pub.wpc.publish(topic, `msg-for-${key}`, 1)
            let msgs = await sub.inbox.waitCount(1)
            assert.strict.deepStrictEqual(msgs, [{ topic, message: `msg-for-${key}` }])
        }

        assert.strict.deepStrictEqual(uncaught.map((err) => err.message), [])
    })

    it('R-BROKER-04b: 以Object.prototype既有名稱作為完整topic, 可正常訂閱, 發布與收訊, broker不崩潰', async function() {
        let sub = await newClient('pk-sub-b')
        let pub = await newClient('pk-pub-b')

        for (let key of keys) {
            let n = sub.inbox.msgs.length

            //topic完整為key(非前綴)
            let granted = await sub.wpc.subscribe(key, 1)
            assert.strict.deepStrictEqual(granted, [{ topic: key, qos: 1 }])
            await pub.wpc.publish(key, `msg-for-topic-${key}`, 1)
            let msgs = await sub.inbox.waitCount(n + 1)
            assert.strict.deepStrictEqual(msgs[n], { topic: key, message: `msg-for-topic-${key}` })

            //取消訂閱(unsubscribe路徑亦以該名稱為鍵)須成功
            await sub.wpc.unsubscribe(key)
        }

        assert.strict.deepStrictEqual(uncaught.map((err) => err.message), [])
    })

    it('R-BROKER-04c: 同一個Object.prototype既有名稱之clientId重複連線(取代舊連線)時, broker不崩潰, 舊連線被關閉, 新連線可用', async function() {
        for (let key of ['__proto__', 'constructor']) {
            let first = await newClient(key)

            //相同clientId再連線, broker依MQTT規範關閉舊連線
            let pmClose = waitEvent(first.wpc, 'close')
            let second = await newClient(key)
            await pmClose

            //新連線可正常收發
            let pub = await newClient(`pk-pub-c-${key}`)
            let topic = `pk/c/${key}`
            await second.wpc.subscribe(topic, 1)
            await pub.wpc.publish(topic, `msg-for-${key}`, 1)
            let msgs = await second.inbox.waitCount(1)
            assert.strict.deepStrictEqual(msgs, [{ topic, message: `msg-for-${key}` }])
        }

        assert.strict.deepStrictEqual(uncaught.map((err) => err.message), [])
    })

    //R-CLIENT-01之情境, 供一般與「持久化寫入變慢」兩案共用; tag區分兩案之clientId與服務名稱(同一broker內互不干擾)
    //同步點: 逐個key發布output與input後, 等服務端對該key之回應送達, 才發下一個key; 不以「收到之總筆數」為同步點,
    //因broker對QoS1先回PUBACK再發布, 持久化寫入較慢之較早訊息會被較晚者超車, 自己發布之output與input之回送先後不保證(見規則帳本R-BROKER-05),
    //而本測試所斷言者為服務端之回應與不污染原型, 與回送無關. 修前(aedes於超車時以計數丟棄較早者)以總筆數18為同步點會永遠收不齊, 現由WPubsubServer精確去重而不再遺失
    let runClient01 = async(tag) => {
        let topic = `svc-pk${tag}:calc`

        //服務端: 提供svc-pk之calc
        let svc = new WPubsubClientComu(`svc-pk${tag}`, ['calc'], { port, token, clientId: `pk-svc${tag}`, timeReconnect: 300 })
        clients.push({ wpc: svc })
        svc.on('procFun', ({ func, input, pm }) => {
            pm.resolve(`${input.p1}+${input.p2}=${input.p1 + input.p2}`)
        })
        await waitEvent(svc, 'connect')
        await waitServerSubscribed(srv, `pk-svc${tag}`, topic)

        //服務端先調用自己一次, 使其訂閱自己之收件topic(R-COMU-08), 其後發至該收件topic之output才會交其procOutput
        let svcInbox = `wpubsub/res/pk-svc${tag}`
        let r0 = await svc.reqServiceFunc(`svc-pk${tag}`, 'calc', { p1: 0, p2: 0 })
        assert.strict.deepStrictEqual(r0, '0+0=0')

        //原始client: 直接發布id為key之訊息(wire上之id由對方決定), 並訂閱自己之收件topic觀察服務端回應
        let rawInbox = `wpubsub/res/pk-raw${tag}`
        let raw = await newClient(`pk-raw${tag}`)
        await raw.wpc.subscribe(rawInbox, 1)
        let isResp = (m, key) => {
            //服務端對key之回應: 發至raw之收件topic, mode為output, id為key, 內容為calc之結果
            return m.topic === rawInbox && m.message.mode === 'output' && m.message.id === key && m.message.output.msg === '1+2=3'
        }
        for (let key of keys) {
            //output訊息(發至服務端之收件topic): 無對應之等待者, 其procOutput不得誤判為有等待者
            await raw.wpc.publish(svcInbox, { func: 'calc', id: key, mode: 'output', output: { state: 'success', msg: 'x' } }, 1)
            //output訊息(發至請求topic): 其procInput不得誤判
            await raw.wpc.publish(topic, { func: 'calc', id: key, mode: 'output', output: { state: 'success', msg: 'x' } }, 1)
            //input訊息: 服務端須照常處理並以相同id回應output至replyTo
            await raw.wpc.publish(topic, { func: 'calc', id: key, mode: 'input', input: { p1: 1, p2: 2 }, replyTo: rawInbox }, 1)
            //等服務端對該key之回應送達(事件同步, 逾時僅防懸置)
            await raw.inbox.waitMatch((m) => isResp(m, key))
        }

        //raw收到之服務端回應: 每個key恰1筆
        let msgs = raw.inbox.msgs.slice()
        let outs = msgs.filter((m) => {
            return m.topic === rawInbox && m.message.mode === 'output' && m.message.output.msg === '1+2=3'
        })
        assert.strict.deepStrictEqual(outs.map((m) => m.message.id).sort(), keys.slice().sort())

        //調用端(僅調用不提供服務, funcs為空陣列): 一般reqServiceFunc仍可正常取得結果
        //註: funcs為空時WPubsubClientComu不訂閱任何主題(2026-12-04起, 見R-COMU-02)
        let req = new WPubsubClientComu(`svc-req${tag}`, [], { port, token, clientId: `pk-req${tag}`, timeReconnect: 300 })
        clients.push({ wpc: req })
        let r = await req.reqServiceFunc(`svc-pk${tag}`, 'calc', { p1: 2, p2: 3 })
        assert.strict.deepStrictEqual(r, '2+3=5')

        //未污染Object.prototype, 且未發生未捕捉例外
        assert.strict.deepStrictEqual(({}).output, undefined)
        assert.strict.deepStrictEqual(({}).state, undefined)
        assert.strict.deepStrictEqual(uncaught.map((err) => err.message), [])
    }

    it('R-CLIENT-01: WPubsubClientComu收到以Object.prototype既有名稱作為id之訊息時不誤判, 不崩潰, 不污染原型, 仍可正常服務與調用', async function() {
        await runClient01('')
    })

    //負載模擬(決定性): output訊息(含自己發布之output與服務端之回應)之持久化寫入延遲150ms, 使其被其後發布之訊息超車
    //修前(舊測試以收到總筆數18為同步點, 且broker未精確去重)於此條件下收不齊(實測12/18), 此案修前紅, 修後綠
    it('R-CLIENT-01(持久化寫入變慢之模擬負載): 較早發布之訊息被其後發布者超車時, 服務端之回應仍逐key送達, 不誤判, 不崩潰, 不污染原型', async function() {
        let restore = injectPersistenceDelay({ enqueueMs: 150, enqueueMatch: '"output"' })
        try {
            await runClient01('-slow')
        }
        finally {
            restore()
        }
    })

    it('R-BROKER-04d: 上述情境後broker仍正常服務一般clientId與topic, 且未發出broker-error', async function() {
        let sub = await newClient('pk-sub-d')
        let pub = await newClient('pk-pub-d')
        await sub.wpc.subscribe('pk/d', 2)
        await pub.wpc.publish('pk/d', 'still-alive', 2)
        let msgs = await sub.inbox.waitCount(1)
        assert.strict.deepStrictEqual(msgs, [{ topic: 'pk/d', message: 'still-alive' }])

        assert.strict.deepStrictEqual(srv.errors.map((e) => `${e.type}:${e.err && e.err.message}`), [])
        assert.strict.deepStrictEqual(uncaught.map((err) => err.message), [])
    })

})
