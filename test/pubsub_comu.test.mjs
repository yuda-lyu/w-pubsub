import assert from 'assert'
import WPubsubServer from '../src/WPubsubServer.mjs'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import { injectPersistenceDelay, waitEvent } from './tools/pubsubTestHelper.mjs'


//服務調用測試(WPubsubClientComu之服務端A, 調用端兼服務端B), 以事件同步而非固定延時:
//A之訂閱經server確認後才建立B(否則B之請求可能先於A之訂閱而遺失); B自身服務之訂閱經server確認後才調用B自己之服務;
//全部完成後才clear A與B(各等其close), 最後才clear server; 不再以setTimeout(6000/5000)定時clear.
//舊寫法之server於6000ms clear, B於完成後5000ms clear, 先後僅差數十毫秒, 負載下B較晚clear達2秒以上時,
//mqtt於server關閉後自動重連失敗, 多發一次close而序列不符(見sgud/exp/experience.md)
//
//事件序列之保證與否:
//1. A與B各自之事件(connect, procFun之input與output, reqServiceFunc之input與output, close)由因果順序決定, 逐位斷言
//2. server端之subscribe事件: A之訂閱先於B(由測試以事件閘門保證); B之兩筆訂閱(自身服務, 自己之收件topic)由同一連線之兩個SUBSCRIBE封包各自經持久化寫入後才發出事件, MQTT與broker不規範其先後,
//   故server端subscribe事件依(clientId, topic)排序後斷言; 呼叫端不訂閱請求topic, 只訂閱自己之收件topic(R-COMU-08)
//3. server-listen事件只取port: 實際監聽位址隨主機之網路設定(IPv4或IPv6)而異, 由api-opt之T-HOST案另驗
describe('pubsub_comu', function() {

    //test, 回傳依序排列之事件序列; 以事件同步, 不以延時偵測
    let test = async() => {

        //msServer
        let msServer = []

        //wps
        let wps = new WPubsubServer({
            port: 8081, //同時測試須使用不同port
            storage: './_db_comu', //同時測試須使用不同db
            tokens: ['token-for-test'],
        })
        wps.on('server-listen', (msg) => {
            // console.log('server-listen', msg)
            msServer.push({ 'server-listen': { port: msg.port } }) //只取port(見檔頭說明3)
        })
        wps.on('client-in', (clientId) => {
            // console.log('client-in', clientId)
            // msServer.push({ 'client-in': clientId }) //client進入順序為隨機, 不儲存供測試
        })
        wps.on('client-out', (clientId) => {
            // console.log('client-out', clientId)
            // msServer.push({ 'client-out': clientId }) //client進入順序為隨機, 不儲存供測試
        })
        wps.on('subscribe', (clientId, subscriptions) => {
            // console.log('subscribe', clientId, subscriptions)
            msServer.push({ 'subscribe': clientId, 'subscriptions': JSON.stringify(subscriptions) })
        })
        wps.on('publish', (clientId, topic, payload, qos) => {
            // console.log('publish', clientId, topic, payload, qos)
            // msServer.push({ 'publish': clientId, topic, payload, qos })//傳遞內容有隨機id, 不儲存供測試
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

        //waitSubscribed, 等到server確認clientId已訂閱topic
        let waitSubscribed = (clientId, topic) => {
            let pm = waitEvent(wps, 'subscribe', {
                pred: (id, subscriptions) => id === clientId && subscriptions.some((s) => s.topic === topic),
                desc: `server未見${clientId}訂閱${topic}`,
            })
            pm.catch(() => {}) //逾時之拒絕交由await處回報, 避免await前先成為未處理之拒絕
            return pm
        }

        //terminate, 使用worker版時要另外呼叫terminate中止
        let terminate = (wpc) => {
            try {
                wpc.terminate()
            }
            catch (err) {}
        }

        let wpcA = null
        let wpcB = null
        let clearedA = false
        let clearedB = false
        let serverCleared = false

        try {

            await pmListen

            //clientA: 服務端, 提供service-for-A之calc-A
            let msA = []
            let pmSubA = waitSubscribed('id-for-client-A', 'service-for-A:calc-A') //先於建立A掛上
            wpcA = new WPubsubClientComu('service-for-A', ['calc-A'], {
                port: 8081, //同時測試須使用不同port
                token: 'token-for-test',
                clientId: 'id-for-client-A',
            })
            wpcA.on('connect', () => {
                // console.log('connect')
                msA.push({ clientId: `connect` })
            })
            wpcA.on('reconnect', () => {
                // console.log('reconnect')
            })
            wpcA.on('offline', () => {
                // console.log('offline')
            })
            wpcA.on('close', () => {
                // console.log('close')
                msA.push({ clientId: `close` })
            })
            wpcA.on('end', () => {
                // console.log('end')
            })
            // wpcA.on('error', (err) => {
            //     console.log('error', err)
            // })
            wpcA.on('procFun', ({ func, input, pm }) => {
                // console.log('procFun', func, input)
                if (func === 'calc-A') {
                    // console.log('service calc-A input', input)
                    msA.push({ clientId: `service calc-A input`, msg: input })
                    let { p1, p2 } = input
                    let r = `${p1}+${p2}=${p1 + p2}`
                    // console.log('service calc-A output', r)
                    msA.push({ clientId: `service calc-A output`, msg: r })
                    pm.resolve(r)
                }
            })

            //A之訂閱經server確認後才建立B
            await pmSubA

            //clientB: 調用端兼服務端, 提供service-for-B之calc-B, 並調用A之calc-A與自己之calc-B
            let msB = []
            let pmSubB = waitSubscribed('id-for-client-B', 'service-for-B:calc-B') //先於建立B掛上
            wpcB = new WPubsubClientComu('service-for-B', ['calc-B'], {
                port: 8081, //同時測試須使用不同port
                token: 'token-for-test',
                clientId: 'id-for-client-B',
            })
            wpcB.on('connect', () => {
                // console.log('connect')
                msB.push({ clientId: `connect` })
            })
            wpcB.on('reconnect', () => {
                // console.log('reconnect')
            })
            wpcB.on('offline', () => {
                // console.log('offline')
            })
            wpcB.on('close', () => {
                // console.log('close')
                msB.push({ clientId: `close` })
            })
            wpcB.on('end', () => {
                // console.log('end')
            })
            // wpcB.on('error', (err) => {
            //     console.log('error', err)
            // })
            wpcB.on('procFun', ({ func, input, pm }) => {
                // console.log('procFun', func, input)
                if (func === 'calc-B') {
                    // console.log('service calc-B input', input)
                    msB.push({ clientId: `service calc-B input`, msg: input })
                    let { p1, p2 } = input
                    let r = `${p1}/${p2}=${p1 / p2}`
                    // console.log('service calc-B output', r)
                    msB.push({ clientId: `service calc-B output`, msg: r })
                    pm.resolve(r)
                }
            })

            //B調用A之服務, 於connect前呼叫(WPubsubClientComu內部等待online後才訂閱與發布)
            // console.log('reqServiceFunc [service-for-A][calc-A]...', { p1: 1, p2: 2.5 })
            msB.push({ clientId: `reqServiceFunc [service-for-A][calc-A] input`, msg: { p1: 1, p2: 2.5 } })
            let ra = await wpcB.reqServiceFunc('service-for-A', 'calc-A', { p1: 1, p2: 2.5 })
            // console.log('reqServiceFunc [service-for-A][calc-A] done', ra)
            msB.push({ clientId: `reqServiceFunc [service-for-A][calc-A] output`, msg: ra })

            //B自身服務之訂閱經server確認後, 才調用B自己之服務
            await pmSubB

            // console.log('reqServiceFunc [service-for-B][calc-B]...', { p1: 1, p2: 2.5 })
            msB.push({ clientId: `reqServiceFunc [service-for-B][calc-B] input`, msg: { p1: 1, p2: 2.5 } })
            let rb = await wpcB.reqServiceFunc('service-for-B', 'calc-B', { p1: 1, p2: 2.5 })
            // console.log('reqServiceFunc [service-for-B][calc-B] done', rb)
            msB.push({ clientId: `reqServiceFunc [service-for-B][calc-B] output`, msg: rb })

            //clear A與B, 各等其close
            let pmCloseA = waitEvent(wpcA, 'close', { desc: 'A clear後未發出close' })
            pmCloseA.catch(() => {})
            await wpcA.clear()
            clearedA = true
            terminate(wpcA)
            await pmCloseA

            let pmCloseB = waitEvent(wpcB, 'close', { desc: 'B clear後未發出close' })
            pmCloseB.catch(() => {})
            await wpcB.clear()
            clearedB = true
            terminate(wpcB)
            await pmCloseB

            //clear server
            await wps.clear()
            serverCleared = true

            //server端之subscribe事件依(clientId, topic)排序(見檔頭說明), server-listen維持首位
            let sortKey = (m) => `${m.subscribe}|${m.subscriptions}`
            let msServerListen = msServer.filter((m) => m['server-listen'])
            let msServerSub = msServer.filter((m) => m.subscribe).sort((a, b) => sortKey(a) < sortKey(b) ? -1 : 1)

            //ms
            let ms = [
                ...msServerListen,
                ...msServerSub,
                ...msA,
                ...msB,
            ]
            // console.log('ms', ms)
            return ms
        }
        finally {
            if (wpcA && !clearedA) {
                await wpcA.clear().catch(() => {})
                terminate(wpcA)
            }
            if (wpcB && !clearedB) {
                await wpcB.clear().catch(() => {})
                terminate(wpcB)
            }
            if (!serverCleared) {
                await wps.clear().catch(() => {})
            }
        }
    }

    let ms = [{ 'server-listen': { 'port': 8081 } }, { 'subscribe': 'id-for-client-A', 'subscriptions': '[{"topic":"service-for-A:calc-A","qos":2}]' }, { 'subscribe': 'id-for-client-B', 'subscriptions': '[{"topic":"service-for-B:calc-B","qos":2}]' }, { 'subscribe': 'id-for-client-B', 'subscriptions': '[{"topic":"wpubsub/res/id-for-client-B","qos":2}]' }, { 'clientId': 'connect' }, { 'clientId': 'service calc-A input', 'msg': { 'p1': 1, 'p2': 2.5 } }, { 'clientId': 'service calc-A output', 'msg': '1+2.5=3.5' }, { 'clientId': 'close' }, { 'clientId': 'reqServiceFunc [service-for-A][calc-A] input', 'msg': { 'p1': 1, 'p2': 2.5 } }, { 'clientId': 'connect' }, { 'clientId': 'reqServiceFunc [service-for-A][calc-A] output', 'msg': '1+2.5=3.5' }, { 'clientId': 'reqServiceFunc [service-for-B][calc-B] input', 'msg': { 'p1': 1, 'p2': 2.5 } }, { 'clientId': 'service calc-B input', 'msg': { 'p1': 1, 'p2': 2.5 } }, { 'clientId': 'service calc-B output', 'msg': '1/2.5=0.4' }, { 'clientId': 'reqServiceFunc [service-for-B][calc-B] output', 'msg': '1/2.5=0.4' }, { 'clientId': 'close' }]

    it(`should return '${JSON.stringify(ms)}' when run test'`, async function() {
        let r = await test()
        let rr = ms
        assert.strict.deepStrictEqual(r, rr)
    })

    //負載模擬(決定性): broker之持久化setup延遲3500ms(各client之連線與訂閱因而晚於預期), 事件序列不得改變
    //修前(以setTimeout定時clear)於此條件下B多發一次close而序列不符, 此案修前紅, 修後綠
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
