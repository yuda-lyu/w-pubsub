import assert from 'assert'
import net from 'net'
import path from 'path'
import { execFile } from 'child_process'
import { fileURLToPath } from 'url'
import WPubsubClient from '../src/WPubsubClient.mjs'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    guardPm,
    expectReject,
    captureLog,
    getTmpDir,
    cleanDir,
    waitEvent,
    makeInbox,
    waitServerSubscribed,
    startServer
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): 超過65535位元組之topic於各收topic之公開入口拒絕, 對應規則帳本R-CLIENT-04
//規格: MQTT字串欄位以2位元組記長度, topic之UTF-8位元組數上限65535; 超過者各入口(subscribe、unsubscribe、publish、reqServiceFunc)以固定訊息(不含topic)reject,
//先於任何送出(mqtt.js遇超長者寫入半個封包, 連線卡死, 斷線時其內部Promise未處理而使行程結束); 65535以內照常
describe('api-topic-limit', function() {

    this.timeout(120000)

    let port = 8778 //各測試檔須使用不同port
    let host = '127.0.0.1'
    let dir = getTmpDir('api-topic-limit')
    let url = 'mqtt://127.0.0.1'
    let child = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'tools', 'childLongTopic.mjs')

    let mSub = 'invalid topic: must be a string of at most 65535 bytes'
    let mPub = 'invalid topic: must be a non-empty string without + or # of at most 65535 bytes'
    let mElem = (i) => `invalid topic[${i}]: must be a string of at most 65535 bytes`

    //界線: 恰65535位元組(單位元組、多位元組、混合)與超過者
    let atMax = [
        ['單位元組', 'a'.repeat(65535)],
        ['多位元組', '中'.repeat(21845)],
        ['混合', 'a'.repeat(65532) + '中'],
    ]
    let overMax = [
        ['單位元組65536', 'a'.repeat(65536)],
        ['多位元組65538(字元數21846)', '中'.repeat(21846)],
        ['混合65537(字元數65535)', 'a'.repeat(65534) + '中'],
    ]

    let srv = null
    let clients = []
    let seq = 0

    let track = (c) => {
        clients.push(c)
        return c
    }

    //newClient, 建立WPubsubClient並等connect; 回傳{ wpc, inbox, id }
    let newClient = async() => {
        let id = `tl-${++seq}`
        let wpc = track(new WPubsubClient({ url, port, clientId: id, timeReconnect: 300 }))
        let inbox = makeInbox(wpc)
        await waitEvent(wpc, 'connect')
        return { wpc, inbox, id }
    }

    //subsOf, server端subscribe事件中某clientId訂閱過之topic
    let subsOf = (id) => srv.events
        .filter((e) => e.type === 'subscribe' && e.clientId === id)
        .flatMap((e) => e.subscriptions.map((s) => s.topic))

    //reject, 斷言pm以固定訊息reject(訊息不含topic)
    let reject = async(pm, msg, label) => {
        let e = await expectReject(pm, 5000, label)
        assert.ok(e === msg, `${label}: 應reject「${msg}」, 實得「${String(e && e.message ? e.message : e).slice(0, 200)}」`)
    }

    //healthy, 同一連線其後照常: 訂閱、發布、收訊(超長者若已寫入封包則此處卡死)
    let healthy = async({ wpc, inbox }, label) => {
        let t = `tl/healthy/${++seq}`
        await guardPm(wpc.subscribe(t, 1), 5000, `${label}: 其後之訂閱`)
        await guardPm(wpc.publish(t, `ok-${seq}`, 1), 5000, `${label}: 其後之發布`)
        await inbox.waitMatch((m) => m.topic === t, 5000)
    }

    before(async function() {
        cleanDir(dir)
        srv = await startServer({ port, host, storage: `${dir}/db` })
    })

    afterEach(async function() {
        for (let c of clients.splice(0)) {
            await guardPm(c.clear(), 5000, 'clear').catch(() => {})
        }
    })

    after(async function() {
        await srv.wps.clear()
        cleanDir(dir)
    })

    it('T-TOPIC-01: subscribe之topic恰65535位元組(含多位元組)照常訂閱並收訊; 65536起reject固定訊息, server端無該訂閱, 同一連線其後照常', async function() {
        let a = await newClient()
        for (let [name, t] of atMax) {
            assert.ok(Buffer.byteLength(t) === 65535, `前提: ${name}應恰65535位元組`)
            let granted = await guardPm(a.wpc.subscribe(t, 1), 10000, `${name}之訂閱`)
            assert.ok(granted.length === 1 && granted[0].topic === t && granted[0].qos === 1, `${name}: 應授予該訂閱`)
            await guardPm(a.wpc.publish(t, name, 1), 10000, `${name}之發布`)
            await a.inbox.waitMatch((m) => m.topic === t && m.message === name, 10000)
        }
        let before = subsOf(a.id).length
        for (let [name, t] of overMax) {
            assert.ok(Buffer.byteLength(t) > 65535, `前提: ${name}應超過65535位元組`)
            await reject(a.wpc.subscribe(t, 1), mSub, name)
        }
        await healthy(a, '超長之訂閱')
        assert.ok(subsOf(a.id).length === before + 1, `超長者不得送出, 應只多出其後之1筆訂閱, 實多${subsOf(a.id).length - before}筆`)
    })

    it('T-TOPIC-02: unsubscribe之topic恰65535位元組照常取消; 65536起reject固定訊息, 同一連線其後照常', async function() {
        let a = await newClient()
        for (let [name, t] of atMax) {
            await guardPm(a.wpc.subscribe(t, 1), 10000, `${name}之訂閱`)
            let r = await guardPm(a.wpc.unsubscribe(t), 10000, `${name}之取消訂閱`)
            assert.ok(r === undefined, `${name}: unsubscribe應resolve`)
        }
        //取消確已生效: 其後發布至其中一個topic, 以同一連線之探針訊息為閘門, 閘門到達時前者不得收到
        let t0 = atMax[0][1]
        await guardPm(a.wpc.publish(t0, 'after-unsub', 1), 10000, '取消後之發布')
        await healthy(a, '取消後')
        await new Promise((resolve) => setTimeout(resolve, 300)) //否定斷言之短觀察窗, 只用於閘門之後
        assert.ok(!a.inbox.msgs.some((m) => m.message === 'after-unsub'), '取消訂閱後不得再收到')
        for (let [name, t] of overMax) {
            await reject(a.wpc.unsubscribe(t), mSub, name)
        }
        await healthy(a, '超長之取消訂閱')
    })

    it('T-TOPIC-03: publish之topic恰65535位元組照常送達; 65536起reject固定訊息(行為保持), 同一連線其後照常', async function() {
        let a = await newClient()
        for (let [name, t] of atMax) {
            await guardPm(a.wpc.subscribe(t, 1), 10000, `${name}之訂閱`)
            let r = await guardPm(a.wpc.publish(t, name, 1), 10000, `${name}之發布`)
            assert.ok(r === 'done', `${name}: 應resolve 'done'`)
            await a.inbox.waitMatch((m) => m.topic === t && m.message === name, 10000)
        }
        for (let [name, t] of overMax) {
            await reject(a.wpc.publish(t, name, 1), mPub, name)
        }
        await healthy(a, '超長之發布')
    })

    it('T-TOPIC-04: subscribe、unsubscribe之陣列與物件形式: 任一主題超長即整批reject(陣列帶索引), 不送出任何主題; 有效之陣列與物件照常', async function() {
        let a = await newClient()
        let long = 'b'.repeat(65536)
        let at = 'c'.repeat(65535)

        //有效之陣列與物件
        let g1 = await guardPm(a.wpc.subscribe(['tl/arr/1', at], 1), 10000, '陣列')
        assert.ok(g1.length === 2 && g1[0].topic === 'tl/arr/1' && g1[1].topic === at, '陣列之授予應依序')
        let g2 = await guardPm(a.wpc.subscribe({ 'tl/obj/1': { qos: 1 }, [`${at.slice(0, -1)}d`]: { qos: 0 } }, 1), 10000, '物件')
        assert.ok(g2.length === 2 && g2[0].topic === 'tl/obj/1' && g2[0].qos === 1 && g2[1].qos === 0, '物件之授予應依鍵')
        await guardPm(a.wpc.unsubscribe(['tl/arr/1', at]), 10000, '陣列取消')

        let before = subsOf(a.id).length
        await reject(a.wpc.subscribe(['tl/arr/ok', long], 1), mElem(1), '陣列第2項超長')
        await reject(a.wpc.subscribe([long, 'tl/arr/ok'], 1), mElem(0), '陣列第1項超長')
        await reject(a.wpc.subscribe(['tl/arr/ok', 'tl/arr/ok2', long], 1), mElem(2), '陣列第3項超長')
        await reject(a.wpc.subscribe({ 'tl/obj/ok': { qos: 1 }, [long]: { qos: 1 } }, 1), mSub, '物件之鍵超長')
        await reject(a.wpc.unsubscribe(['tl/obj/1', long]), mElem(1), '取消陣列超長')
        await healthy(a, '超長之陣列')
        assert.ok(subsOf(a.id).length === before + 1, '含超長主題之整批不得送出任何主題')
    })

    it('T-TOPIC-05: 尚未上線時超長者即reject(不等待上線); 呼叫端於等待期間改寫其陣列或物件, 不影響送出之內容', async function() {
        let p = await new Promise((resolve) => {
            let s = net.createServer()
            s.listen(0, host, () => {
                let n = s.address().port
                s.close(() => resolve(n))
            })
        })
        let long = 'e'.repeat(65536)
        let wpc = track(new WPubsubClient({ url, port: p, clientId: 'tl-late', timeReconnect: 100 }))
        let arr = ['tl/late/arr']
        let obj = { 'tl/late/obj': { qos: 1 } }
        let srvLate = null
        let startLate = async() => {
            srvLate = srvLate || await startServer({ port: p, host, storage: `${dir}/db-late` })
        }
        try {
            await reject(wpc.subscribe(long, 1), mSub, '尚未上線之超長訂閱')
            await reject(wpc.unsubscribe(long), mSub, '尚未上線之超長取消')

            let arrUnsub = ['tl/late/unsub']
            let pmArr = wpc.subscribe(arr, 1)
            let pmObj = wpc.subscribe(obj, 1)
            let pmUnsub = wpc.unsubscribe(arrUnsub)
            arr.push(long)
            obj[long] = { qos: 1 }
            arrUnsub.push(long)
            await startLate()

            let g1 = await guardPm(pmArr, 10000, '陣列之訂閱')
            assert.deepStrictEqual(g1.map((s) => s.topic), ['tl/late/arr'], '送出者應為呼叫當下之陣列內容')
            let g2 = await guardPm(pmObj, 10000, '物件之訂閱')
            assert.deepStrictEqual(g2.map((s) => s.topic), ['tl/late/obj'], '送出者應為呼叫當下之物件內容')
            let r = await guardPm(pmUnsub, 10000, '陣列之取消訂閱(送出者應為呼叫當下之內容)')
            assert.ok(r === undefined, '取消訂閱應resolve')
        }
        finally {
            await startLate() //斷言失敗時仍啟動, 使等待上線之呼叫得以了結
            clients.splice(clients.indexOf(wpc), 1)
            await guardPm(wpc.clear(), 5000, 'clear').catch(() => {})
            await srvLate.wps.clear()
        }
    })

    it('T-TOPIC-06: reqServiceFunc組出之topic恰65535位元組照常往返; 超過者reject固定訊息(行為保持)', async function() {
        let svcName = 's'.repeat(65533)
        assert.ok(Buffer.byteLength(`${svcName}:f`) === 65535, '前提: 請求topic應恰65535位元組')
        let svc = track(new WPubsubClientComu(svcName, ['f'], { url, port, clientId: 'tl-svc', timeReconnect: 300 }))
        svc.on('procFun', ({ input, pm }) => {
            pm.resolve({ echo: input })
        })
        await waitServerSubscribed(srv, 'tl-svc', `${svcName}:f`, 10000)
        let req = track(new WPubsubClientComu('tl-req-svc', [], { url, port, clientId: 'tl-req', timeReconnect: 300 }))
        let r = await guardPm(req.reqServiceFunc(svcName, 'f', { k: 1 }), 15000, '界線內之調用')
        assert.deepStrictEqual(r, { echo: { k: 1 } })
        await reject(req.reqServiceFunc(`${svcName}s`, 'f', { k: 2 }), mPub, '超過者')
    })

    it('T-TOPIC-07: WPubsubClientComu建構之func組出之topic超過65535位元組: 行程與其餘func照常, 該func不訂閱並記錄固定訊息, 無未處理之拒絕', async function() {
        let long = 'g'.repeat(65536)
        let unhandled = []
        let onUnhandled = (reason) => {
            unhandled.push(String(reason))
        }
        process.on('unhandledRejection', onUnhandled)
        let log = captureLog()
        try {
            let svc = track(new WPubsubClientComu('tl-svc7', [long, 'f'], { url, port, clientId: 'tl-svc7-id', timeReconnect: 300 }))
            svc.on('procFun', ({ input, pm }) => {
                pm.resolve({ echo: input })
            })
            await waitServerSubscribed(srv, 'tl-svc7-id', 'tl-svc7:f', 10000)
            await log.waitText(mSub, 10000)
            //固定訊息不含值: 記錄不得帶出超長之主題
            assert.ok(!log.texts.some((s) => s.includes('g'.repeat(100))), '記錄不得含超長主題')
            let req = track(new WPubsubClientComu('tl-req7-svc', [], { url, port, clientId: 'tl-req7', timeReconnect: 300 }))
            let r = await guardPm(req.reqServiceFunc('tl-svc7', 'f', { k: 7 }), 15000, '其餘func之調用')
            assert.deepStrictEqual(r, { echo: { k: 7 } })
            assert.deepStrictEqual(subsOf('tl-svc7-id'), ['tl-svc7:f'], '超長之func不得訂閱')
        }
        finally {
            log.restore()
            process.off('unhandledRejection', onUnhandled)
        }
        await new Promise((resolve) => setImmediate(resolve))
        assert.ok(unhandled.length === 0, `不得有未處理之拒絕, 實得: ${[...new Set(unhandled)].join(' | ').slice(0, 300)}`)
    })

    //runChild, 於子行程(Node預設行為)執行一情境; 回傳{ code, obs(RESULT行, 無則null), stderr }
    let runChild = (scene) => {
        let dirScene = `${dir}/child-${scene}`
        return new Promise((resolve) => {
            execFile(process.execPath, [child, scene, dirScene], { windowsHide: true, timeout: 60000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
                let line = String(stdout).split('\n').find((l) => l.startsWith('RESULT '))
                resolve({ code: err ? err.code : 0, obs: line ? JSON.parse(line.slice(7)) : null, stderr: String(stderr) })
            })
        })
    }

    let childCases = [
        ['subscribe', mSub],
        ['subscribe-array', mElem(1)],
        ['subscribe-object', mSub],
        ['unsubscribe', mSub],
        ['unsubscribe-array', mElem(1)],
    ]
    for (let [scene, msg] of childCases) {
        it(`T-TOPIC-08(${scene}): Node預設行為下超長topic只使該呼叫reject固定訊息, 行程存活、連線其後照常、clear返回`, async function() {
            let r = await runChild(scene)
            assert.ok(r.code === 0 && r.obs !== null, `行程應正常結束: code=${r.code}, stderr=${r.stderr.slice(0, 600)}`)
            assert.ok(r.obs.reply.err === msg, `該呼叫應reject「${msg}」, 實得${JSON.stringify(r.obs.reply).slice(0, 200)}`)
            assert.deepStrictEqual(r.obs.after, { ok: [{ topic: 'child/after', qos: 1 }] }, '其後之訂閱應照常')
            assert.deepStrictEqual(r.obs.clear, { ok: null }, 'clear應返回')
        })
    }

    it('T-TOPIC-08(comu-func): Node預設行為下WPubsubClientComu之超長func不使行程結束, 其餘func照常訂閱、clear返回', async function() {
        let r = await runChild('comu-func')
        assert.ok(r.code === 0 && r.obs !== null, `行程應正常結束: code=${r.code}, stderr=${r.stderr.slice(0, 600)}`)
        assert.deepStrictEqual(r.obs.after, { ok: [{ topic: 'child/after', qos: 1 }] }, '其後之訂閱應照常')
        assert.deepStrictEqual(r.obs.clear, { ok: null }, 'clear應返回')
    })

})
