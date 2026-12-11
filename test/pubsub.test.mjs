import assert from 'assert'
import w from 'wsemi'
import WPubsubServer from '../src/WPubsubServer.mjs'
import WPubsubClient from '../src/WPubsubClient.mjs'
import { injectPersistenceDelay, waitEvent } from './tools/pubsubTestHelper.mjs'


//事件序列測試(server與client之事件整體序列), 以事件同步而非固定延時:
//client完成subscribe與publish並收到訊息後, 才clear client, 等到client之close與server之client-out, 最後才clear server;
//不再以setTimeout定時clear. 舊寫法(server於6000ms clear, client於subscribe完成後5000ms clear)之先後僅差數十毫秒, 負載下client較晚clear達2秒以上時,
//mqtt於server關閉後自動重連失敗, 多發一次close而序列不符(見sgud/exp/experience.md)
//
//事件序列之保證與否(依MQTT與broker行為):
//1. server端事件(server-listen, client-in, subscribe, publish, client-out)與client端之connect, subscribe結果, close, 皆由因果順序決定, 逐位斷言
//2. client端之publish結果(PUBCOMP)與receive(收到自己訂閱之訊息, 由broker之PUBREL觸發)為同一連線上兩條獨立之QoS 2流程, MQTT不規範其先後, 故兩者以集合斷言(固定以publish, receive排列)
//3. server-listen事件只取port: 實際監聽位址隨主機之網路設定(IPv4或IPv6)而異, 由api-opt之T-HOST案另驗
describe('pubsub', function() {

    //test, 回傳依序排列之事件序列; 以事件同步, 不以延時偵測
    let test = async() => {
        let clientId = 'id-for-client'
        let topic = 'task'

        //msServer
        let msServer = []

        //wps
        let wps = new WPubsubServer({
            port: 8080,
            storage: './_db',
            tokens: ['token-for-test'],
        })
        wps.on('server-listen', (msg) => {
            // console.log('server-listen', msg)
            msServer.push({ 'server-listen': { port: msg.port } }) //只取port(見檔頭說明3)
        })
        wps.on('client-in', (clientId) => {
            // console.log('client-in', clientId)
            msServer.push({ 'client-in': clientId })
        })
        wps.on('client-out', (clientId) => {
            // console.log('client-out', clientId)
            msServer.push({ 'client-out': clientId })
        })
        wps.on('subscribe', (clientId, subscriptions) => {
            // console.log('subscribe', clientId, subscriptions)
            msServer.push({ 'subscribe': clientId, 'subscriptions': JSON.stringify(subscriptions) })
        })
        wps.on('publish', (clientId, topic, payload, qos) => {
            // console.log('publish', clientId, topic, payload, qos)
            msServer.push({ 'publish': clientId, topic, payload, qos })
        })
        // wps.on('server-error', (err) => {
        //     console.log('server-error', err)
        // })
        // wps.on('broker-error', (err) => {
        //     console.log('broker-error', err)
        // })
        // wps.on('client-error', (clientId, err) => {
        //     console.log('client-error', clientId, err)
        // })
        let pmListen = waitEvent(wps, 'server-listen', { desc: 'server未開始監聽' })

        let wpc = null
        let serverCleared = false
        let clientCleared = false

        try {

            await pmListen

            //msClient: connect與subscribe之結果依因果順序放入head, close放入tail, publish結果與receive另存(見檔頭說明)
            let msClientHead = []
            let msClientTail = []
            let evPublish = null
            let evReceive = null

            //wpc
            wpc = new WPubsubClient({
                port: 8080,
                token: 'token-for-test',
                clientId,
            })
            wpc.on('connect', () => {
                // console.log('connect')
                msClientHead.push({ clientId: `connect` })
            })
            wpc.on('message', ({ topic, message }) => {
                // console.log(`message`, topic, message)
                evReceive = { clientId: `receive topic[${topic}], message[${message}]` }
            })
            wpc.on('close', () => {
                // console.log('close')
                msClientTail.push({ clientId: `close` })
            })
            // wpc.on('error', (err) => {
            //     console.log('error', err)
            // })

            //subscribe, 於connect前呼叫(WPubsubClient內部等待online), 為README範例之用法
            let resSub = await wpc.subscribe(topic, 2)
            // console.log('subscribe then', resSub)
            msClientHead.push({ clientId: `subscribe`, subscriptions: JSON.stringify(resSub) })

            //receive之監聽須先於publish掛上(訊息可能先於publish之resolve到達)
            let pmReceive = waitEvent(wpc, 'message', { desc: 'client未收到自己訂閱之訊息' })
            pmReceive.catch(() => {}) //逾時之拒絕交由下方await回報, 避免await前先成為未處理之拒絕

            //publish
            let resPub = await wpc.publish(topic, 'result', 2)
            // console.log('publish then', resPub)
            evPublish = { clientId: `publish`, res: resPub }

            //等到client收到訊息
            await pmReceive

            //clear client: 先掛上close與server端client-out之監聽再clear, 之後兩者皆已發生才往下
            let pmClose = waitEvent(wpc, 'close', { desc: 'client clear後未發出close' })
            let pmOut = waitEvent(wps, 'client-out', { pred: (id) => id === clientId, desc: 'server未見client離線' })
            pmClose.catch(() => {})
            pmOut.catch(() => {})
            await wpc.clear()
            clientCleared = true
            await pmClose
            await pmOut

            //clear server
            await wps.clear()
            serverCleared = true

            //ms
            let ms = [
                ...msServer,
                ...msClientHead,
                evPublish,
                evReceive,
                ...msClientTail,
            ]
            // console.log('ms', ms)
            return ms
        }
        finally {
            if (wpc && !clientCleared) {
                await wpc.clear().catch(() => {})
            }
            if (!serverCleared) {
                await wps.clear().catch(() => {})
            }
            w.fsDeleteFolder('./_db')
        }
    }

    let ms = [{ 'server-listen': { 'port': 8080 } }, { 'client-in': 'id-for-client' }, { 'subscribe': 'id-for-client', 'subscriptions': '[{"topic":"task","qos":2}]' }, { 'publish': 'id-for-client', 'topic': 'task', 'payload': 'result', 'qos': 2 }, { 'client-out': 'id-for-client' }, { 'clientId': 'connect' }, { 'clientId': 'subscribe', 'subscriptions': '[{"topic":"task","qos":2}]' }, { 'clientId': 'publish', 'res': 'done' }, { 'clientId': 'receive topic[task], message[result]' }, { 'clientId': 'close' }]

    it(`should return '${JSON.stringify(ms)}' when run test'`, async function() {
        let r = await test()
        let rr = ms
        assert.strict.deepStrictEqual(r, rr)
    })

    //負載模擬(決定性): broker之持久化setup延遲3500ms(連線與subscribe因而晚於預期, 且晚於server原定之6000ms之半), 事件序列不得改變
    //修前(以setTimeout定時clear)於此條件下client多發一次close而序列不符, 此案修前紅, 修後綠
    it(`should return the same events when broker starts slowly(3500ms)`, async function() {
        let restore = injectPersistenceDelay({ setupMs: 3500 })
        try {
            let r = await test()
            let rr = ms
            assert.strict.deepStrictEqual(r, rr)
        }
        finally {
            restore()
        }
    })

})
