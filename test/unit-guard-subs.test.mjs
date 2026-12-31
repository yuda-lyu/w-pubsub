import assert from 'assert/strict'
import fs from 'fs'
import { Level } from 'level'
import aedesPersistenceLevel from 'aedes-persistence-level'
import guardSubs from '../src/guardSubs.mjs'
import { getTmpDir, cleanDir } from './tools/pubsubTestHelper.mjs'


//單元測試(不起broker, 資料庫於test/_tmp): 持久化訂閱之「依主題查訂閱者」, 對應規則帳本R-BROKER-14
//期望值由本檔之暴力比對(逐一過濾式以MQTT 3.1.1第4.7節之規則判定)算出, 不取自被測物
//重新開庫後凡新增訂閱者, 先呼叫subscriptionsByClient: aedes於持久session每次連線時必先如此(R-BROKER-14d以真broker釘住)
describe('unit-guard-subs', function() {

    this.timeout(60000)

    let dir = getTmpDir('unit-guard-subs')
    let n = 0
    let dbs = []

    //open, 開一個資料庫並包裝其持久化實例
    let open = async(fd = `${dir}/db${++n}`) => {
        let db = new Level(fd)
        dbs.push(db)
        let p = aedesPersistenceLevel(db)
        guardSubs(p)
        await p.setup({ id: 'broker' })
        return { p, db, fd }
    }

    let sub = (topic, qos) => ({ topic, qos })

    //ids, 查某主題所得之clientId(去重後排序)
    let ids = async(p, topic) => [...new Set((await p.subscriptionsByTopic(topic)).map((s) => s.clientId))].sort()

    //isMatch, 過濾式是否符合主題
    let isMatch = (filter, topic) => {
        let fs = filter.split('/')
        let ts = topic.split('/')
        for (let [i, f] of fs.entries()) {
            if (f === '#') {
                return true
            }
            if (i >= ts.length || (f !== '+' && f !== ts[i])) {
                return false
            }
        }
        return fs.length === ts.length
    }

    before(function() {
        cleanDir(dir)
        fs.mkdirSync(dir, { recursive: true })
    })

    afterEach(async function() {
        for (let db of dbs.splice(0)) {
            await db.close()
        }
    })

    after(function() {
        cleanDir(dir)
    })

    //newRand, 線性同餘, 固定種子
    let newRand = (seed) => (k) => {
        seed = (seed * 1103515245 + 12345) % 2147483648
        return Math.floor(seed / 65536) % k
    }

    //fake, 代資料庫之替身(只驗索引): 原方法皆不做事
    let fake = () => ({
        addSubscriptions: async() => {},
        removeSubscriptions: async() => {},
        cleanSubscriptions: async() => {},
        subscriptionsByClient: async() => [],
        subscriptionsByTopic: async() => [],
    })

    //fakeRec, 替身之資料庫與其索引(索引於寫完才更新), gate為寫入所等者, read為讀取所等者
    let fakeRec = (recs = []) => {
        let st = { rec: new Map(recs.map((s) => [s.topic, s])), gate: null, read: null, nRead: 0, log: [] }
        let p = {
            addSubscriptions: async(client, subs) => {
                st.log.push(`+${subs.map((s) => s.topic)}`)
                await st.gate
                subs.forEach((s) => st.rec.set(s.topic, { ...s, clientId: client.id }))
            },
            removeSubscriptions: async(client, ts) => {
                st.log.push(`-${ts}`)
                await st.gate
                ts.forEach((t) => st.rec.delete(t))
            },
            cleanSubscriptions: async() => {
                st.log.push('清空')
                await st.gate
                st.rec.clear()
            },
            subscriptionsByClient: async() => {
                st.nRead++
                let subs = [...st.rec.values()].map(({ topic, qos }) => ({ topic, qos }))
                await st.read
                return subs
            },
            subscriptionsByTopic: async(topic) => [...st.rec.values()].filter((s) => isMatch(s.topic, topic)),
        }
        guardSubs(p)
        return { p, st }
    }

    //newGate, 可由外部放行或使其失敗之promise
    let newGate = () => {
        let g = {}
        g.pm = new Promise((resolve, reject) => {
            Object.assign(g, { open: resolve, fail: reject })
        })
        g.pm.catch(() => {})
        return g
    }

    //turn, 其前之微任務皆執行完
    let turn = () => new Promise((resolve) => setImmediate(resolve))

    let topics = ['a', 'a/', 'a/x', 'a/y', 'a/x/1', 'b', 'b/x', '/', '/x', 'a//1']
    let filters = ['#', '+', '+/+', '+/x', 'a', 'a/#', 'a/+', 'a/x', 'a/x/#', 'a/+/1', 'b/#', 'b/x', '/#', '/+', '+/#', 'a/']

    it('T-GSUB-01: 500次隨機之新增、取消、清空(含重疊過濾式、QoS變更、重新開庫), 每次之後各主題所得之用戶端皆與逐一比對者相同', async function() {
        let rand = newRand(20270101)
        let { p, db, fd } = await open()
        let clients = ['c0', 'c1', 'c2', 'c3']
        let model = new Map(clients.map((id) => [id, new Map()])) //clientId -> Map(過濾式 -> qos)
        let nHit = 0
        let seen = new Set() //本次開庫後已讀過者
        for (let i = 0; i < 500; i++) {
            let id = clients[rand(clients.length)]
            let kp = model.get(id)
            let k = rand(20)
            let what = ''
            if (k === 0) {
                what = '重新開庫'
                await db.close()
                ;({ p, db } = await open(fd))
                seen.clear()
            }
            else if (k === 1) {
                what = `${id} 清空`
                await p.cleanSubscriptions({ id })
                kp.clear()
            }
            else if (k < 8) {
                let ts = [filters[rand(filters.length)], filters[rand(filters.length)]]
                what = `${id} 取消 ${ts}`
                await p.removeSubscriptions({ id }, ts)
                ts.forEach((t) => kp.delete(t))
            }
            else {
                let ss = Array.from({ length: 1 + rand(2) }, () => sub(filters[rand(filters.length)], rand(3)))
                what = `${id} 訂閱 ${JSON.stringify(ss)}`
                if (!seen.has(id)) {
                    let subs = await p.subscriptionsByClient({ id })
                    assert.deepEqual(subs.map((s) => [s.topic, s.qos]).sort(), [...kp].sort(), `第${i}步前讀得之訂閱`)
                    seen.add(id)
                }
                await p.addSubscriptions({ id }, ss)
                ss.forEach((s) => kp.set(s.topic, s.qos))
            }
            for (let topic of topics) {
                let want = clients.filter((c) => [...model.get(c)].some(([f, qos]) => qos > 0 && isMatch(f, topic)))
                nHit += want.length
                assert.deepEqual(await ids(p, topic), want, `第${i}步(${what})後, 主題${topic}`)
            }
        }
        assert.ok(nHit > 5000, `前提: 各步合計有足夠之符合者, 實得${nHit}`)
    })

    it('T-GSUB-02: 查得之每一筆帶clientId、過濾式與QoS; 同一用戶端有多個符合者各一筆; 資料庫內之訂閱紀錄不受影響', async function() {
        let { p } = await open()
        await p.addSubscriptions({ id: 'c' }, [sub('a/#', 1), sub('a/+', 2), sub('a/x', 0)])
        let r = await p.subscriptionsByTopic('a/x')
        assert.deepEqual(r.sort((a, b) => (a.topic < b.topic ? -1 : 1)), [
            { clientId: 'c', topic: 'a/#', qos: 1 },
            { clientId: 'c', topic: 'a/+', qos: 2 },
        ])
        let subs = await p.subscriptionsByClient({ id: 'c' })
        assert.deepEqual(subs.map((s) => [s.topic, s.qos]).sort(), [['a/#', 1], ['a/+', 2], ['a/x', 0]])
    })

    it('T-GSUB-03: 開庫前已有之訂閱, 於該用戶端讀取(連線)與首次變更訂閱之前、期間與之後皆查得到; 同時進行之數次變更皆計入', async function() {
        let { p, db, fd } = await open()
        await p.addSubscriptions({ id: 'old' }, [sub('a/#', 1)])
        await p.addSubscriptions({ id: 'zero' }, [sub('a/x', 0)])
        await db.close()

        let { p: p2 } = await open(fd)
        assert.deepEqual(await ids(p2, 'a/x'), ['old'], '只有QoS 0之訂閱者不列入')
        let pmRead = p2.subscriptionsByClient({ id: 'old' })
        for (let i = 0; i < 20; i++) { //讀取尚未完成之期間
            assert.deepEqual(await ids(p2, 'a/x'), ['old'], `讀取期間第${i}次`)
        }
        assert.deepEqual((await pmRead).map((s) => [s.topic, s.qos]), [['a/#', 1]])
        let pms = [
            p2.addSubscriptions({ id: 'old' }, [sub('a/x', 0)]),
            p2.addSubscriptions({ id: 'old' }, [sub('b/x', 2)]),
            p2.addSubscriptions({ id: 'old' }, [sub('a/+', 1)]),
        ]
        for (let i = 0; i < 20; i++) { //變更尚未寫完之期間
            assert.deepEqual(await ids(p2, 'a/x'), ['old'], `期間第${i}次`)
        }
        await Promise.all(pms)
        assert.deepEqual(await ids(p2, 'a/y'), ['old'])
        assert.deepEqual(await ids(p2, 'b/x'), ['old'])
        await p2.removeSubscriptions({ id: 'old' }, ['a/#'])
        assert.deepEqual(await ids(p2, 'a/x'), ['old'], '取消較寬者後, 較窄之a/+仍在')
        assert.deepEqual(await ids(p2, 'a/x/1'), [])
        await p2.removeSubscriptions({ id: 'old' }, ['a/+', 'b/x', 'a/x', 'none'])
        assert.deepEqual(await ids(p2, 'a/x'), [])
        await p2.addSubscriptions({ id: 'old' }, [sub('a/x', 1)])
        assert.deepEqual(await ids(p2, 'a/x'), ['old'], '全部取消後重新訂閱')
    })

    it('T-GSUB-04: 同一過濾式有20萬個用戶端時照常查得(不因引數展開而堆疊溢位)', async function() {
        let p = fake()
        guardSubs(p)
        for (let i = 0; i < 200000; i += 100) { //分批: 用戶端若混為一談, 其寫入互相排隊, 同時20萬筆會耗盡記憶體而非轉紅
            await Promise.all(Array.from({ length: 100 }, (_, k) => p.addSubscriptions({ id: `c${i + k}` }, [sub('a/#', 1)])))
        }
        assert.equal((await p.subscriptionsByTopic('a/x')).length, 200000)
        assert.equal((await p.subscriptionsByTopic('b')).length, 0)
    })

    it('T-GSUB-05: 原方法失敗者以原錯誤reject, 引數與this照原樣交給原方法', async function() {
        let calls = []
        let boom = new Error('boom')
        let p = { name: 'p' }
        for (let name of ['addSubscriptions', 'removeSubscriptions', 'cleanSubscriptions']) {
            p[name] = async function(...args) {
                calls.push([name, this === p, ...args])
                throw boom
            }
        }
        p.subscriptionsByClient = async() => []
        p.subscriptionsByTopic = async() => {
            throw boom
        }
        guardSubs(p)
        let client = { id: 'c', extra: 1 }
        let subs = [sub('a', 1)]
        await assert.rejects(p.addSubscriptions(client, subs), (err) => err === boom)
        await assert.rejects(p.removeSubscriptions(client, ['a']), (err) => err === boom)
        await assert.rejects(p.cleanSubscriptions(client), (err) => err === boom)
        await assert.rejects(p.subscriptionsByTopic('a'), (err) => err === boom)
        assert.deepEqual(calls, [
            ['addSubscriptions', true, client, subs],
            ['removeSubscriptions', true, client, ['a']],
            ['cleanSubscriptions', true, client],
        ])
        assert.ok(calls[0][2] === client && calls[0][3] === subs)
    })

    it('T-GSUB-06: 每次變更後索引只留下現有訂閱所需之層、訂閱與用戶端(記憶體不隨用過之主題與用戶端增加)', async function() {
        //索引不對外, 故記下其所用之各Map而計其內容
        let p = fake()
        let maps = { level: new Set(), sub: new Set(), client: new Set(), doing: new Set() }
        let kindOf = (v) => {
            if (v?.topics instanceof Set) {
                return 'client'
            }
            if (v instanceof Set) {
                return 'doing'
            }
            if (v?.next instanceof Map) {
                return 'level'
            }
            return v?.clientId ? 'sub' : ''
        }
        let setOrig = Map.prototype.set
        Map.prototype.set = function(k, v) { // eslint-disable-line no-extend-native
            maps[kindOf(v)]?.add(this)
            return setOrig.call(this, k, v)
        }
        let count = () => Object.fromEntries(Object.entries(maps).map(([kind, st]) => [kind, [...st].reduce((n, m) => n + m.size, 0)]))
        try {
            guardSubs(p)
            let rand = newRand(7)
            let clients = ['c0', 'c1', 'c2']
            let model = Object.fromEntries(clients.map((id) => [id, {}])) //clientId -> { 過濾式: qos }
            let most = 0
            let check = (what) => {
                let subs = clients.flatMap((id) => Object.entries(model[id])).filter(([, qos]) => qos > 0)
                let levels = new Set(subs.flatMap(([t]) => t.split('/').map((_, i, ls) => JSON.stringify(ls.slice(0, i + 1)))))
                let want = { level: levels.size, sub: subs.length, client: clients.filter((id) => Object.keys(model[id]).length > 0).length, doing: 0 }
                assert.deepEqual(count(), want, what)
                most = Math.max(most, want.level)
            }
            for (let i = 0; i < 400; i++) {
                let id = clients[rand(3)]
                let t = filters[rand(filters.length)]
                if (rand(2) === 0) {
                    let qos = rand(3)
                    await p.addSubscriptions({ id }, [sub(t, qos)])
                    model[id][t] = qos
                    check(`第${i}步 ${id} 訂閱 ${t} ${qos}`)
                }
                else {
                    await p.removeSubscriptions({ id }, [t])
                    delete model[id][t]
                    check(`第${i}步 ${id} 取消 ${t}`)
                }
            }
            assert.ok(most >= 10, `前提: 曾有足夠之層數, 實得${most}`)
            assert.ok(maps.doing.size > 0, '前提: 有記到寫入中之變更')
            for (let id of clients) {
                await p.cleanSubscriptions({ id })
                model[id] = {}
                check(`${id} 清空`)
            }
            assert.deepEqual(count(), { level: 0, sub: 0, client: 0, doing: 0 })
            await p.subscriptionsByClient({ id: 'none' })
            assert.deepEqual(count(), { level: 0, sub: 0, client: 0, doing: 0 }, '讀取而無訂閱者不留')
        }
        finally {
            Map.prototype.set = setOrig // eslint-disable-line no-extend-native
        }
    })

    it('T-GSUB-07: 同一用戶端之讀取與數次變更同時進行時, 結果與依呼叫次序逐一進行者相同(索引與資料庫; 含開庫前已有訂閱者; 前一次失敗不影響其後)', async function() {
        let c = { id: 'c' }
        let read = (p) => p.subscriptionsByClient(c)
        let clean = (p) => p.cleanSubscriptions(c)
        let add = (topic, qos = 1) => (p) => p.addSubscriptions(c, [sub(topic, qos)])
        let remove = (...ts) => (p) => p.removeSubscriptions(c, ts)
        let cases = [ //[先讀完者, 同時進行之各呼叫, 其後a/x、b/x兩主題各應查得者]; 起點為開庫前已有a/#
            ['取消、訂閱', true, [remove('a/#'), add('b/x')], [[], ['c']]],
            ['取消、訂閱同一者', true, [remove('a/#'), add('a/#', 2)], [['c'], []]],
            ['訂閱、取消同一者', true, [add('b/x'), remove('b/x', 'a/#')], [[], []]],
            ['清空、訂閱', true, [clean, add('b/x')], [[], ['c']]],
            ['清空、訂閱同一者', true, [clean, add('a/#')], [['c'], []]],
            ['訂閱、清空', true, [add('b/x'), clean], [[], []]],
            ['訂閱、取消、訂閱', true, [add('b/x'), remove('a/#', 'b/x'), add('a/+', 2)], [['c'], []]],
            ['讀取、取消', false, [read, remove('a/#')], [[], []]],
            ['讀取、清空', false, [read, clean], [[], []]],
            ['讀取、清空、訂閱', false, [read, clean, add('b/x')], [[], ['c']]],
            ['讀取、訂閱', false, [read, add('b/x')], [['c'], ['c']]],
            ['讀取、改為QoS 0', false, [read, add('a/#', 0)], [[], []]],
            ['取消、讀取、訂閱', false, [remove('a/#'), read, add('b/x')], [[], ['c']]],
            ['清空、讀取', false, [clean, read], [[], []]],
        ]
        for (let [name, isRead, calls, [wantA, wantB]] of cases) {
            let { p, db, fd } = await open()
            await p.addSubscriptions(c, [sub('a/#', 1)])
            await db.close()
            let { p: p2 } = await open(fd)
            if (isRead) {
                await read(p2)
            }
            await Promise.all(calls.map((f) => f(p2)))
            assert.deepEqual([await ids(p2, 'a/x'), await ids(p2, 'b/x')], [wantA, wantB], name)
            let topicsDb = (await p2.subscriptionsByClient(c)).filter((s) => s.qos > 0).map((s) => s.topic)
            assert.deepEqual([topicsDb.some((t) => isMatch(t, 'a/x')), topicsDb.some((t) => isMatch(t, 'b/x'))], [wantA.length > 0, wantB.length > 0], `${name}: 資料庫之紀錄`)
        }

        let p = fake()
        let boom = new Error('boom')
        p.removeSubscriptions = async() => {
            throw boom
        }
        guardSubs(p)
        let rs = await Promise.allSettled([p.addSubscriptions(c, [sub('a/x', 1)]), p.removeSubscriptions(c, ['a/x']), p.addSubscriptions(c, [sub('a/x', 2)])])
        assert.deepEqual(rs.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled'])
        assert.ok(rs[1].reason === boom)
        assert.deepEqual(await ids(p, 'a/x'), ['c'])
    })

    it('T-GSUB-08: 清空或取消進行中(資料庫尚未寫完, 原索引仍查得到)即不再查得已取消者; 變更訂閱不讀資料庫', async function() {
        let c = { id: 'c' }
        let old = [{ clientId: 'c', topic: 'a/#', qos: 1 }, { clientId: 'c', topic: 'a/+', qos: 1 }]
        for (let [name, isRead, change] of [
            ['取消', true, (p) => p.removeSubscriptions(c, ['a/#', 'a/+'])],
            ['清空', true, (p) => p.cleanSubscriptions(c)],
            ['未讀取即清空', false, (p) => p.cleanSubscriptions(c)],
        ]) {
            let { p, st } = fakeRec(old)
            if (isRead) {
                await p.subscriptionsByClient(c)
            }
            assert.deepEqual(await ids(p, 'a/x'), ['c'])
            let g = newGate()
            st.gate = g.pm
            let pm = change(p)
            await turn()
            assert.equal(st.rec.size, 2, '前提: 尚未寫入')
            assert.deepEqual(await ids(p, 'a/x'), [], `${name}: 進行中`)
            let pmAdd = p.addSubscriptions(c, [sub('b', 1)])
            assert.deepEqual([await ids(p, 'a/x'), await ids(p, 'b')], [[], ['c']], `${name}: 其間新增`)
            assert.equal(st.nRead, isRead ? 1 : 0, `${name}: 讀資料庫之次數`)
            let pmRead = p.subscriptionsByClient(c) //其間同clientId之另一連線讀取
            assert.deepEqual([await ids(p, 'a/x'), await ids(p, 'b')], [[], ['c']], `${name}: 其間讀取`)
            await pmRead
            assert.deepEqual([await ids(p, 'a/x'), await ids(p, 'b')], [[], ['c']], `${name}: 其間讀畢`)
            g.open()
            await Promise.all([pm, pmAdd])
            assert.deepEqual([await ids(p, 'a/x'), await ids(p, 'b')], [[], ['c']], `${name}: 完成後`)
            assert.deepEqual([...st.rec.keys()], ['b'])
        }
    })

    it('T-GSUB-09: 新增、取消、清空皆於呼叫當下即送出寫入且查得到結果(不待任何事); 只有涉及同一過濾式之前次寫入未完成者排於其後', async function() {
        let c = { id: 'c' }
        let { p, st } = fakeRec()
        let g1 = newGate()
        st.gate = g1.pm
        let pms = [p.addSubscriptions(c, [sub('t1', 1), sub('t2', 1)]), p.addSubscriptions(c, [sub('t3', 1)]), p.removeSubscriptions(c, ['t4']), p.addSubscriptions({ id: 'd' }, [sub('t1', 1)])]
        assert.deepEqual(st.log, ['+t1,t2', '+t3', '-t4', '+t1'], '當下皆已送出')
        assert.deepEqual([await ids(p, 't1'), await ids(p, 't2'), await ids(p, 't3')], [['c', 'd'], ['c'], ['c']])

        let g2 = newGate()
        st.log = []
        st.gate = g2.pm
        let pm2 = p.removeSubscriptions(c, ['t5', 't2'])
        let pm3 = p.addSubscriptions(c, [sub('t2', 2)])
        let pm4 = p.addSubscriptions(c, [sub('t6', 1)])
        await turn()
        assert.deepEqual(st.log, ['+t6'], '涉及t2者未開始')
        assert.deepEqual((await p.subscriptionsByTopic('t2')).map((s) => s.qos), [2], '索引已為最後之結果')
        g1.open()
        await Promise.all(pms)
        await turn()
        assert.deepEqual(st.log, ['+t6', '-t5,t2'], '前者完成後, 其次者開始而再次者未開始')
        let pmClean = p.cleanSubscriptions(c)
        let pmAfter = p.addSubscriptions(c, [sub('t7', 1)])
        await turn()
        assert.deepEqual(st.log, ['+t6', '-t5,t2'], '清空待全部寫入結束, 其後者待清空')
        g2.open()
        await Promise.all([pm2, pm3, pm4, pmClean, pmAfter])
        assert.deepEqual(st.log, ['+t6', '-t5,t2', '+t2', '清空', '+t7'])
        assert.deepEqual([...st.rec.keys()], ['t7'])
        assert.deepEqual([await ids(p, 't2'), await ids(p, 't7')], [[], ['c']])
    })

    it('T-GSUB-10: 讀取既有訂閱之期間, 未變更過之過濾式照常查得, 變更過者以變更後為準; 讀取失敗者以原錯誤reject, 既有訂閱照常查得且下次重新讀取', async function() {
        let c = { id: 'c' }
        let old = ['k', 'r', 'z'].map((topic) => ({ clientId: 'c', topic, qos: 1 }))
        let look = async(p) => (await Promise.all(['k', 'r', 'z', 'n'].map((t) => p.subscriptionsByTopic(t)))).map((ss) => ss.map((s) => s.qos).join())

        let { p, st } = fakeRec(old)
        let g = newGate()
        st.read = g.pm
        let pmRead = p.subscriptionsByClient(c)
        let w = newGate()
        st.gate = w.pm
        let pms = [p.removeSubscriptions(c, ['r']), p.addSubscriptions(c, [sub('z', 0)]), p.addSubscriptions(c, [sub('n', 2)])]
        assert.deepEqual(await look(p), ['1', '', '', '2'], '讀取中, 尚未寫入')
        g.open()
        assert.deepEqual((await pmRead).map((s) => s.topic), ['k', 'r', 'z'], '回傳讀得者')
        assert.deepEqual(await look(p), ['1', '', '', '2'], '讀畢, 尚未寫入')
        w.open()
        await Promise.all(pms)
        assert.deepEqual(await look(p), ['1', '', '', '2'], '寫入後')
        st.rec.clear() //原索引不再有, 仍查得者即出自本索引
        assert.deepEqual(await look(p), ['1', '', '', '2'])

        let { p: p2, st: st2 } = fakeRec(old)
        let boom = new Error('boom')
        let g2 = newGate()
        st2.read = g2.pm
        let pm2 = p2.subscriptionsByClient(c)
        await p2.addSubscriptions(c, [sub('n', 2)])
        g2.fail(boom)
        await assert.rejects(pm2, (err) => err === boom)
        assert.deepEqual(await look(p2), ['1', '1', '1', '2'], '讀取失敗')
        st2.read = null
        await p2.subscriptionsByClient(c)
        st2.rec.clear()
        assert.deepEqual(await look(p2), ['1', '1', '1', '2'], '下次讀取時載入')
        assert.equal(st2.nRead, 2)

        let { p: p3, st: st3 } = fakeRec(old)
        let g3 = newGate()
        st3.read = g3.pm
        let pm3 = p3.subscriptionsByClient(c)
        let w3 = newGate()
        st3.gate = w3.pm
        let pmClean = p3.cleanSubscriptions(c)
        g3.fail(boom)
        await assert.rejects(pm3, (err) => err === boom)
        assert.deepEqual(await look(p3), ['', '', '', ''], '讀取失敗而其間已清空者, 不再查得')
        w3.open()
        await pmClean

        let { p: p4, st: st4 } = fakeRec(old.slice(1, 2))
        let g4 = newGate()
        st4.read = g4.pm
        let pm4 = p4.subscriptionsByClient(c)
        let w4 = newGate()
        st4.gate = w4.pm
        let pmRemove = p4.removeSubscriptions(c, ['r'])
        g4.open()
        await pm4
        assert.equal(st4.rec.size, 1, '前提: 尚未寫入')
        assert.deepEqual(await look(p4), ['', '', '', ''], '讀畢而全部已取消者, 於寫入結束前不交還原索引')
        w4.open()
        await pmRemove
    })

    it('T-GSUB-11: 讀取既有訂閱時有寫入未完成者, 待其結束(不論成敗)後才讀', async function() {
        let c = { id: 'c' }
        for (let isOk of [true, false]) {
            let { p, st } = fakeRec([{ clientId: 'c', topic: 'a', qos: 1 }, { clientId: 'c', topic: 'b', qos: 1 }])
            let g = newGate()
            st.gate = g.pm
            let pm = p.removeSubscriptions(c, ['a']) //未讀取過者, 由原索引回答
            let pmRead = p.subscriptionsByClient(c)
            await turn()
            assert.equal(st.nRead, 0, '尚未讀')
            isOk ? g.open() : g.fail(new Error('boom'))
            await Promise.allSettled([pm])
            assert.deepEqual((await pmRead).map((s) => s.topic), isOk ? ['b'] : ['a', 'b'])
            assert.deepEqual([await ids(p, 'a'), await ids(p, 'b')], [isOk ? [] : ['c'], ['c']])
        }
    })

})
