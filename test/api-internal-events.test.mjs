import assert from 'assert/strict'
import WPubsubClient from '../src/WPubsubClient.mjs'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    guardPm,
    expectReject,
    getTmpDir,
    cleanDir,
    waitEvent,
    waitServerSubscribed,
    startServer,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'
import { getFreePort } from './tools/childCommon.mjs'


//整合測試(本機起broker與client, 不連外): 內部運作不依賴對外事件物件之監聽器——使用端移除任一事件之全部監聽器後功能照常, 使用端自行派發之同名事件不觸發內部處理
//對應規則帳本R-EVENT-06; 埠以listen(0)取得之空埠, 只綁127.0.0.1
describe('api-internal-events', function() {

    this.timeout(60000)

    let host = '127.0.0.1'
    let url = 'mqtt://127.0.0.1'
    let token = 'token-for-internal-events'
    let dir = getTmpDir('api-internal-events')
    let nStorage = 0
    let nId = 0

    //closers, 各案所建之資源, 於afterEach依相反順序關閉
    let closers = []

    let settle = (pm) => pm.then((ok) => ({ ok }), (err) => ({ err }))

    let newServer = async(port, storage) => {
        let srv = await startServer({ port, host, storage: storage || `${dir}/db${++nStorage}`, tokens: [token] })
        closers.push(() => guardPm(srv.wps.clear(), 10000, 'server之clear'))
        return srv
    }

    let track = (c) => {
        closers.push(() => guardPm(c.clear(), 10000, 'client之clear'))
        return c
    }

    before(function() {
        cleanDir(dir)
    })

    after(function() {
        cleanDir(dir)
    })

    afterEach(async function() {
        for (let f of closers.splice(0).reverse()) {
            await f()
        }
    })

    //namesClient, namesComu, namesServer, 各類別之公開事件(README、JSDoc所列); 全部為移除全部事件之監聽器; __online__為先前版本之內部事件名稱
    let namesClient = ['connect', 'reconnect', 'message', 'error', 'offline', 'close', 'end', '__online__', '全部']
    let namesServer = ['server-listen', 'server-error', 'broker-error', 'client-in', 'client-out', 'client-error', 'subscribe', 'publish', 'error', '全部']

    let removeAll = (ev, name) => {
        if (name === '全部') {
            ev.removeAllListeners()
            return
        }
        ev.removeAllListeners(name)
    }

    for (let name of namesClient) {

        it(`T-IEV-01[${name}]: WPubsubClient於等待上線期間移除該事件之全部監聽器後, 等待中之操作照常完成, 收訊、斷線重連後之發布與clear()照常`, async function() {
            let port = await getFreePort()
            let storage = `${dir}/db${++nStorage}`
            let c = track(new WPubsubClient({ url, port, token, clientId: `iev-c-${++nId}`, timeReconnect: 100 }))
            for (let n of namesClient.slice(0, -1)) {
                c.on(n, () => {})
            }
            let pmSub = settle(c.subscribe('iev/t', 1))
            let pmPub = settle(c.publish('iev/t0', 'm0', 1))
            removeAll(c, name)

            let srv = await newServer(port, storage)
            assert.deepStrictEqual(await guardPm(pmSub, 15000, '上線後訂閱完成'), { ok: [{ topic: 'iev/t', qos: 1 }] })
            assert.deepStrictEqual(await guardPm(pmPub, 15000, '上線後發布完成'), { ok: 'done' })

            let pmMsg = waitEvent(c, 'message', { ms: 10000 })
            assert.strictEqual(await guardPm(c.publish('iev/t', 'm1', 1), 10000, '發布'), 'done')
            assert.deepStrictEqual(await pmMsg, [{ topic: 'iev/t', message: 'm1' }])

            //斷線重連
            removeAll(c, name)
            await guardPm(srv.wps.clear(), 10000, 'server之clear')
            let pm2 = settle(c.publish('iev/t0', 'm2', 1))
            await newServer(port, storage)
            assert.deepStrictEqual(await guardPm(pm2, 15000, '重連後發布完成'), { ok: 'done' })
        })

        it(`T-IEV-02[${name}]: WPubsubClientComu之提供者與呼叫端移除該事件之全部監聽器後, 服務調用照常`, async function() {
            let port = await getFreePort()
            let srv = await newServer(port)
            let id = ++nId
            let svc = track(new WPubsubClientComu(`iev-svc-${id}`, ['f'], { url, port, token, clientId: `iev-svc-${id}`, timeReconnect: 100 }))
            let req = track(new WPubsubClientComu('', [], { url, port, token, clientId: `iev-req-${id}`, timeReconnect: 100 }))
            for (let c of [svc, req]) {
                removeAll(c, name)
            }
            svc.on('procFun', ({ input, pm }) => pm.resolve({ got: input })) //回覆請求為使用端之監聽器, 移除後加掛
            await waitServerSubscribed(srv, `iev-svc-${id}`, `iev-svc-${id}:f`)
            assert.deepStrictEqual(await guardPm(req.reqServiceFunc(`iev-svc-${id}`, 'f', 1), 10000, '請求'), { got: 1 })
        })

    }

    for (let name of namesServer) {

        it(`T-IEV-03[${name}]: WPubsubServer移除該事件之全部監聽器後, 連線、驗證、收發與clear()照常`, async function() {
            let port = await getFreePort()
            let srv = await newServer(port)
            removeAll(srv.wps, name)
            let c = await startClientConnected({ url, port, token, clientId: `iev-s-${++nId}`, timeReconnect: 100 })
            closers.push(() => guardPm(c.wpc.clear(), 10000, 'client之clear'))
            await guardPm(c.wpc.subscribe('iev/s', 2), 10000, '訂閱')
            await guardPm(c.wpc.publish('iev/s', 'm', 2), 10000, '發布')
            assert.deepStrictEqual(await c.inbox.waitCount(1, 10000), [{ topic: 'iev/s', message: 'm' }])
            let bad = track(new WPubsubClient({ url, port, token: 'wrong', clientId: `iev-s-${++nId}`, timeReconnect: 60000 }))
            let [err] = await waitEvent(bad, 'error', { ms: 10000 })
            assert.strictEqual(err.code, 4)
        })

    }

    it('T-IEV-04: 使用端自行派發message事件: 只送達使用端之監聽器, 不成為服務之請求、不成為等待中請求之回應', async function() {
        let port = await getFreePort()
        let srv = await newServer(port)
        let svc = track(new WPubsubClientComu('iev-fake', ['f'], { url, port, token, clientId: 'iev-fake-svc', timeReconnect: 100 }))
        let req = track(new WPubsubClientComu('', [], { url, port, token, clientId: 'iev-fake-req', timeReconnect: 100 }))
        let procs = []
        let pmHeld = new Promise((resolve) => {
            svc.on('procFun', (e) => {
                procs.push(e)
                resolve(e)
            })
        })
        let seen = []
        req.on('message', (m) => seen.push(m))
        await waitServerSubscribed(srv, 'iev-fake-svc', 'iev-fake:f')

        //請求進行中(提供者未回覆), 取得其識別碼後於呼叫端派發同識別碼之回應
        let pmTap = waitEvent(srv.wps, 'publish', { pred: (id, topic) => topic === 'iev-fake:f', ms: 10000 })
        let pmReq = settle(req.reqServiceFunc('iev-fake', 'f', 1, { timeout: 15000 }))
        let [, , msgReq] = await pmTap
        let { pm } = await guardPm(pmHeld, 10000, '提供者收到請求')
        let fake = { topic: 'wpubsub/res/iev-fake-req', message: { func: 'f', id: msgReq.id, mode: 'output', output: { state: 'success', msg: 'fake' } } }
        req.emit('message', fake)
        svc.emit('message', { topic: 'iev-fake:f', message: msgReq })
        await new Promise((resolve) => setTimeout(resolve, 300)) //「不發生」之觀察窗(內部處理於收訊後1毫秒執行); 對照: 真正之回應於下方送達
        assert.deepStrictEqual(seen, [fake])
        assert.strictEqual(procs.length, 1, '派發之請求不得執行')
        pm.resolve('real')
        assert.deepStrictEqual(await guardPm(pmReq, 10000, '請求'), { ok: 'real' })
    })

    it('T-IEV-05: 使用端自行派發connect與__online__事件: 離線之等待者不被喚醒, 仍待實際上線', async function() {
        let port = await getFreePort()
        let c = track(new WPubsubClient({ url, port, token, clientId: 'iev-wake', timeReconnect: 100 }))
        let r = null
        let pm = settle(c.subscribe('iev/w', 1)).then((v) => {
            r = v
            return v
        })
        c.emit('connect')
        c.emit('__online__')
        await new Promise((resolve) => setTimeout(resolve, 200)) //「不發生」之觀察窗; 對照: 下方實際上線後完成
        assert.strictEqual(r, null)
        await newServer(port)
        assert.deepStrictEqual(await guardPm(pm, 15000, '上線後訂閱完成'), { ok: [{ topic: 'iev/w', qos: 1 }] })
    })

    it('T-IEV-06: 移除全部監聽器之後, clear()仍了結等待中之請求與其後之呼叫', async function() {
        let port = await getFreePort()
        let c = new WPubsubClientComu('', [], { url, port, token, clientId: 'iev-clear', timeReconnect: 100 })
        let pm = settle(c.reqServiceFunc('iev-none', 'f', 1))
        c.removeAllListeners()
        await guardPm(c.clear(), 10000, 'clear')
        assert.deepStrictEqual(await guardPm(pm, 5000, '請求'), { err: 'client cleared' })
        assert.strictEqual(await expectReject(c.reqServiceFunc('iev-none', 'f', 1), 5000, '其後之呼叫'), 'client cleared')
    })

})
