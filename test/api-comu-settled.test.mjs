import assert from 'assert/strict'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    guardPm,
    expectReject,
    captureLog,
    countWaiters,
    getTmpDir,
    cleanDir,
    waitEvent,
    startServer
} from './tools/pubsubTestHelper.mjs'
import { getFreePort } from './tools/childCommon.mjs'
import { startCutProxy } from './tools/cutProxy.mjs'
import { listCells, captureClient, startProvider, runCells } from './tools/settledCell.mjs'


//整合測試(本機起broker與client, 不連外): 服務調用之請求一經了結即不再送出, 並釋放其等待上線之登記與計時器
//對應規則帳本R-COMU-10、R-SESS-01; 埠以listen(0)取得之空埠, 只綁127.0.0.1
//以伺服器端收到之內容為準, 以後續請求為屏障, 不以固定時間等待
describe('api-comu-settled', function() {

    this.timeout(120000)

    let host = '127.0.0.1'
    let url = 'mqtt://127.0.0.1'
    let token = 'token-for-settled'
    let dir = getTmpDir('api-comu-settled')
    let nStorage = 0
    let closers = []
    let srv = null
    let opt = null
    let provider = null

    let newServer = async(o = {}) => {
        let port = o.port || await getFreePort()
        let s = await startServer({ port, host, storage: `${dir}/db${++nStorage}`, tokens: [token], ...o })
        return { ...s, port }
    }

    //newReq, 經轉送連線之呼叫端(已上線, 收件主題已訂閱); 回傳{ req, client(mqtt.js用戶端), proxy }
    let newReq = async(o = {}) => {
        let proxy = await startCutProxy(opt.port)
        closers.push(() => proxy.close())
        let { wpc: req, client } = captureClient(() => new WPubsubClientComu('', [], { url, port: proxy.port, token, timeReconnect: 50, ...o }))
        closers.push(() => guardPm(req.clear(), 15000, '呼叫端之clear'))
        await waitEvent(req, 'connect', { ms: 15000 })
        assert.equal(await guardPm(req.reqServiceFunc('st-svc', 'f', 'first'), 15000, '第1次請求'), 'first')
        return { req, client, proxy }
    }

    let goOffline = async({ req, proxy }) => {
        let pm = waitEvent(req, 'close', { ms: 15000 })
        proxy.cut()
        await pm
    }

    let goOnline = async({ req, proxy }) => {
        let pm = waitEvent(req, 'connect', { ms: 15000 })
        proxy.restore()
        await pm
    }

    let ask = (req, input, optReq) => req.reqServiceFunc('st-svc', 'f', input, optReq)

    //countIn, 伺服器端收到輸入為input之請求之次數
    let countIn = (input, s = srv) => s.events.filter((e) => e.type === 'publish' && e.topic === 'st-svc:f' && e.payload.input === input).length

    before(async function() {
        cleanDir(dir)
        srv = await newServer()
        opt = { url, port: srv.port, token }
        provider = await startProvider(srv, opt, 'st-svc')
    })

    afterEach(async function() {
        for (let f of closers.splice(0).reverse()) {
            await f()
        }
    })

    after(async function() {
        if (provider) {
            await guardPm(provider.wpc.clear(), 15000, '提供者之clear')
        }
        if (srv) {
            await guardPm(srv.wps.clear(), 15000, 'server之clear')
        }
        cleanDir(dir)
    })

    //時序格: 請求之階段 × 重連後有無session × 了結之原因; nBefore為斷線前伺服器端已收到之次數, nServer為其後亦計入者
    describe('時序格', function() {

        let cells = listCells()
        let results = null

        //bReached, 斷線前PUBLISH已到達伺服器端之階段
        let bReached = (stage) => ['pubrec-lost', 'pubrel-lost', 'pubcomp-lost', 'response'].includes(stage)

        //getExpect, 規格之結果: 已了結而未到達伺服器端者不再送出, 已到達者不再送出第2次
        let getExpect = ({ session, reason, stage }) => {
            let nBefore = bReached(stage) ? 1 : 0
            if (stage === 'subscribe') { //收件主題之訂閱於斷線時失敗, 不發布; 斷線前已逾時者為逾時
                return { value: reason === 'timeout-online' ? 'reject request timeout' : 'reject Error(Connection closed)', nBefore: 0, nServer: 0, nExec: 0 }
            }
            if (reason === 'wait' && (session === 'kept' || ['offline', 'gap'].includes(stage))) { //仍在等待者照常送達且恰一次; 無session而已交給mqtt.js者除外
                return { value: 'ok', nBefore, nServer: 1, nExec: 1 }
            }
            let value = { 'wait': 'reject connection lost', 'timeout': 'reject request timeout', 'timeout-online': 'reject request timeout', 'clear': 'reject client cleared' }[reason]
            if (session === 'kept' && reason.startsWith('timeout') && ['dead-stream', 'publish-lost'].includes(stage)) { //限制: 已交給mqtt.js而未獲確認, 伺服器端保留session者照常重送(拒絕不代表沒有執行)
                return { value, nBefore: 0, nServer: 1, nExec: 1 }
            }
            return { value, nBefore, nServer: nBefore, nExec: nBefore }
        }

        before(async function() {
            results = await runCells(cells, { srv, provider, serviceName: 'st-svc', opt })
        })

        for (let cell of cells) {
            it(`T-SET-01[${cell.key}]`, function() {
                let r = results.get(cell.key)
                if (r.err) {
                    throw r.err
                }
                let expect = getExpect(cell)
                if (cell.reason === 'clear' && cell.stage === 'subscribe') { //斷線時即因訂閱失敗而了結, 或clear()先到
                    assert.ok(['reject Error(Connection closed)', 'reject client cleared'].includes(r.value), r.value)
                    expect.value = r.value
                }
                assert.deepEqual(r, expect)
            })
        }

    })

    for (let stage of ['publish-lost', 'pubrec-lost']) {
        it(`T-SET-02[${stage}]: 有給clientId而重連後伺服器端已無其session者, 請求reject connection lost且不送往新伺服器端; 同時未獲確認之一般發布照常重送`, async function() {
            let srv2 = await newServer()
            closers.push(() => guardPm(srv2.wps.clear(), 15000, 'server2之clear'))
            let c = await newReq({ clientId: `st-02-${stage}` })
            c.proxy.pass(stage === 'publish-lost' ? 'up' : 'down', false)
            let ghost = `ghost-02-${stage}`
            let pm = expectReject(ask(c.req, ghost), 15000, 'ghost')
            let pmPlain = c.req.publish('st/plain', 'plain', 2)
            await c.proxy.waitDrop(stage === 'publish-lost' ? 'up' : 'down')
            if (stage === 'pubrec-lost') {
                await provider.waitInput(ghost)
            }
            await goOffline(c)
            c.proxy.setTarget(srv2.port)
            await goOnline(c)
            assert.equal(await pm, 'connection lost')
            assert.equal(await guardPm(pmPlain, 15000, '一般發布'), 'done')
            await guardPm(c.req.publish('st/barrier', 1, 2), 15000, '屏障')
            assert.deepEqual(srv2.events.filter((e) => e.type === 'publish').map((e) => e.topic), ['st/plain', 'st/barrier'])
        })
    }

    it('T-SET-10: 已獲確認之請求, 其封包識別碼其後由一般發布使用者, 重連而無session時該發布照常重送並獲確認', async function() {
        let c = await newReq()
        let mid = 100
        let nextId = () => { //識別碼由mqtt.js依序循環配置, 以設定其下一個值使兩則取得相同者
            c.client.messageIdProvider.nextId = mid
        }
        let pmAck = waitEvent(c.client, 'packetreceive', { pred: (p) => p.cmd === 'pubcomp' && p.messageId === mid, ms: 15000 })
        nextId()
        assert.equal(await guardPm(ask(c.req, 'in-10'), 15000, '請求'), 'in-10')
        await pmAck //前提: 請求以該識別碼送出並已獲確認

        c.proxy.pass('up', false)
        nextId()
        let pm = c.req.publish('st/plain-10', 'plain', 2)
        await c.proxy.waitDrop('up')
        assert.equal(c.client.getLastMessageId(), mid, '前提: 一般發布取得同一識別碼')
        await goOffline(c)
        await goOnline(c)
        assert.equal(await guardPm(pm, 15000, '一般發布'), 'done')
        assert.equal(srv.events.filter((e) => e.type === 'publish' && e.topic === 'st/plain-10').length, 1)
    })

    it('T-SET-03: 重連被拒絕(CONNACK非0)者不視為遺失session: 等待中之請求不reject connection lost, 依逾時了結', async function() {
        let srv2 = await newServer({ tokens: ['another-token'] })
        closers.push(() => guardPm(srv2.wps.clear(), 15000, 'server2之clear'))
        let c = await newReq()
        c.req.on('error', () => {})
        let pm = expectReject(ask(c.req, 'ghost-03', { timeout: 2000 }), 15000, 'ghost')
        await provider.waitInput('ghost-03')
        await goOffline(c)
        let pmRefused = waitEvent(c.client, 'packetreceive', { pred: (p) => p.cmd === 'connack' && p.returnCode !== 0, ms: 15000 })
        c.proxy.setTarget(srv2.port)
        c.proxy.restore()
        await pmRefused
        assert.equal(await pm, 'request timeout')
    })

    for (let name of ['offline', 'close']) {
        it(`T-SET-04[${name}]: 於${name}監聽器內呼叫者屬斷線期間才發出: 重連後無session亦照常送出並取得回應`, async function() {
            let c = await newReq()
            let input = `in-${name}`
            let pm = null
            c.req.on(name, () => {
                if (pm === null) {
                    pm = ask(c.req, input, { timeout: 30000 })
                }
            })
            await goOffline(c)
            await goOnline(c)
            assert.equal(await guardPm(pm, 15000, '請求'), input)
            assert.equal(countIn(input), 1)
        })
    }

    it('T-SET-05: 上線當下(connect監聽器內)clear()者, 已被喚醒之請求reject client cleared且不送出', async function() {
        let c = await newReq({ clientId: 'st-05' })
        await goOffline(c)
        let pm = expectReject(ask(c.req, 'ghost-05'), 15000, 'ghost')
        let pmClear = null
        c.req.on('connect', () => {
            pmClear = c.req.clear()
        })
        await goOnline(c)
        assert.equal(await pm, 'client cleared')
        await guardPm(pmClear, 15000, 'clear')
        let b = await newReq()
        assert.equal(await guardPm(ask(b.req, 'barrier-05'), 15000, '屏障'), 'barrier-05')
        assert.equal(countIn('ghost-05'), 0)
    })

    //dropAtConnect, 下一次上線之當下(等待者已被喚醒而尚未交給mqtt.js)即通知斷線
    let dropAtConnect = (c) => {
        c.req.once('connect', () => {
            c.client.stream.emit('close')
            c.proxy.cut()
        })
    }

    for (let [name, optClient] of [['有給clientId', { clientId: 'st-06' }], ['未給clientId', {}]]) {
        it(`T-SET-06[${name}]: 上線被喚醒後隨即又斷線者續等, 不交由mqtt.js暫存: 其後逾時即不送出, 未逾時者於再上線時送出恰一次`, async function() {
            let [ghost, keep] = [`ghost-06-${name}`, `keep-06-${name}`]
            let c = await newReq(optClient)
            let pmGhost = expectReject(ask(c.req, ghost, { timeout: 2000 }), 15000, 'ghost')
            let pmKeep = ask(c.req, keep, { timeout: 30000 })
            pmKeep.catch(() => {}) //其結果於下方判定
            c.client.stream.emit('close') //同一輪內即通知斷線: 兩請求停在交給mqtt.js之前
            await goOffline(c)
            dropAtConnect(c)
            await goOnline(c)
            assert.equal(await pmGhost, 'request timeout')
            await goOnline(c)
            assert.equal(await guardPm(pmKeep, 15000, '未逾時者'), keep)
            assert.equal(await guardPm(ask(c.req, 'barrier-06'), 15000, '屏障'), 'barrier-06')
            assert.deepEqual([ghost, keep].map((x) => countIn(x)), [0, 1])
        })
    }

    for (let [name, optClient] of [['未給clientId', {}], ['有給clientId而伺服器端已無其session', { clientId: 'st-11' }]]) {
        it(`T-SET-11[${name}]: 重連後無session時依請求是否已送出而定: 已送出而未回應者(已獲確認與未獲確認)皆reject connection lost, 斷線期間發出而上線後隨即又斷線者續等並於再上線時送出恰一次`, async function() {
            let s2 = srv
            if (optClient.clientId) {
                s2 = await newServer()
                closers.push(() => guardPm(s2.wps.clear(), 15000, 'server2之clear'))
                let p2 = await startProvider(s2, { ...opt, port: s2.port }, 'st-svc')
                closers.push(() => guardPm(p2.wpc.clear(), 15000, '提供者2之clear'))
            }
            let [acked, unacked, keep] = ['acked', 'unacked', 'keep'].map((x) => `${x === 'keep' ? '' : 'ghost-'}${x}-11-${name}`)
            let c = await newReq(optClient)
            let settled = []
            let run = (input) => ask(c.req, input, { timeout: 30000 }).then((r) => settled.push([input, r]), (err) => settled.push([input, `reject ${err}`]))

            //acked: 已獲確認而等待回應; unacked: PUBLISH已送出而未到達伺服器端
            let pmAck = waitEvent(c.client, 'packetreceive', { pred: (p) => p.cmd === 'pubcomp', ms: 15000 })
            let pms = [run(acked)]
            await provider.waitInput(acked)
            await pmAck
            c.proxy.pass('up', false)
            pms.push(run(unacked))
            await c.proxy.waitDrop('up')
            await goOffline(c)

            //斷線期間發出, 上線當下又斷線
            let pmKeep = run(keep)
            c.proxy.setTarget(s2.port)
            dropAtConnect(c)
            await goOnline(c)
            await guardPm(Promise.all(pms), 15000, '已送出者')
            assert.deepEqual(settled, [[acked, 'reject connection lost'], [unacked, 'reject connection lost']])

            await goOnline(c)
            await guardPm(pmKeep, 15000, '未送出者')
            assert.deepEqual(settled[2], [keep, keep])
            assert.equal(await guardPm(ask(c.req, 'barrier-11'), 15000, '屏障'), 'barrier-11')
            assert.deepEqual([countIn(acked, s2), countIn(unacked, s2), countIn(keep, s2)], [s2 === srv ? 1 : 0, 0, 1])
        })
    }

    //spyLongTimer, 記錄逾100秒之計時器, 回傳{ left(尚未清除者之數目), made(建立數), restore }
    let spyLongTimer = () => {
        let live = new Set()
        let made = 0
        let set = globalThis.setTimeout
        let clr = globalThis.clearTimeout
        globalThis.setTimeout = (f, ms, ...args) => {
            let h = set(f, ms, ...args)
            if (ms >= 100000) {
                live.add(h)
                made++
            }
            return h
        }
        globalThis.clearTimeout = (h) => {
            live.delete(h)
            return clr(h)
        }
        return {
            left: () => live.size,
            made: () => made,
            restore: () => {
                globalThis.setTimeout = set
                globalThis.clearTimeout = clr
            },
        }
    }

    for (let bSubscribed of [true, false]) {
        it(`T-SET-07[${bSubscribed ? '曾上線且收件主題已訂閱' : '從未上線'}]: 離線期間100筆請求逾時後, 其等待上線之登記與計時器皆已釋放, 不待clear()`, async function() {
            let req = null
            if (bSubscribed) {
                let c = await newReq()
                await goOffline(c)
                req = c.req
            }
            else {
                req = new WPubsubClientComu('', [], { url, port: await getFreePort(), token, timeReconnect: 100 })
                closers.push(() => guardPm(req.clear(), 15000, 'clear'))
            }
            let spy = spyLongTimer()
            try {
                assert.equal(countWaiters(req), 0)
                let pms = Array.from({ length: 100 }, (v, i) => expectReject(ask(req, `ghost-07-${i}`, { timeout: 1000 }), 15000, `第${i}筆`))
                await new Promise((resolve) => setImmediate(resolve))
                assert.ok(countWaiters(req) > 0 && spy.made() > 0, '前提: 有等待上線者及其計時器')
                assert.deepEqual(await Promise.all(pms), Array(100).fill('request timeout'))
                assert.deepEqual({ waiters: countWaiters(req), timers: spy.left() }, { waiters: 0, timers: 0 })
            }
            finally {
                spy.restore()
            }
        })
    }

    it('T-SET-08: 了結之當下即同步釋放: optReq.onTrace收到timeout事件時, 該次等待上線之登記已移除', async function() {
        let c = await newReq()
        await goOffline(c)
        let seen = []
        let r = await expectReject(ask(c.req, 'ghost-08', { timeout: 100, onTrace: (e) => seen.push([e.type, countWaiters(c.req)]) }), 15000, 'ghost')
        assert.equal(r, 'request timeout')
        assert.deepEqual(seen, [['start', 0], ['timeout', 0], ['settle', 0]])
    })

    it('T-SET-12: optReq.onTrace之settle事件之by為實際勝出者: 逾時(等待上線中、等待回應中)為timeout且呼叫端得固定字串, 成功、clear()為pm; 於timeout事件內呼叫clear()者仍為逾時', async function() {
        let c = await newReq()
        let run = async(input, optReq = {}, f = null) => {
            let evs = []
            let pm = ask(c.req, input, {
                timeout: 30000,
                ...optReq,
                onTrace: (e) => {
                    evs.push(e.type === 'settle' ? [e.type, e.by, e.ok] : [e.type])
                    if (e.type === 'timeout' && f) {
                        f()
                    }
                },
            })
            let r = await guardPm(pm.then((v) => v, (err) => `reject ${typeof err} ${err}`), 15000, input)
            return [r, evs]
        }
        let byTimeout = ['reject string request timeout', [['start'], ['timeout'], ['settle', 'timeout', false]]]
        assert.deepEqual(await run('in-12'), ['in-12', [['start'], ['settle', 'pm', true]]])
        assert.deepEqual(await run('ghost-12-a', { timeout: 300 }), byTimeout) //已送出, 等待回應中
        await provider.waitInput('ghost-12-a')
        await goOffline(c)
        assert.deepEqual(await run('ghost-12-b', { timeout: 100 }), byTimeout) //等待上線中
        let pmWait = run('ghost-12-c')
        assert.deepEqual(await run('ghost-12-d', { timeout: 100 }, () => c.req.clear()), byTimeout)
        assert.deepEqual(await pmWait, ['reject string client cleared', [['start'], ['settle', 'pm', false]]])
    })

    it('T-SET-09: 請求已逾時後才到之回應不改變結果, 其後之請求照常', async function() {
        let c = await newReq()
        let cap = captureLog()
        try {
            assert.equal(await expectReject(ask(c.req, 'ghost-09', { timeout: 500 }), 15000, 'ghost'), 'request timeout')
            await provider.waitInput('ghost-09')
            provider.release('ghost-09')
            assert.equal(await guardPm(ask(c.req, 'after-09'), 15000, '其後之請求'), 'after-09')
        }
        finally {
            cap.restore()
        }
        assert.deepEqual(cap.texts, [])
    })

})
