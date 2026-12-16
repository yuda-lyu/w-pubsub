import assert from 'assert'
import {
    getTmpDir,
    cleanDir,
    injectPersistenceDelay,
    startServer,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): QoS1/2連續發布時, 持久化寫入較慢之較早訊息被超車, 仍須送達持久化訂閱者; 對應規則帳本R-BROKER-05
//
//背景(依賴aedes, 2.1.0仍同): broker對QoS1先回PUBACK再發布, 發布起點指派brokerCounter, 其後經持久化寫入(LevelDB)才派發; 派發時aedes以「已派發之最高計數」去重,
//前一則之寫入較慢而被後一則超車時, 前一則之計數較小而被視為重複並靜默丟棄(遺失). WPubsubServer改以「已派發之計數集合」精確去重(protectDedupe), 只丟棄真正重複者.
//送達之先後順序不保證(超車後較晚發布者先到), 故斷言以集合為準, 不斷言順序.
//
//以測試替身(injectPersistenceDelay)決定性地使前一則之持久化寫入變慢; 以「柵欄訊息」判定有無遺失(不以等待時間):
//server端對所有待測訊息之publish事件皆已發出後(派發嘗試先於該事件), 再發布柵欄訊息並等其送達; 同一連線依序, 先前已派發者必已先到
describe('api-broker-order', function() {

    this.timeout(60000)

    let port = 8771 //各測試檔須使用不同port
    let dir = getTmpDir('api-broker-order')
    let token = 'token-for-broker-order'

    let srv = null
    let clients = []
    let restore = null

    //newClient, 建立已連線之client並登記待清除
    let newClient = async(clientId) => {
        let c = await startClientConnected({ port, token, clientId, timeReconnect: 300 })
        clients.push(c)
        return c
    }

    //waitPublished, 等到server對topic上(排除柵欄)之發布事件累計達n則
    let waitPublished = (topic, n) => {
        let count = () => {
            return srv.events.filter((e) => e.type === 'publish' && e.topic === topic && e.payload !== 'fence').length
        }
        return new Promise((resolve, reject) => {
            if (count() >= n) {
                return resolve()
            }
            let timer = setTimeout(() => {
                srv.wps.off('publish', h)
                reject(new Error(`timeout waiting server publish events of ${n} messages on ${topic}, got ${count()}`))
            }, 30000)
            let h = () => {
                if (count() >= n) {
                    clearTimeout(timer)
                    srv.wps.off('publish', h)
                    resolve()
                }
            }
            srv.wps.on('publish', h)
        })
    }

    //fenceThenGot, 待server對n則訊息之發布皆完成後發布柵欄訊息, 等sub收到柵欄後回傳sub已收到之(非柵欄)訊息內容
    let fenceThenGot = async(pub, sub, topic, n) => {
        await waitPublished(topic, n)
        await pub.wpc.publish(topic, 'fence', 1)
        let msgs = await sub.inbox.waitMatch((m) => m.message === 'fence')
        return msgs.filter((m) => m.message !== 'fence').map((m) => m.message)
    }

    before(async function() {
        cleanDir(dir)
        srv = await startServer({ port, storage: `${dir}/db`, tokens: [token] })
    })

    afterEach(function() {
        if (restore) {
            restore()
            restore = null
        }
    })

    after(async function() {
        for (let c of clients) {
            await c.wpc.clear()
        }
        await srv.wps.clear()
        cleanDir(dir)
    })

    for (let qos of [1, 2]) {
        it(`R-BROKER-05a: QoS${qos}連續發布(前一則之持久化寫入較慢而被後一則超車)之訊息, 持久化訂閱者須全數收到`, async function() {
            restore = injectPersistenceDelay({ enqueueMs: 300, enqueueMatch: 'DELAY-' })

            let sub = await newClient(`bo-sub-a${qos}`)
            let pub = await newClient(`bo-pub-a${qos}`)
            let topic = `bo/a${qos}`
            await sub.wpc.subscribe(topic, qos)

            //連續發布: 第1則之PUBACK(QoS2為PUBCOMP)已回即發第2則
            await pub.wpc.publish(topic, 'DELAY-first', qos)
            await pub.wpc.publish(topic, 'second', qos)

            let got = await fenceThenGot(pub, sub, topic, 2)
            assert.strict.deepStrictEqual(got.slice().sort(), ['DELAY-first', 'second'])
        })
    }

    it('R-BROKER-05b: QoS1連續發布30則, 各則持久化寫入之延遲不一(使其相互超車), 持久化訂閱者須全數收到且各1次', async function() {
        //延遲為brokerCounter之函數(決定性): 0, 40, 80, 120, 160ms循環, 相鄰訊息常被超車
        restore = injectPersistenceDelay({ enqueueDelayFn: (packet) => ((packet.brokerCounter * 7) % 5) * 40 })

        let sub = await newClient('bo-sub-b')
        let pub = await newClient('bo-pub-b')
        let topic = 'bo/b'
        await sub.wpc.subscribe(topic, 1)

        let sent = []
        for (let i = 0; i < 30; i++) {
            let m = `m${String(i).padStart(2, '0')}`
            sent.push(m)
            await pub.wpc.publish(topic, m, 1)
        }

        let got = await fenceThenGot(pub, sub, topic, sent.length)
        assert.strict.deepStrictEqual(got.slice().sort(), sent)
    })

    it('R-BROKER-05c: 同一訊息經重疊訂閱(wildcard)多次派發給同一client時只送達1次(真正重複者仍被去重)', async function() {
        let sub = await newClient('bo-sub-c')
        let pub = await newClient('bo-pub-c')
        await sub.wpc.subscribe('bo/c/#', 1)
        await sub.wpc.subscribe('bo/c/+', 1)

        //送兩則, 各自應只送達1次(前提: 兩個訂閱皆匹配, 見下方之訂閱數斷言)
        await pub.wpc.publish('bo/c/x', 'once-1', 1)
        await pub.wpc.publish('bo/c/y', 'once-2', 1)

        //前提: 兩個重疊訂閱皆已被server確認
        let subs = srv.events.filter((e) => e.type === 'subscribe' && e.clientId === 'bo-sub-c').map((e) => e.subscriptions.map((s) => s.topic)).flat().sort()
        assert.strict.deepStrictEqual(subs, ['bo/c/#', 'bo/c/+'])

        //柵欄與待測訊息皆在不同topic, 以sub之第一個訂閱匹配; 待測訊息之計數由server之publish事件判定發布完成
        await waitPublished('bo/c/x', 1)
        await waitPublished('bo/c/y', 1)
        await pub.wpc.publish('bo/c/z', 'fence', 1)
        let msgs = await sub.inbox.waitMatch((m) => m.message === 'fence')
        let got = msgs.filter((m) => m.message !== 'fence').map((m) => m.message).sort()
        assert.strict.deepStrictEqual(got, ['once-1', 'once-2'])
    })

    it('R-BROKER-05e: 大量訊息(超過去重集合修剪門檻)經重疊訂閱仍各送達1次, 不遺失不重複', async function() {
        let sub = await newClient('bo-sub-e')
        let pub = await newClient('bo-pub-e')
        await sub.wpc.subscribe('bo/e/#', 0)
        await sub.wpc.subscribe('bo/e/+', 0)

        //訊息數須大於去重視窗(4096)之2倍(8192), 使集合之修剪路徑被觸發
        let n = 9000
        let sent = []
        for (let i = 0; i < n; i++) {
            let m = `e${String(i).padStart(4, '0')}`
            sent.push(m)
            await pub.wpc.publish('bo/e/x', m, 0)
        }

        await waitPublished('bo/e/x', n)
        await pub.wpc.publish('bo/e/z', 'fence', 1)
        let msgs = await sub.inbox.waitMatch((m) => m.message === 'fence')
        let got = msgs.filter((m) => m.message !== 'fence').map((m) => m.message).sort()
        assert.ok(got.length === sent.length, `應收到${sent.length}則(每則1次), 實收${got.length}則`)
        assert.strict.deepStrictEqual(got, sent)
    })

    it('R-BROKER-05d: QoS0發布(降級給QoS1訂閱者與QoS0訂閱者)各送達1次', async function() {
        let sub1 = await newClient('bo-sub-d1')
        let sub0 = await newClient('bo-sub-d0')
        let pub = await newClient('bo-pub-d')
        let topic = 'bo/d'
        await sub1.wpc.subscribe(topic, 1)
        await sub0.wpc.subscribe(topic, 0)

        await pub.wpc.publish(topic, 'q0-a', 0)
        await pub.wpc.publish(topic, 'q0-b', 0)

        let got1 = await fenceThenGot(pub, sub1, topic, 2)
        assert.strict.deepStrictEqual(got1.slice().sort(), ['q0-a', 'q0-b'])
        let msgs0 = await sub0.inbox.waitMatch((m) => m.message === 'fence')
        let got0 = msgs0.filter((m) => m.message !== 'fence').map((m) => m.message).sort()
        assert.strict.deepStrictEqual(got0, ['q0-a', 'q0-b'])
    })

})
