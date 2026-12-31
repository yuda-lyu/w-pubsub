import assert from 'assert'
import {
    getTmpDir,
    cleanDir,
    injectPersistenceDelay,
    capturePersistence,
    waitEvent,
    startServer,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'
import { getFreePort } from './tools/childCommon.mjs'
import { encPacket, encField, splitPackets, openRaw } from './tools/mqttRaw.mjs'


//整合測試(本機起broker與client, 不連外): QoS1/2連續發布時, 持久化寫入較慢之較早訊息被超車, 仍須送達持久化訂閱者, 對應規則帳本R-BROKER-05;
//多個重疊過濾式之訂閱者每則各送達1次, 對應規則帳本R-BROKER-05、R-BROKER-14
//
//背景(依賴aedes, 2.2.1仍同):broker對QoS1先回PUBACK再發布, 發布起點指派brokerCounter, 其後經持久化寫入(LevelDB)才派發; 派發時aedes以「已派發之最高計數」去重,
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
    let capP = null

    //newClient, 建立已連線之client並登記待清除
    let newClient = async(clientId) => {
        let c = await startClientConnected({ url: 'mqtt://127.0.0.1', port, token, clientId, timeReconnect: 300 })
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
        capP = capturePersistence()
        srv = await startServer({ port, host: '127.0.0.1', storage: `${dir}/db`, tokens: [token] })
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
        capP.restore()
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

    it('R-BROKER-05e: 大量訊息(超過去重集合修剪門檻)經重疊訂閱仍各送達1次, 不遺失不重複; 去重集合只留視窗內之計數, 不隨訊息數增加', async function() {

        //去重集合不對外: 記下曾放入數字之Set與其放入之次序(broker與本測試於同一行程)
        let adds = new Map()
        let addOrig = Set.prototype.add
        Set.prototype.add = function(v) { // eslint-disable-line no-extend-native
            if (typeof v === 'number') {
                if (!adds.has(this)) {
                    adds.set(this, [])
                }
                adds.get(this).push(v)
            }
            return addOrig.call(this, v)
        }
        restore = () => {
            Set.prototype.add = addOrig // eslint-disable-line no-extend-native
        }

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

        //依規格自放入之次序算出應留者: 超過8192筆時, 移除不大於(最高計數-4096)者
        restore()
        let big = [...adds].filter(([, vs]) => vs.length > 8192)
        assert.strict.equal(big.length, 1, '前提: 只有該訂閱者之集合放入超過8192筆')
        let [st, vs] = big[0]
        let want = []
        for (let v of vs) {
            want.push(v)
            if (want.length > 8192) {
                let max = Math.max(...want)
                want = want.filter((c) => c > max - 4096)
            }
        }
        let text = (cs) => cs.sort((a, b) => a - b).join()
        assert.ok(want.length < 8192, '前提: 已修剪過')
        assert.ok(text([...st]) === text(want), `集合應留${want.length}筆, 實得${st.size}筆`)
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

    //重疊訂閱之全部組合: 三個皆匹配同一主題之過濾式, 各取QoS 0、1、2, 共27種
    let levels = [0, 1, 2]
    let combos = levels.flatMap((a) => levels.flatMap((b) => levels.map((c) => [a, b, c])))

    //newOverlaps, 建27個各訂閱三個重疊過濾式之client; bPersist為true者給clientId(持久session), 否則不給(clean session)
    let newOverlaps = async (name, bPersist) => {
        return await Promise.all(combos.map(async (qs) => {
            let clientId = bPersist ? `${name}-${qs.join('')}` : undefined
            let c = await newClient(clientId)
            let topics = { [`${name}/#`]: { qos: qs[0] }, [`${name}/+`]: { qos: qs[1] }, [`${name}/x`]: { qos: qs[2] } }
            await c.wpc.subscribe(topics)
            return { ...c, qs, clientId, topics }
        }))
    }

    //fenceTwice, 依序發兩則柵欄並等全部client收到第一則後才發第二則: 與第一則同時派發中之重複者, 於第二則之往返內送達
    let fenceTwice = async (pub, subs, topic) => {
        for (let f of ['fence-1', 'fence-2']) {
            await pub.wpc.publish(topic, f, 2)
            await Promise.all(subs.map((s) => s.inbox.waitMatch((m) => m.message === f)))
        }
    }

    //assertOnce, 各client收到之待測訊息(不含柵欄)須恰為wants(qs), 每則1次
    let assertOnce = (subs, wants) => {
        for (let s of subs) {
            let got = s.inbox.msgs.map((m) => m.message).filter((m) => !m.startsWith('fence-')).sort()
            assert.strict.deepStrictEqual(got, wants(s.qs).slice().sort(), `過濾式之QoS為${s.qs.join('、')}(clientId: ${s.clientId ?? '未給'})`)
        }
    }

    for (let bPersist of [true, false]) {
        it(`R-BROKER-05f: 在線之訂閱者(${bPersist ? '有' : '未'}給clientId)以三個重疊過濾式(QoS 0、1、2之27種組合)訂閱, 發布QoS 0、1、2各3則且相互超車, 每則各送達恰1次`, async function() {
            let name = `bo-f${bPersist ? 1 : 0}`
            let pub = await newClient(`${name}-pub`)
            let subs = await newOverlaps(name, bPersist)

            //前一則之持久化寫入較慢而被後一則超車
            restore = injectPersistenceDelay({ enqueueDelayFn: (packet) => (String(packet.payload).includes('slow') ? 120 : 0) })
            let sent = []
            for (let qos of levels) {
                for (let m of [`q${qos}-slow`, `q${qos}-b`, `q${qos}-c`]) {
                    sent.push(m)
                    await pub.wpc.publish(`${name}/x`, m, qos)
                }
            }
            await Promise.all(subs.map((s) => s.inbox.waitCount(sent.length)))
            await fenceTwice(pub, subs, `${name}/x`)
            assertOnce(subs, () => sent)
        })
    }

    it('R-BROKER-05g: 離線期間發布者, 重連後同一組重疊過濾式每則各補收恰1次(QoS 1、2; 三個過濾式皆QoS 0者不補收), 排隊之紀錄全部清空', async function() {
        let name = 'bo-g'
        let pub = await newClient(`${name}-pub`)
        let subs = await newOverlaps(name, true)

        //離線, 待server端確認後才發布
        for (let s of subs) {
            let pmOut = waitEvent(srv.wps, 'client-out', { pred: (id) => id === s.clientId })
            await s.wpc.clear()
            await pmOut
        }
        let sent = []
        for (let qos of levels) {
            for (let m of [`q${qos}-a`, `q${qos}-b`, `q${qos}-c`]) {
                sent.push(m)
                await pub.wpc.publish(`${name}/x`, m, qos)
            }
        }
        let wants = (qs) => sent.filter((m) => !m.startsWith('q0') && Math.max(...qs) > 0)

        //以相同clientId重連
        let backs = await Promise.all(subs.map(async (s) => ({ ...await newClient(s.clientId), qs: s.qs, clientId: s.clientId })))
        await Promise.all(backs.map((s) => s.inbox.waitCount(wants(s.qs).length)))
        await fenceTwice(pub, backs, `${name}/x`)
        assertOnce(backs, wants)

        //每則只存一份, 確認後即移除: 殘留者會於下次重連再送一次
        for (let s of backs) {
            let left = null
            for (let i = 0; i < 500 && left !== 0; i++) {
                left = 0
                for await (let p of capP.get().outgoingStream({ id: s.clientId })) { // eslint-disable-line no-unused-vars
                    left++
                }
                if (left > 0) {
                    await new Promise((resolve) => setTimeout(resolve, 10)) //確認為非同步處理, 逾時即判殘留
                }
            }
            assert.strict.strictEqual(left, 0, `過濾式之QoS為${s.qs.join('、')}者殘留${left}筆`)
        }
    })

    it('R-BROKER-14a: 有給clientId者取消較寬之過濾式後, 重疊而較窄者照常送達且連線不中斷, 離線期間者重連後補收', async function() {
        let pub = await newClient('bo-h-pub')
        let sub = await newClient('bo-h-sub')
        await sub.wpc.subscribe('bo-h/#', 1)
        await sub.wpc.subscribe('bo-h/x', 1)
        await sub.wpc.unsubscribe('bo-h/#')
        await pub.wpc.publish('bo-h/y', 'cancelled', 2)
        await pub.wpc.publish('bo-h/x', 'online', 2)
        await sub.inbox.waitCount(1)
        let pmOut = waitEvent(srv.wps, 'client-out', { pred: (id) => id === 'bo-h-sub' })
        await sub.wpc.clear()
        await pmOut
        await pub.wpc.publish('bo-h/y', 'cancelled', 2)
        await pub.wpc.publish('bo-h/x', 'offline', 2)
        let back = await newClient('bo-h-sub')
        await back.inbox.waitCount(1)
        await fenceTwice(pub, [back], 'bo-h/x')
        assert.strict.deepStrictEqual(sub.inbox.msgs.map((m) => m.message), ['online'])
        assert.strict.deepStrictEqual(back.inbox.msgs.map((m) => m.message), ['offline', 'fence-1', 'fence-2'])
        assert.strict.deepStrictEqual(srv.errors, [], '全檔各案皆不得有伺服端錯誤事件(如no such packet)')
    })

    it('R-BROKER-14b: 伺服端重新啟動後, 只以QoS 0訂閱之持久session於線上收到之QoS 1、2訊息, 重連後不再送一次', async function() {
        let port2 = await getFreePort()
        let opt2 = { port: port2, host: '127.0.0.1', storage: `${dir}/db2`, tokens: [token] }
        let srv2 = await startServer(opt2)
        let opened = [] //斷言失敗時亦須關閉, 否則其重連使行程不結束
        let start = async(clientId) => {
            let c = await startClientConnected({ url: 'mqtt://127.0.0.1', port: port2, token, clientId, timeReconnect: 300 })
            opened.push(c)
            return c
        }
        try {
            let sub = await start('bo-i-sub')
            await sub.wpc.subscribe('bo-i/x', 0)
            await sub.wpc.clear()
            await srv2.wps.clear()
            srv2 = await startServer(opt2)

            let pub = await start('bo-i-pub')
            sub = await start('bo-i-sub')
            await pub.wpc.publish('bo-i/x', 'live-1', 1)
            await pub.wpc.publish('bo-i/x', 'live-2', 2)
            await sub.inbox.waitCount(2)
            await sub.wpc.clear()

            let back = await start('bo-i-sub')
            await fenceTwice(pub, [back], 'bo-i/x')
            assert.strict.deepStrictEqual(sub.inbox.msgs.map((m) => m.message).sort(), ['live-1', 'live-2'])
            assert.strict.deepStrictEqual(back.inbox.msgs.map((m) => m.message), ['fence-1', 'fence-2'])
        }
        finally {
            await Promise.all(opened.map((c) => c.wpc.clear()))
            await srv2.wps.clear()
        }
    })

    for (let qos of [1, 2]) {
        it(`R-BROKER-14c: 持久session於同一次送出CONNECT、一次訂閱3個過濾式、對各主題各發布1則QoS ${qos}(不等任何回覆), 各則皆送達自己恰1次`, async function() {
            for (let i = 0; i < 20; i++) { //前後兩者之先後取決於伺服端內部之時序, 故多次
                let ts = [0, 1, 2].map((k) => `bo-j${qos}/${i}/${k}`)
                let encPub = (topic, id, payload) => encPacket(0x30 | qos << 1, Buffer.concat([encField(topic), Buffer.from([0, id]), Buffer.from(payload)]))
                let c = await openRaw(port)
                try {
                    c.write(Buffer.concat([
                        encPacket(0x10, Buffer.concat([encField('MQTT'), Buffer.from([4, 128, 0, 0]), encField(`bo-j${qos}-${i}`), encField(token)])), //CONNECT, clean session為0, 權杖於username
                        encPacket(0x82, Buffer.concat([Buffer.from([0, 1]), ...ts.map((t) => Buffer.concat([encField(t), Buffer.from([1])]))])), //SUBSCRIBE, 皆QoS 1
                        ...ts.map((t, k) => encPub(t, 10 + k, `m${k}`)),
                    ]))
                    for (let t of ts) {
                        await waitPublished(t, 1)
                    }
                    c.write(encPub(ts[0], 20, 'fence'))
                    let got = []
                    for (let n = 1; !got.includes('fence'); n++) {
                        n = (await c.waitBytes(n)).length
                        got = splitPackets(c.bytes()).packets.filter((b) => b[0] >> 4 === 3).map((b) => /(m\d|fence)$/.exec(b.toString('latin1'))?.[0])
                    }
                    assert.strict.deepStrictEqual(got.sort(), ['fence', 'm0', 'm1', 'm2'], `第${i}輪`)
                }
                finally {
                    c.sock.destroy()
                }
            }
        })
    }

    it('R-BROKER-14d: 伺服端重新啟動後, 持久session重連並新增與既有者重疊之過濾式, 其後離線期間符合任一者之訊息皆補收恰1次', async function() {
        let port2 = await getFreePort()
        let opt2 = { port: port2, host: '127.0.0.1', storage: `${dir}/db3`, tokens: [token] }
        let srv2 = await startServer(opt2)
        let opened = [] //斷言失敗時亦須關閉, 否則其重連使行程不結束
        let start = async(clientId) => {
            let c = await startClientConnected({ url: 'mqtt://127.0.0.1', port: port2, token, clientId, timeReconnect: 300 })
            opened.push(c)
            return c
        }
        try {
            let sub = await start('bo-k-sub')
            await sub.wpc.subscribe('bo-k/#', 1)
            await sub.wpc.clear()
            await srv2.wps.clear()
            srv2 = await startServer(opt2)

            let pub = await start('bo-k-pub')
            sub = await start('bo-k-sub')
            await sub.wpc.subscribe('bo-k/x', 1) //重新啟動後第一次變更訂閱
            await sub.wpc.clear()
            await pub.wpc.publish('bo-k/x', 'both', 1)
            await pub.wpc.publish('bo-k/y', 'wide', 1)

            let back = await start('bo-k-sub')
            await back.inbox.waitCount(2)
            await fenceTwice(pub, [back], 'bo-k/y')
            assert.strict.deepStrictEqual(back.inbox.msgs.map((m) => m.message).sort(), ['both', 'fence-1', 'fence-2', 'wide'])
        }
        finally {
            await Promise.all(opened.map((c) => c.wpc.clear()))
            await srv2.wps.clear()
        }
    })

})
