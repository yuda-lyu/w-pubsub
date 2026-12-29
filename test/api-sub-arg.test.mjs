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


//整合測試(本機起broker與client, 不連外): subscribe之引數只收「非空字串、非空字串之陣列、{主題:{qos}}物件」, 其餘於送出前拒絕且連線不中斷, 對應規則帳本R-CLIENT-07
//規格: subscribe(topic, qos)之topic為非空字串, 或非空字串之陣列, 或一般物件{主題:{qos}}(鍵為非空字串, 值為一般物件且其qos為0、1或2); qos(第2引數, 未給為2)於字串與陣列形式為0、1或2(物件形式以各主題之qos為準, mqtt.js不使用第2引數, 不檢查);
//其他一律於等待上線前reject固定訊息(不含引數之值)且整批不送出; 修前mqtt.js對空字串、包裝字串、陣列之空字串項與包裝字串項、物件之空鍵、值為{}或非物件或qos非數字者、類陣列物件、qos引數非數字者(字串與陣列形式)
//產生無效之訂閱清單, mqtt-packet銷毀連線(該呼叫reject Connection closed, 隨後session重送訂閱而反覆重連); 其餘無效者以Invalid topic或原生TypeError reject, 或(qos為3、-1、1.5、NaN)靜默降為qos 0
describe('api-sub-arg', function() {

    this.timeout(120000)

    let port = 8781 //各測試檔須使用不同port
    let host = '127.0.0.1'
    let dir = getTmpDir('api-sub-arg')
    let url = 'mqtt://127.0.0.1'

    let mType = 'invalid topic: must be a string, an array of strings or a { topic: { qos } } object'
    let mEmpty = 'invalid topic: must be a non-empty string'
    let mElem = (i) => `invalid topic[${i}]: must be a non-empty string`
    let mOpt = 'invalid topic: must be an object whose values are objects with qos 0, 1 or 2'
    let mQos = 'invalid qos: must be one of 0, 1, 2'
    let mLong = 'invalid topic: must be a string of at most 65535 bytes'
    let mLongElem = (i) => `invalid topic[${i}]: must be a string of at most 65535 bytes`

    let srv = null
    let clients = []
    let seq = 0

    let track = (c) => {
        clients.push(c)
        return c
    }

    //subCount, server端收到該client之SUBSCRIBE封包數
    let subCount = (c) => srv.events.filter((e) => e.type === 'subscribe' && e.clientId === c.id).length

    //newClient, 建立WPubsubClient並等connect, 訂閱其專屬之keep主題(其後呼叫之對照: 須始終保持); 回傳{ wpc, inbox, id, keep, st }
    //st為連線事件之計數: 連線不中斷即connect恆為1、close與offline恆為0
    let newClient = async() => {
        let id = `sa-${++seq}`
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
        let keep = `sa/keep/${id}`
        await guardPm(wpc.subscribe(keep, 1), 5000, 'keep之訂閱')
        return { wpc, inbox, id, keep, st }
    }

    //intact, 斷言連線未被中斷(事件計數、server端無該client之client-out)且既有訂閱照常(同一連線發布至keep主題並收到)
    //收到keep訊息時, 先前於同一連線送出之封包皆已由broker處理, 故其後之server端紀錄含先前送出之全部訂閱
    let intact = async(c, label) => {
        let payload = `intact-${++seq}`
        await guardPm(c.wpc.publish(c.keep, payload, 1), 5000, `${label}: 其後之發布`)
        await c.inbox.waitMatch((m) => m.topic === c.keep && m.message === payload, 5000)
        assert.deepStrictEqual(c.st, { connect: 1, close: 0, offline: 0 }, `${label}: 連線不得被中斷(connect/close/offline計數)`)
        assert.ok(!srv.events.some((e) => e.type === 'client-out' && e.clientId === c.id), `${label}: server端不得記錄該client斷線`)
    }

    //reject, 斷言呼叫以固定訊息reject(訊息不含引數之值), 不同步拋出, 整批不送出(server端之SUBSCRIBE數不變); 其後連線仍完好
    let reject = async(c, make, msg, label) => {
        let before = subCount(c)
        let pm = null
        try {
            pm = make()
        }
        catch (e) {
            assert.fail(`${label}: 不得同步拋出(${String(e && e.message).slice(0, 100)})`)
        }
        let e = await expectReject(pm, 5000, label)
        assert.ok(e === msg, `${label}: 應reject「${msg}」, 實得「${String(e && e.message ? e.message : e).slice(0, 200)}」`)
        await intact(c, label)
        assert.ok(subCount(c) === before, `${label}: 無效引數不得送出任何訂閱`)
    }

    //granted, 將訂閱結果轉為[[主題, qos], ...]
    let granted = (g) => g.map((s) => [s.topic, s.qos])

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

    it('T-SUB-01: topic非字串、非陣列、非一般物件(數字、布林、bigint、symbol、函數、包裝字串、Date、Map、Set、null、undefined、類別實例、原型非Object.prototype之物件)一律reject固定訊息, 連線不中斷', async function() {
        let c = await newClient()
        class Holder {
            constructor(k) {
                this[k] = { qos: 1 }
            }
        }
        let cases = [
            ['數字', () => 1],
            ['NaN', () => NaN],
            ['true', () => true],
            ['false', () => false],
            ['bigint', () => 1n],
            ['symbol', () => Symbol('s')],
            ['函數', () => () => {}],
            ['包裝字串', (k) => new String(k)], // eslint-disable-line no-new-wrappers
            ['Date', () => new Date(0)],
            ['Map', (k) => new Map([[k, { qos: 1 }]])],
            ['Set', (k) => new Set([k])],
            ['null', () => null],
            ['undefined', () => undefined],
            ['類別實例', (k) => new Holder(k)],
            ['原型為一般物件之物件', (k) => Object.create({ [k]: { qos: 1 } })],
        ]
        for (let [name, make] of cases) {
            await reject(c, () => c.wpc.subscribe(make(c.keep), 1), mType, name)
        }
    })

    it('T-SUB-02: 空字串(單獨、陣列之項)與陣列之非字串項(數字、null、undefined、空洞、物件、巢狀陣列、包裝字串、symbol、bigint)reject固定訊息(陣列帶索引), 整批不送出, 連線不中斷', async function() {
        let c = await newClient()
        let k = `sa/x/${c.id}`
        await reject(c, () => c.wpc.subscribe('', 1), mEmpty, '空字串')
        let cases = [
            ['僅一項空字串', () => [''], 0],
            ['第2項空字串(其前之有效主題亦不得送出)', () => [k, ''], 1],
            ['第1項數字', () => [1, k], 0],
            ['第2項null', () => [k, null], 1],
            ['第2項undefined', () => [k, undefined], 1],
            ['第2項空洞', () => [k, , k], 1], // eslint-disable-line no-sparse-arrays
            ['第1項物件', () => [{ [k]: { qos: 1 } }, k], 0],
            ['第1項巢狀陣列', () => [[k]], 0],
            ['第3項包裝字串', () => [k, k, new String(k)], 2], // eslint-disable-line no-new-wrappers
            ['第2項symbol', () => [k, Symbol('s')], 1],
            ['第2項bigint', () => [k, 1n], 1],
        ]
        for (let [name, make, i] of cases) {
            await reject(c, () => c.wpc.subscribe(make(), 1), mElem(i), name)
        }
        //型別與空字串之檢查先於長度: 無效項在前、超長項在後(及相反), 皆報無效項之索引
        let long = 'z'.repeat(65536)
        await reject(c, () => c.wpc.subscribe([1, long], 1), mElem(0), '無效項在前')
        await reject(c, () => c.wpc.subscribe([long, 1], 1), mElem(1), '超長項在前而其後有無效項')
        //既有之超長檢查維持(行為保持, 另見api-topic-limit.test.mjs)
        await reject(c, () => c.wpc.subscribe(long, 1), mLong, '超長字串')
        await reject(c, () => c.wpc.subscribe([k, long], 1), mLongElem(1), '超長項')
        //無一被訂閱
        assert.ok(!srv.events.some((e) => e.type === 'subscribe' && e.clientId === c.id && e.subscriptions.some((s) => s.topic === k)), '無效之陣列不得有任一主題被訂閱')
    })

    it('T-SUB-03: 物件形式{主題:{qos}}之空鍵、值非一般物件(含falsy之null、undefined、0、false、空字串、NaN、0n)、值之qos非0/1/2、類陣列物件, 皆reject固定訊息, 整批不送出(含其前之有效主題), 連線不中斷', async function() {
        let c = await newClient()
        let k = `sa/o/${c.id}`
        let k2 = `sa/o2/${c.id}`
        class Opt {
            constructor() {
                this.qos = 1
            }
        }
        await reject(c, () => c.wpc.subscribe({ '': { qos: 1 } }, 1), mEmpty, '空鍵')
        await reject(c, () => c.wpc.subscribe({ [k]: { qos: 1 }, '': { qos: 1 } }, 1), mEmpty, '有效主題之後有空鍵')
        //falsy之值(null、undefined、0、false、空字串、NaN、0n)與類別實例之值為修前可用(mqtt.js之subOptions || opts使falsy改用第2引數、類別實例照常讀取qos)而本版改拒絕者(嚴格化, 見README之Breaking changes與需裁示),
        //此處釘住本版之取捨: 值只收一般物件, 且其qos須為自有可列舉之0、1、2
        let cases = [
            ['值為空物件', () => ({})],
            ['值為null', () => null],
            ['值為undefined', () => undefined],
            ['值為數字1', () => 1],
            ['值為數字0', () => 0],
            ['值為NaN', () => NaN],
            ['值為0n', () => 0n],
            ['值為字串', () => 'x'],
            ['值為空字串', () => ''],
            ['值為true', () => true],
            ['值為false', () => false],
            ['值為陣列', () => [1]],
            ['值為函數', () => () => {}],
            ['值為類別實例', () => new Opt()],
            ['值之qos於原型', () => Object.create({ qos: 1 })],
            ['值之qos為不可列舉屬性', () => Object.defineProperty({}, 'qos', { value: 1, enumerable: false })],
            ['qos為字串', () => ({ qos: '1' })],
            ['qos為null', () => ({ qos: null })],
            ['qos為undefined', () => ({ qos: undefined })],
            ['qos為包裝數字', () => ({ qos: new Number(1) })], // eslint-disable-line no-new-wrappers
            ['qos為true', () => ({ qos: true })],
            ['qos為bigint', () => ({ qos: 1n })],
            ['qos為3', () => ({ qos: 3 })],
            ['qos為-1', () => ({ qos: -1 })],
            ['qos為1.5', () => ({ qos: 1.5 })],
            ['qos為NaN', () => ({ qos: NaN })],
        ]
        for (let [name, make] of cases) {
            await reject(c, () => c.wpc.subscribe({ [k]: make() }, 1), mOpt, name)
            await reject(c, () => c.wpc.subscribe({ [k]: { qos: 1 }, [k2]: make() }, 1), mOpt, `${name}(其前有有效主題)`)
        }
        await reject(c, () => c.wpc.subscribe({ length: 1, 0: k }, 1), mOpt, '類陣列物件')
        await reject(c, () => c.wpc.subscribe({ resubscribe: true }, 1), mOpt, '名為resubscribe之主題而值為true')
        await reject(c, () => c.wpc.subscribe({ resubscribe: true, [k]: { qos: 1 } }, 1), mOpt, '名為resubscribe之主題而值為true(其後有有效主題)')
        //選項之檢查先於長度; 既有之超長檢查維持
        let long = 'z'.repeat(65536)
        await reject(c, () => c.wpc.subscribe({ [long]: { qos: 1 }, [k]: null }, 1), mOpt, '選項無效在超長鍵之後')
        await reject(c, () => c.wpc.subscribe({ [long]: { qos: 1 } }, 1), mLong, '物件之鍵超長')
        assert.ok(!srv.events.some((e) => e.type === 'subscribe' && e.clientId === c.id && e.subscriptions.some((s) => s.topic === k || s.topic === k2)), '無效之物件不得有任一主題被訂閱')
    })

    it('T-SUB-04: 第2引數qos不為0、1、2(null、字串、布林、物件、陣列、包裝數字、3、-1、1.5、NaN、Infinity、bigint、symbol、函數)於字串與陣列形式reject固定訊息, 主題無效者先報主題; 未給(undefined)為2; 物件形式不使用此引數故不檢查(行為保持)', async function() {
        let c = await newClient()
        let k = `sa/q/${c.id}`
        let bad = [
            ['null', null],
            ['字串1', '1'],
            ['字串x', 'x'],
            ['true', true],
            ['false', false],
            ['空物件', {}],
            ['空陣列', []],
            ['包裝數字', new Number(1)], // eslint-disable-line no-new-wrappers
            ['3', 3],
            ['-1', -1],
            ['1.5', 1.5],
            ['NaN', NaN],
            ['Infinity', Infinity],
            ['bigint', 1n],
            ['symbol', Symbol('q')],
            ['函數', () => {}],
        ]
        for (let [name, q] of bad) {
            await reject(c, () => c.wpc.subscribe(k, q), mQos, `字串形式之qos為${name}`)
            await reject(c, () => c.wpc.subscribe([k, `${k}/2`], q), mQos, `陣列形式之qos為${name}`)
        }
        //物件形式以各主題之qos為準, mqtt.js不使用第2引數: 無效之第2引數不檢查, 照常以各主題之qos訂閱(行為保持, 修前即如此)
        for (let [name, q] of bad) {
            let ko = `${k}/o-${name}`
            let go = await guardPm(c.wpc.subscribe({ [ko]: { qos: 1 } }, q), 5000, `物件形式之qos引數為${name}`)
            assert.deepStrictEqual(granted(go), [[ko, 1]], `物件形式之qos引數為${name}: 應以各主題之qos(1)訂閱`)
        }
        await intact(c, '物件形式之各qos引數')
        //主題無效者先報主題(主題之檢查含長度, 先於qos)
        await reject(c, () => c.wpc.subscribe('', null), mEmpty, '空字串且qos無效')
        await reject(c, () => c.wpc.subscribe('z'.repeat(65536), 3), mLong, '超長且qos無效')
        //未給(undefined)為2
        let g = await guardPm(c.wpc.subscribe(k, undefined), 5000, 'qos為undefined之訂閱')
        assert.deepStrictEqual(granted(g), [[k, 2]], 'qos未給應為2')
        await intact(c, 'qos為undefined')
    })

    it('T-SUB-05: 有效之字串、字串陣列、{主題:{qos}}物件(各主題之qos、其他選項、無原型之物件、名為resubscribe之主題)照常訂閱且確已生效; []、{}維持mqtt.js之Error且連線不中斷', async function() {
        let c = await newClient()
        let t = (n) => `sa/v/${n}/${c.id}`
        let sub = async(arg, qos, expected, label) => {
            let g = qos === undefined ? await guardPm(c.wpc.subscribe(arg), 5000, label) : await guardPm(c.wpc.subscribe(arg, qos), 5000, label)
            assert.deepStrictEqual(granted(g), expected, `${label}: 訂閱結果`)
        }
        //字串: 未給qos為2, 0、1、2照給
        await sub(t('s'), undefined, [[t('s'), 2]], '字串(未給qos)')
        await sub(t('s0'), 0, [[t('s0'), 0]], '字串qos 0')
        await sub(t('s1'), 1, [[t('s1'), 1]], '字串qos 1')
        await sub(t('s2'), 2, [[t('s2'), 2]], '字串qos 2')
        //陣列
        await sub([t('a1'), t('a2')], 1, [[t('a1'), 1], [t('a2'), 1]], '字串陣列')
        //物件: 各主題之qos, 其他選項不影響(mqtt.js 3.1.1不使用)
        await sub({ [t('o1')]: { qos: 1 }, [t('o0')]: { qos: 0 }, [t('o2')]: { qos: 2, nl: true, rap: true, rh: 1 } }, 2, [[t('o1'), 1], [t('o0'), 0], [t('o2'), 2]], '物件')
        //無原型之物件; 主題名恰為resubscribe者與其他主題相同
        let np = Object.create(null)
        np[t('np')] = { qos: 1 }
        await sub(np, 2, [[t('np'), 1]], '無原型之物件')
        await sub({ resubscribe: { qos: 1 }, [t('rs')]: { qos: 1 } }, 2, [['resubscribe', 1], [t('rs'), 1]], '含名為resubscribe之主題')
        //萬用字元
        await sub(`sa/w/+/${c.id}`, 1, [[`sa/w/+/${c.id}`, 1]], '單層萬用字元')
        //確已生效: 發布至各主題並收到(取qos 1)
        let topics = [t('s'), t('s0'), t('s1'), t('s2'), t('a1'), t('a2'), t('o1'), t('o0'), t('o2'), t('np'), t('rs'), 'resubscribe', `sa/w/x/${c.id}`]
        for (let tp of topics) {
            await guardPm(c.wpc.publish(tp, `m-${tp}`, 1), 5000, `發布至${tp}`)
        }
        await c.inbox.waitMatch((m) => topics.every((tp) => c.inbox.msgs.some((x) => x.topic === tp && x.message === `m-${tp}`)), 10000)
        await intact(c, '有效之訂閱')
        //[]、{}: mqtt.js之既有行為(以Error reject, 不送出, 連線不中斷), 本套件不改
        for (let [name, arg] of [['空陣列', []], ['空物件', {}]]) {
            let before = subCount(c)
            let e = await expectReject(c.wpc.subscribe(arg, 1), 5000, name)
            assert.ok(e instanceof Error, `${name}: 應以mqtt.js之Error reject`)
            await intact(c, name)
            assert.ok(subCount(c) === before, `${name}: 不得送出`)
        }
    })

    //newLate, 取一個未被監聽之埠並建立連該埠之client(尚未上線); 回傳{ p, wpc, inbox, st, start }, start()於同一埠起broker(只起一次)
    let newLate = async(id, name) => {
        let p = await new Promise((resolve) => {
            let s = net.createServer()
            s.listen(0, host, () => {
                let n = s.address().port
                s.close(() => resolve(n))
            })
        })
        let wpc = track(new WPubsubClient({ url, port: p, clientId: id, timeReconnect: 100 }))
        let inbox = makeInbox(wpc)
        let st = { close: 0 }
        let late = null
        return {
            wpc,
            inbox,
            st,
            get srv() {
                return late
            },
            start: async() => {
                late = late || await startServer({ port: p, host, storage: `${dir}/${name}` })
                return late
            },
        }
    }

    it('T-SUB-06: 尚未上線時無效引數即reject(不等待上線, 不於其後上線時送出)', async function() {
        let L = await newLate('sa-late', 'db-late')
        let k = 'sa/late/x'
        try {
            let cases = [
                ['空字串', () => '', mEmpty],
                ['數字', () => 1, mType],
                ['陣列含空字串', () => [k, ''], mElem(1)],
                ['物件值為null', () => ({ [k]: null }), mOpt],
                ['物件之qos為字串', () => ({ [k]: { qos: '1' } }), mOpt],
                ['物件之空鍵', () => ({ '': { qos: 1 } }), mEmpty],
            ]
            for (let [name, make, msg] of cases) {
                let e = await expectReject(L.wpc.subscribe(make(), 1), 3000, `尚未上線之${name}`)
                assert.ok(e === msg, `尚未上線之${name}: 應reject「${msg}」, 實得「${String(e && e.message ? e.message : e).slice(0, 200)}」`)
            }
            let eq = await expectReject(L.wpc.subscribe(k, '1'), 3000, '尚未上線之qos字串')
            assert.ok(eq === mQos, `尚未上線之qos字串: 應reject「${mQos}」, 實得「${String(eq && eq.message ? eq.message : eq).slice(0, 200)}」`)

            //不於其後上線時送出: 於同一埠起broker使之上線, 上線後不得被銷毀連線(修前之無效引數會於上線時才送出, mqtt-packet即銷毀連線),
            //其後之訂閱與發布照常往返, 且server端所收之SUBSCRIBE只有上線後之那一個有效訂閱
            let online = waitEvent(L.wpc, 'connect', { desc: '其後上線', ms: 15000 })
            online.catch(() => {})
            let late = await L.start()
            await online
            L.wpc.on('close', () => {
                L.st.close++
            })
            let keep = 'sa/late/keep'
            await guardPm(L.wpc.subscribe(keep, 1), 5000, '上線後之訂閱')
            await guardPm(L.wpc.publish(keep, 'late-ok', 1), 5000, '上線後之發布')
            await L.inbox.waitMatch((m) => m.topic === keep && m.message === 'late-ok', 5000)
            assert.ok(L.st.close === 0, `上線後連線不得被中斷, 實得close ${L.st.close}次`)
            assert.ok(!late.events.some((e) => e.type === 'client-out' && e.clientId === 'sa-late'), 'server端不得記錄該client斷線')
            let subs = late.events.filter((e) => e.type === 'subscribe' && e.clientId === 'sa-late').flatMap((e) => e.subscriptions.map((s) => s.topic))
            assert.deepStrictEqual(subs, [keep], 'server端只應收到上線後之有效訂閱')
        }
        finally {
            let late = await L.start() //斷言失敗時仍啟動, 使等待上線之呼叫得以了結
            clients.splice(clients.indexOf(L.wpc), 1)
            await guardPm(L.wpc.clear(), 5000, 'clear').catch(() => {})
            await late.wps.clear()
        }
    })

    it('T-SUB-07: 尚未上線時, 呼叫端於等待期間改寫物件之鍵與各主題之選項, 不影響送出之內容(檢查之值即送出之值)', async function() {
        let L = await newLate('sa-snap', 'db-snap')
        try {
            let opt = { qos: 1 }
            let obj = { 'sa/snap/a': opt }
            let pm = L.wpc.subscribe(obj, 2)
            //等待期間改寫: 選項之qos改為無效值(若為同一參考, 上線時送出即銷毀連線)、新增一個主題
            opt.qos = 'x'
            obj['sa/snap/b'] = { qos: 0 }
            let late = await L.start()
            let g = await guardPm(pm, 10000, '物件之訂閱(送出者應為呼叫當下之內容)')
            assert.deepStrictEqual(granted(g), [['sa/snap/a', 1]], '送出者應為呼叫當下之物件內容與選項')
            assert.ok(!late.events.some((e) => e.type === 'client-out' && e.clientId === 'sa-snap'), 'server端不得記錄該client斷線')
        }
        finally {
            let late = await L.start()
            clients.splice(clients.indexOf(L.wpc), 1)
            await guardPm(L.wpc.clear(), 5000, 'clear').catch(() => {})
            await late.wps.clear()
        }
    })

    it('T-SUB-08: 讀取即拋錯之引數(已撤銷之Proxy、取值拋錯之Proxy陣列、取鍵拋錯之Proxy物件、取值拋錯之存取器)以rejection呈現而非同步拋出或中斷連線(行為保持)', async function() {
        let c = await newClient()
        let r = Proxy.revocable([], {})
        r.revoke()
        let boom = () => {
            throw new Error('boom')
        }
        let arrBoom = new Proxy([c.keep], { get: boom })
        let objBoom = new Proxy({ [c.keep]: { qos: 1 } }, { ownKeys: boom })
        let getterBoom = {
            get [c.keep]() {
                return boom()
            }
        }
        //已撤銷之Proxy: Array.isArray即拋原生TypeError; 其餘為該存取器或陷阱之Error('boom'); 皆非本套件之固定訊息(字串)
        let cases = [
            ['已撤銷之Proxy', r.proxy, (e) => e instanceof TypeError],
            ['取值拋錯之Proxy陣列', arrBoom, (e) => e instanceof Error && e.message === 'boom'],
            ['取鍵拋錯之Proxy物件', objBoom, (e) => e instanceof Error && e.message === 'boom'],
            ['取值拋錯之存取器', getterBoom, (e) => e instanceof Error && e.message === 'boom'],
        ]
        for (let [name, arg, isExpected] of cases) {
            let pm = null
            try {
                pm = c.wpc.subscribe(arg, 1)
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
