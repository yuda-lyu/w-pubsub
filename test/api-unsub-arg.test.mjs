import assert from 'assert'
import net from 'net'
import WPubsubClient from '../src/WPubsubClient.mjs'
import {
    guardPm,
    expectReject,
    getTmpDir,
    cleanDir,
    waitEvent,
    makeInbox,
    startServer
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): unsubscribe之引數只收字串或字串陣列, 其餘於送出前拒絕且連線不中斷, 對應規則帳本R-CLIENT-06
//規格: unsubscribe(topic)之topic為非空字串或非空字串之陣列(mqtt.js之unsubscribe不收subscribe之{主題:{qos}}物件形式);
//其他一律於等待上線前reject固定訊息(不含引數之值)且不送出; 修前mqtt.js對物件、數字、布林、bigint、symbol、包裝字串、類陣列物件、Date、Map、空字串(含陣列之空字串項)
//產生空或無效之取消清單, mqtt-packet銷毀連線(該呼叫reject Connection closed, 隨後重連), 其餘型別以原生TypeError或mqtt.js之訊息reject
describe('api-unsub-arg', function() {

    this.timeout(120000)

    let port = 8780 //各測試檔須使用不同port
    let host = '127.0.0.1'
    let dir = getTmpDir('api-unsub-arg')
    let url = 'mqtt://127.0.0.1'

    let mType = 'invalid topic: must be a string or an array of strings'
    let mEmpty = 'invalid topic: must be a non-empty string'
    let mElem = (i) => `invalid topic[${i}]: must be a non-empty string`
    let mLong = 'invalid topic: must be a string of at most 65535 bytes'
    let mLongElem = (i) => `invalid topic[${i}]: must be a string of at most 65535 bytes`

    let srv = null
    let clients = []
    let seq = 0

    let track = (c) => {
        clients.push(c)
        return c
    }

    //newClient, 建立WPubsubClient並等connect, 訂閱其專屬之keep主題(取消訂閱類呼叫之對照: 須始終保持); 回傳{ wpc, inbox, id, keep, st }
    //st為連線事件之計數: 連線不中斷即connect恆為1、close與offline恆為0
    let newClient = async() => {
        let id = `ua-${++seq}`
        let wpc = track(new WPubsubClient({ url, port, clientId: id, timeReconnect: 200 }))
        let st = { connect: 0, close: 0, offline: 0 }
        wpc.on('connect', () => {
            st.connect++
        })
        wpc.on('close', () => {
            st.close++
        })
        wpc.on('offline', () => {
            st.offline++
        })
        let inbox = makeInbox(wpc)
        await waitEvent(wpc, 'connect')
        let keep = `ua/keep/${id}`
        await guardPm(wpc.subscribe(keep, 1), 5000, 'keep之訂閱')
        return { wpc, inbox, id, keep, st }
    }

    //intact, 斷言連線未被中斷(事件計數、server端無該client之client-out)且既有訂閱照常(同一連線發布至keep主題並收到)
    let intact = async(c, label) => {
        let payload = `intact-${++seq}`
        await guardPm(c.wpc.publish(c.keep, payload, 1), 5000, `${label}: 其後之發布`)
        await c.inbox.waitMatch((m) => m.topic === c.keep && m.message === payload, 5000)
        assert.deepStrictEqual(c.st, { connect: 1, close: 0, offline: 0 }, `${label}: 連線不得被中斷(connect/close/offline計數)`)
        assert.ok(!srv.events.some((e) => e.type === 'client-out' && e.clientId === c.id), `${label}: server端不得記錄該client斷線`)
    }

    //reject, 斷言pm以固定訊息reject(訊息不含引數之值); 其後連線仍完好
    let reject = async(c, pm, msg, label) => {
        let e = await expectReject(pm, 5000, label)
        assert.ok(e === msg, `${label}: 應reject「${msg}」, 實得「${String(e && e.message ? e.message : e).slice(0, 200)}」`)
        await intact(c, label)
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

    it('T-UNSUB-01: 引數非字串且非陣列(物件、數字、布林、bigint、symbol、函數、包裝字串、類陣列物件、Date、Map、Set、null、undefined)一律reject固定訊息, 連線不中斷', async function() {
        let c = await newClient()
        let cases = [
            ['物件{主題:{qos}}', (k) => ({ [k]: { qos: 1 } })],
            ['空物件', () => ({})],
            ['數字', () => 1],
            ['NaN', () => NaN],
            ['true', () => true],
            ['false', () => false],
            ['bigint', () => 1n],
            ['symbol', () => Symbol('s')],
            ['函數', () => () => {}],
            ['包裝字串', (k) => new String(k)], // eslint-disable-line no-new-wrappers
            ['類陣列物件', (k) => ({ length: 1, 0: k })],
            ['Date', () => new Date(0)],
            ['Map', (k) => new Map([[k, 1]])],
            ['Set', (k) => new Set([k])],
            ['null', () => null],
            ['undefined', () => undefined],
        ]
        for (let [name, make] of cases) {
            await reject(c, c.wpc.unsubscribe(make(c.keep)), mType, name)
        }
    })

    it('T-UNSUB-02: 空字串(單獨、陣列之項)與陣列之非字串項(數字、null、undefined、空洞、物件、巢狀陣列、包裝字串、symbol、bigint)reject固定訊息(陣列帶索引), 連線不中斷', async function() {
        let c = await newClient()
        let k = c.keep
        await reject(c, c.wpc.unsubscribe(''), mEmpty, '空字串')
        let cases = [
            ['僅一項空字串', () => [''], 0],
            ['第2項空字串', () => [k, ''], 1],
            ['第1項數字', () => [1, k], 0],
            ['第2項null', () => [k, null], 1],
            ['第2項undefined', () => [k, undefined], 1],
            ['第2項空洞', () => [k, , k], 1], // eslint-disable-line no-sparse-arrays
            ['第1項物件', () => [{ [k]: 1 }, k], 0],
            ['第1項巢狀陣列', () => [[k]], 0],
            ['第3項包裝字串', () => [k, k, new String(k)], 2], // eslint-disable-line no-new-wrappers
            ['第2項symbol', () => [k, Symbol('s')], 1],
            ['第2項bigint', () => [k, 1n], 1],
        ]
        for (let [name, make, i] of cases) {
            await reject(c, c.wpc.unsubscribe(make()), mElem(i), name)
        }
        //型別與空字串之檢查先於長度: 無效項在前、超長項在後(及相反), 皆報無效項之索引
        let long = 'z'.repeat(65536)
        await reject(c, c.wpc.unsubscribe([1, long]), mElem(0), '無效項在前')
        await reject(c, c.wpc.unsubscribe([long, 1]), mElem(1), '超長項在前而其後有無效項')
        //既有之超長檢查維持(行為保持, 另見api-topic-limit.test.mjs)
        await reject(c, c.wpc.unsubscribe(long), mLong, '超長字串')
        await reject(c, c.wpc.unsubscribe([k, long]), mLongElem(1), '超長項')
    })

    it('T-UNSUB-03: 有效之字串與字串陣列照常取消(行為保持), 取消確已生效; 空陣列維持被拒(mqtt.js之既有行為)且連線不中斷', async function() {
        let c = await newClient()
        let [t1, t2, t3] = ['ua/v/1', 'ua/v/2', 'ua/v/3'].map((t) => `${t}/${c.id}`)
        await guardPm(c.wpc.subscribe([t1, t2, t3], 1), 5000, '三個主題之訂閱')
        let r1 = await guardPm(c.wpc.unsubscribe(t1), 5000, '字串之取消')
        assert.ok(r1 === undefined, '字串之取消應resolve')
        let r2 = await guardPm(c.wpc.unsubscribe([t2, t3]), 5000, '陣列之取消')
        assert.ok(r2 === undefined, '陣列之取消應resolve')
        //取消確已生效: 發布至三個主題, 再以同一連線之keep訊息為閘門, 閘門到達後(短觀察窗, 否定斷言)前者不得收到
        for (let t of [t1, t2, t3]) {
            await guardPm(c.wpc.publish(t, `after-unsub-${t}`, 1), 5000, '取消後之發布')
        }
        await intact(c, '有效之取消')
        await new Promise((resolve) => setTimeout(resolve, 300))
        assert.ok(!c.inbox.msgs.some((m) => String(m.message).startsWith('after-unsub-')), '取消訂閱後不得再收到')
        //空陣列: mqtt.js之既有行為(以Error reject, 不送出, 連線不中斷), 本套件不改
        let e = await expectReject(c.wpc.unsubscribe([]), 5000, '空陣列')
        assert.ok(e instanceof Error, '空陣列應以mqtt.js之Error reject')
        await intact(c, '空陣列')
    })

    it('T-UNSUB-04: 尚未上線時錯誤引數即reject(不等待上線, 不於其後上線時送出)', async function() {
        let p = await new Promise((resolve) => {
            let s = net.createServer()
            s.listen(0, host, () => {
                let n = s.address().port
                s.close(() => resolve(n))
            })
        })
        let wpc = track(new WPubsubClient({ url, port: p, clientId: 'ua-late', timeReconnect: 100 }))
        let inbox = makeInbox(wpc)
        let cases = [
            ['物件', () => ({ 'ua/late': { qos: 1 } }), mType],
            ['數字', () => 1, mType],
            ['空字串', () => '', mEmpty],
            ['陣列含數字', () => ['ua/late', 1], mElem(1)],
        ]
        for (let [name, make, msg] of cases) {
            let e = await expectReject(wpc.unsubscribe(make()), 3000, `尚未上線之${name}`)
            assert.ok(e === msg, `尚未上線之${name}: 應reject「${msg}」, 實得「${String(e && e.message ? e.message : e).slice(0, 200)}」`)
        }

        //不於其後上線時送出: 於同一埠起broker使該client上線, 上線後不得被銷毀連線(修前之無效引數會於上線時才送出, mqtt-packet即銷毀連線),
        //其後之訂閱與發布照常往返, 且上線後無close、server端無該client之client-out
        let online = waitEvent(wpc, 'connect', { desc: '其後上線', ms: 15000 })
        online.catch(() => {})
        let late = await startServer({ port: p, host, storage: `${dir}/db-late` })
        try {
            await online
            let closes = 0
            wpc.on('close', () => {
                closes++
            })
            let keep = 'ua/late/keep'
            await guardPm(wpc.subscribe(keep, 1), 5000, '上線後之訂閱')
            await guardPm(wpc.publish(keep, 'late-ok', 1), 5000, '上線後之發布')
            await inbox.waitMatch((m) => m.topic === keep && m.message === 'late-ok', 5000)
            assert.ok(closes === 0, `上線後連線不得被中斷, 實得close ${closes}次`)
            assert.ok(!late.events.some((e) => e.type === 'client-out' && e.clientId === 'ua-late'), 'server端不得記錄該client斷線')
        }
        finally {
            await late.wps.clear() //用戶端由afterEach清除
        }
    })

    it('T-UNSUB-05: 讀取即拋錯之引數(已撤銷之Proxy、取值拋錯之Proxy陣列)以rejection呈現而非同步拋出或中斷連線(行為保持)', async function() {
        let c = await newClient()
        let r = Proxy.revocable([], {})
        r.revoke()
        let handler = {
            get() {
                throw new Error('boom')
            }
        }
        let boom = new Proxy([c.keep], handler)
        //已撤銷之Proxy: Array.isArray即拋原生TypeError; 取值拋錯之Proxy陣列: slice讀取時拋出該存取器之Error('boom'); 兩者皆非本套件之固定訊息(字串)
        let cases = [
            ['已撤銷之Proxy', r.proxy, (e) => e instanceof TypeError],
            ['取值拋錯之Proxy陣列', boom, (e) => e instanceof Error && e.message === 'boom'],
        ]
        for (let [name, arg, isExpected] of cases) {
            let pm = null
            try {
                pm = c.wpc.unsubscribe(arg)
            }
            catch (e) {
                assert.fail(`${name}: 不得同步拋出(${String(e && e.message).slice(0, 100)})`)
            }
            let e = await expectReject(pm, 5000, name)
            assert.ok(isExpected(e), `${name}: 應以原生拋出之錯誤reject, 實得「${String(e && e.message ? e.message : e).slice(0, 100)}」`)
            await intact(c, name)
        }
    })

})
