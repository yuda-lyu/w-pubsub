import assert from 'assert'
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
    startServer,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): WPubsubClientComu之呼叫端隔離與回覆路由, 對應規則帳本R-COMU-08
//規格(主控裁示R1a、R2): 提供者只訂閱請求topic(<serviceName>:<func>); 呼叫端不訂閱請求topic, 只訂閱自己之收件topic wpubsub/res/<clientId>;
//請求帶replyTo(呼叫端之收件topic), 提供者驗replyTo(須為收件命名空間、id非空且不含+、#、/, 可發布)後才執行並回覆至該處, 無效者不執行、不發布, 記錄固定詞彙(不含值);
//serviceName不得以wpubsub/開頭(保留給收件topic)
//信任邊界(R2、R6a): 收件topic不以$開頭, 持token者仍可明確訂閱(含#)讀取任何主題, 故T-COMU-ISO-03記錄「一般用戶端以#仍收得到」, 規格只保證呼叫端彼此收不到
//
//以事件同步(server之subscribe/publish事件、回應之收件、console輸出之則數); 否定斷言以自身後續往返為閘門後再加短觀察窗
describe('api-comu-iso', function() {

    this.timeout(120000)

    let port = 8776 //各測試檔須使用不同port
    let host = '127.0.0.1'
    let dir = getTmpDir('api-comu-iso')
    let token = 'token-for-comu-iso'
    let url = 'mqtt://127.0.0.1'

    let srv = null
    let clients = []

    //inboxOf, 收件topic(規格: wpubsub/res/<clientId>)
    let inboxOf = (id) => `wpubsub/res/${id}`

    //track, 記錄本案建立之client, 於afterEach清除
    let track = (c) => {
        clients.push(c)
        return c
    }

    //newComu, 建立WPubsubClientComu並等connect與各func之server訂閱確認
    let newComu = async(serviceName, funcs, clientId, onProc) => {
        let c = track(new WPubsubClientComu(serviceName, funcs, { url, port, token, clientId, timeReconnect: 300 }))
        if (onProc) {
            c.on('procFun', onProc)
        }
        await waitEvent(c, 'connect')
        for (let f of funcs) {
            await waitServerSubscribed(srv, clientId, `${serviceName}:${f}`)
        }
        return c
    }

    //echoProc, 提供者原樣回傳輸入
    let echoProc = ({ input, pm }) => {
        pm.resolve({ echo: input })
    }

    //hasText, 訊息(含topic)之JSON是否含特徵字串
    let hasText = (m, s) => JSON.stringify(m).includes(s)

    //settleWindow, 否定斷言之短觀察窗(只用於事件閘門之後, 不作為同步點)
    let settleWindow = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms))

    //subTopicsOf, server端subscribe事件中某clientId訂閱過之topic(去重排序)
    let subTopicsOf = (id) => {
        let ts = srv.events
            .filter((e) => e.type === 'subscribe' && e.clientId === id)
            .flatMap((e) => e.subscriptions.map((s) => s.topic))
        return [...new Set(ts)].sort()
    }

    before(async function() {
        cleanDir(dir)
        srv = await startServer({ port, host, storage: `${dir}/db`, tokens: [token] })
    })

    afterEach(async function() {
        for (let c of clients.splice(0)) {
            try {
                await guardPm(c.clear(), 8000, 'clear')
            }
            catch (err) {
                //修前部分案之clear可能不返回; 交由--exit結束
            }
        }
    })

    after(async function() {
        if (srv) {
            await srv.wps.clear()
        }
        cleanDir(dir)
    })

    it('T-COMU-ISO-01: 呼叫端收不到他人之請求與回應(對稱: A亦收不到B)', async function() {
        await newComu('svc-iso1', ['f'], 'iso1-S', echoProc)
        let B = await newComu('iso1-B-svc', [], 'iso1-B')
        let inB = makeInbox(B)
        let A = await newComu('iso1-A-svc', [], 'iso1-A')
        let inA = makeInbox(A)

        //B先調用一次(修前: 調用時B即訂閱請求topic, 其後收到他人之請求與回應)
        let rB0 = await guardPm(B.reqServiceFunc('svc-iso1', 'f', { who: 'B', k: 0 }), 15000, 'B之第1次調用')
        assert.strict.deepStrictEqual(rB0, { echo: { who: 'B', k: 0 } })

        //A以含特徵字串之輸入調用; 正向對照: A收得到自己之回應
        let rA = await guardPm(A.reqServiceFunc('svc-iso1', 'f', { who: 'A', secret: 'ISO1-A-SECRET' }), 15000, 'A之調用')
        assert.strict.deepStrictEqual(rA, { echo: { who: 'A', secret: 'ISO1-A-SECRET' } })

        //閘門: B之後續往返完成(A之請求與回應已先於此由broker派發), 再加短觀察窗
        let rB1 = await guardPm(B.reqServiceFunc('svc-iso1', 'f', { who: 'B', k: 1, mark: 'ISO1-B-MARK' }), 15000, 'B之第2次調用')
        assert.strict.deepStrictEqual(rB1, { echo: { who: 'B', k: 1, mark: 'ISO1-B-MARK' } })
        await settleWindow()

        //對照: B之message事件確有收到自己之回應(紀錄有效)
        assert.ok(inB.msgs.some((m) => hasText(m, 'ISO1-B-MARK') && m.message.mode === 'output'), '對照: B須收到自己之回應')

        //規格: B收不到A之請求與回應
        let leakB = inB.msgs.filter((m) => hasText(m, 'ISO1-A-SECRET'))
        assert.ok(leakB.length === 0, `B不得收到A之訊息, 實收${leakB.length}則(topic: ${leakB.map((m) => m.topic).join(', ')})`)

        //規格(對稱): A收不到B之請求與回應
        let leakA = inA.msgs.filter((m) => hasText(m, 'ISO1-B-MARK'))
        assert.ok(leakA.length === 0, `A不得收到B之訊息, 實收${leakA.length}則(topic: ${leakA.map((m) => m.topic).join(', ')})`)
    })

    it('T-COMU-ISO-02: 呼叫端只訂閱自己之收件topic(不訂閱請求topic); 提供者只訂閱請求topic', async function() {
        await newComu('svc-iso2', ['f'], 'iso2-S', echoProc)
        let A = await newComu('iso2-A-svc', [], 'iso2-A')
        let B = await newComu('iso2-B-svc', [], 'iso2-B')
        await guardPm(A.reqServiceFunc('svc-iso2', 'f', { k: 1 }), 15000, 'A之第1次調用')
        await guardPm(B.reqServiceFunc('svc-iso2', 'f', { k: 2 }), 15000, 'B之調用')
        await guardPm(A.reqServiceFunc('svc-iso2', 'f', { k: 3 }), 15000, 'A之第2次調用')

        //server之subscribe事件於寫出SUBACK之同一輪發出, 調用返回時已記錄
        assert.strict.deepStrictEqual(subTopicsOf('iso2-A'), [inboxOf('iso2-A')], '呼叫端A只訂閱自己之收件topic')
        assert.strict.deepStrictEqual(subTopicsOf('iso2-B'), [inboxOf('iso2-B')], '呼叫端B只訂閱自己之收件topic')
        assert.strict.deepStrictEqual(subTopicsOf('iso2-S'), ['svc-iso2:f'], '提供者只訂閱請求topic')
    })

    it('T-COMU-ISO-03: 信任邊界之記錄: 呼叫端B收不到A之回應; 持token之一般用戶端以#仍收得到A之請求(帶replyTo)與回應(A之收件topic)', async function() {
        await newComu('svc-iso3', ['f'], 'iso3-S', echoProc)

        //一般用戶端C訂閱#
        let C = await startClientConnected({ url, port, token, clientId: 'iso3-C', timeReconnect: 300 })
        track(C.wpc)
        await C.wpc.subscribe('#', 2)
        await waitServerSubscribed(srv, 'iso3-C', '#')

        let B = await newComu('iso3-B-svc', [], 'iso3-B')
        let inB = makeInbox(B)
        await guardPm(B.reqServiceFunc('svc-iso3', 'f', { who: 'B', k: 0 }), 15000, 'B之第1次調用')

        let A = await newComu('iso3-A-svc', [], 'iso3-A')
        let rA = await guardPm(A.reqServiceFunc('svc-iso3', 'f', { who: 'A', secret: 'ISO3-A-SECRET' }), 15000, 'A之調用')
        assert.strict.deepStrictEqual(rA, { echo: { who: 'A', secret: 'ISO3-A-SECRET' } })

        //記錄(第二期授權前之現況): C以#收到A之回應, 其topic為A之收件topic
        let msgsC = await C.inbox.waitMatch((m) => hasText(m, 'ISO3-A-SECRET') && m.topic === inboxOf('iso3-A'), 8000)
        let resC = msgsC.filter((m) => hasText(m, 'ISO3-A-SECRET') && m.topic === inboxOf('iso3-A'))
        assert.ok(resC.length === 1 && resC[0].message.mode === 'output', 'C以#收到A之回應1則(mode為output)')

        //記錄: C以#收到A之請求, 其topic為請求topic且帶replyTo(A之收件topic)
        let reqC = msgsC.filter((m) => hasText(m, 'ISO3-A-SECRET') && m.topic === 'svc-iso3:f')
        assert.ok(reqC.length === 1, `C以#收到A之請求1則, 實收${reqC.length}則`)
        assert.ok(reqC[0].message.mode === 'input' && reqC[0].message.replyTo === inboxOf('iso3-A'), '請求帶replyTo為A之收件topic')

        //規格: 呼叫端B收不到A之請求與回應(閘門: B之後續往返, 再加短觀察窗)
        await guardPm(B.reqServiceFunc('svc-iso3', 'f', { who: 'B', k: 1 }), 15000, 'B之第2次調用')
        await settleWindow()
        let leakB = inB.msgs.filter((m) => hasText(m, 'ISO3-A-SECRET'))
        assert.ok(leakB.length === 0, `B不得收到A之訊息, 實收${leakB.length}則(topic: ${leakB.map((m) => m.topic).join(', ')})`)
    })

    it('T-COMU-REPLY-01: replyTo無效之請求, 提供者不執行、不發布任何回覆, 每則記錄固定詞彙invalid replyTo(不含值); 有效者照常回覆至replyTo', async function() {
        let calls = []
        await newComu('svc-rep', ['f'], 'rep-S', ({ input, pm }) => {
            calls.push(input.k)
            pm.resolve({ echo: input })
        })

        //raw用戶端R扮演呼叫端: 自行組請求並訂閱自己之收件topic
        let R = await startClientConnected({ url, port, token, clientId: 'rep-R', timeReconnect: 300 })
        track(R.wpc)
        await R.wpc.subscribe(inboxOf('rep-R'), 2)

        //無效之replyTo, 可回顯之值皆含特徵字串RPLSENT
        let bads = [
            ['未給', undefined],
            ['null', null],
            ['空字串', ''],
            ['數字', 123],
            ['物件', { t: 'RPLSENT' }],
            ['陣列', [inboxOf('RPLSENT')]],
            ['請求topic本身', 'svc-rep:f'],
            ['他服務之請求topic', 'RPLSENT-other:f'],
            ['#', '#'],
            ['收件命名空間而id為空', 'wpubsub/res/'],
            ['收件命名空間之+', 'wpubsub/res/+'],
            ['收件命名空間之#', 'wpubsub/res/#'],
            ['id含+', 'wpubsub/res/RPLSENT+x'],
            ['id含#', 'wpubsub/res/RPLSENT#'],
            ['多一層', 'wpubsub/res/RPLSENT/x'],
            ['前綴大小寫不同', 'WPUBSUB/res/RPLSENT'],
            ['非收件命名空間', 'wpubsub/req/RPLSENT'],
            ['超過65535位元組', `wpubsub/res/RPLSENT${'x'.repeat(65530)}`],
        ]

        let log = captureLog()
        try {
            for (let [i, [, replyTo]] of bads.entries()) {
                let msg = { func: 'f', id: `rep-bad-${i}`, mode: 'input', input: { k: `bad-${i}` } }
                if (replyTo !== undefined) {
                    msg.replyTo = replyTo
                }
                await R.wpc.publish('svc-rep:f', msg, 2)
            }

            //對照: 有效之replyTo照常執行並回覆至該收件topic
            await R.wpc.publish('svc-rep:f', { func: 'f', id: 'rep-ok-1', mode: 'input', input: { k: 'ok-1' }, replyTo: inboxOf('rep-R') }, 2)
            await R.inbox.waitMatch((m) => m.topic === inboxOf('rep-R') && m.message.id === 'rep-ok-1', 8000)
            await log.waitCount('invalid replyTo', bads.length, 8000)

            //閘門: 第二則對照往返(其前之訊息皆已處理完畢)
            await R.wpc.publish('svc-rep:f', { func: 'f', id: 'rep-ok-2', mode: 'input', input: { k: 'ok-2' }, replyTo: inboxOf('rep-R') }, 2)
            await R.inbox.waitMatch((m) => m.topic === inboxOf('rep-R') && m.message.id === 'rep-ok-2', 8000)
        }
        finally {
            log.restore()
        }

        //規格: 無效者不執行(procFun只被兩則對照呼叫)
        assert.strict.deepStrictEqual(calls, ['ok-1', 'ok-2'], 'replyTo無效者不得執行')

        //規格: 提供者只發布兩則對照之回覆, 皆至R之收件topic
        let pubS = srv.events.filter((e) => e.type === 'publish' && e.clientId === 'rep-S').map((e) => [e.topic, e.payload && e.payload.id])
        assert.strict.deepStrictEqual(pubS, [[inboxOf('rep-R'), 'rep-ok-1'], [inboxOf('rep-R'), 'rep-ok-2']], '提供者不得對replyTo無效者發布任何訊息')

        //規格: 每則記錄一筆固定詞彙, 不含值
        let texts = log.texts.filter((s) => s.includes('invalid replyTo'))
        assert.ok(texts.length === bads.length, `每則無效請求記錄一筆, 應為${bads.length}筆, 實得${texts.length}筆`)
        assert.ok(texts.every((s) => /^\[?Error: invalid replyTo(\]|\n)/.test(s)), '記錄須恰為invalid replyTo')
        assert.ok(!log.texts.some((s) => s.includes('RPLSENT')), '記錄不得回顯replyTo之值')
    })

    it('T-COMU-SVC-01b: reqServiceFunc之serviceName以wpubsub/開頭即reject固定訊息, 不訂閱亦不發布; 未以wpubsub/開頭者照常調用', async function() {
        let M = 'invalid serviceName: must be a string not starting with wpubsub/'
        let req = await newComu('svc01-req-svc', [], 'svc01-req')

        //記錄本呼叫端之subscribe與publish
        let subs = []
        let pubs = []
        let origSub = req.subscribe
        let origPub = req.publish
        req.subscribe = (...args) => {
            subs.push(args[0])
            return origSub(...args)
        }
        req.publish = (...args) => {
            pubs.push(args[0])
            return origPub(...args)
        }
        try {
            //'wpubsub/res/svc01-victim'組出之請求topic即clientId為'svc01-victim:f'者之收件topic
            for (let name of ['wpubsub/', 'wpubsub/x', 'wpubsub/res/svc01-victim', 'wpubsub/res/svc01-req/x']) {
                let r = await expectReject(req.reqServiceFunc(name, 'f', { k: 1 }, { timeout: 3000 }), 10000, `serviceName=${name}`)
                assert.ok(r === M, `serviceName=${name}: 應reject「${M}」, 實得「${String(r)}」`)
            }
        }
        finally {
            req.subscribe = origSub
            req.publish = origPub
        }
        assert.strict.deepStrictEqual(subs, [], '保留前綴之serviceName不得訂閱')
        assert.strict.deepStrictEqual(pubs, [], '保留前綴之serviceName不得發布')

        //未以wpubsub/開頭者(無斜線、大小寫不同)照常: 提供者建構接受, 調用返回
        for (let [i, name] of ['wpubsub', 'WPUBSUB/x'].entries()) {
            await newComu(name, ['f'], `svc01-S-${i}`, echoProc)
            let r = await guardPm(req.reqServiceFunc(name, 'f', { k: name }), 15000, `serviceName=${name}`)
            assert.strict.deepStrictEqual(r, { echo: { k: name } }, `serviceName=${name}`)
        }
    })

    it('T-COMU-INBOX-01: 收件topic超過65535位元組(clientId逾65523位元組)時reqServiceFunc即reject固定訊息, 不訂閱亦不發布、無未處理之拒絕, clear()正常返回; 恰65535位元組者照常往返', async function() {
        //規格: 組出之topic(請求topic與收件topic)皆須為至多65535位元組, 否則先於任何副作用reject固定訊息(同R-COMU-07之invalid topic)
        let M = 'invalid topic: must be a non-empty string without + or # of at most 65535 bytes'
        await newComu('svc-inbox01', ['f'], 'inbox01-S', echoProc)

        //自行收集未處理之拒絕(mocha不因之判失敗); 修前: 收件topic無法編碼, mqtt.js內部之訂閱Promise於斷線時拒絕而無人處理, 行程結束
        let unhandled = []
        let onUnhandled = (reason) => {
            unhandled.push(String(reason))
        }
        process.on('unhandledRejection', onUnhandled)
        try {
            //界線內: clientId 65523位元組, 收件topic恰65535位元組, 照常往返
            let idOk = 'a'.repeat(65523)
            assert.ok(Buffer.byteLength(inboxOf(idOk)) === 65535, '前提: 界線內之收件topic應恰65535位元組')
            let ok = await newComu('inbox01-ok-svc', [], idOk)
            let r = await guardPm(ok.reqServiceFunc('svc-inbox01', 'f', { k: 'ok' }), 15000, '界線內之調用')
            assert.strict.deepStrictEqual(r, { echo: { k: 'ok' } }, '界線內之調用應照常返回')
            assert.ok(subTopicsOf(idOk).includes(inboxOf(idOk)), '界線內者應已訂閱其收件topic')

            //超界: clientId 65524位元組(建構照常, 連線照常), 收件topic 65536位元組
            let idBad = 'b'.repeat(65524)
            let bad = await newComu('inbox01-bad-svc', [], idBad)
            let subs = []
            let pubs = []
            let origSub = bad.subscribe
            let origPub = bad.publish
            bad.subscribe = (...args) => {
                subs.push(args[0])
                return origSub(...args)
            }
            bad.publish = (...args) => {
                pubs.push(args[0])
                return origPub(...args)
            }
            try {
                //連續兩次: 每次皆同一固定訊息
                for (let k of [1, 2]) {
                    let e = await expectReject(bad.reqServiceFunc('svc-inbox01', 'f', { k }, { timeout: 3000 }), 10000, `超界者之第${k}次調用`)
                    assert.ok(e === M, `超界者之第${k}次調用: 應reject「${M}」, 實得「${String(e)}」`)
                }
            }
            finally {
                bad.subscribe = origSub
                bad.publish = origPub
            }
            assert.ok(subs.length === 0, `超界者不得訂閱, 實得${subs.length}次`)
            assert.ok(pubs.length === 0, `超界者不得發布, 實得${pubs.length}次`)

            //閘門: 界線內者再往返一次後, server端亦未見超界者之任何訂閱
            let r2 = await guardPm(ok.reqServiceFunc('svc-inbox01', 'f', { k: 'ok2' }), 15000, '界線內之第2次調用')
            assert.strict.deepStrictEqual(r2, { echo: { k: 'ok2' } })
            assert.ok(subTopicsOf(idBad).length === 0, 'server端不得有超界者之訂閱')

            //clear正常返回, 其後無未處理之拒絕
            clients.splice(clients.indexOf(bad), 1)
            await guardPm(bad.clear(), 5000, '超界者之clear')
            await new Promise((resolve) => setImmediate(resolve))
            await new Promise((resolve) => setImmediate(resolve))
            await settleWindow()
            assert.ok(unhandled.length === 0, `不得有未處理之拒絕, 實得: ${[...new Set(unhandled)].join(' | ').slice(0, 300)}`)
        }
        finally {
            process.off('unhandledRejection', onUnhandled)
        }
    })

})
