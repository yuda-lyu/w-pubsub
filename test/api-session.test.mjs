import assert from 'assert'
import mqtt from 'mqtt'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    guardPm,
    expectReject,
    getTmpDir,
    cleanDir,
    waitEvent,
    waitServerSubscribed,
    startServer,
    startClient,
    startClientConnected,
    captureBroker,
    capturePersistence
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): 用戶端之session與死session之排隊, 對應規則帳本R-SESS-01、R-COMU-08
//規格(主控裁示R3a、R4b、R1a):
//- 未給clientId(自動產生)者以clean session連線: 結束後broker不留其持久訂閱與排隊; 短暫斷線期間發布之訊息不補收(R3a之代價)
//- 有給clientId者維持持久session(結束後保留訂閱, 斷線期間之訊息於重連後補收)
//- 呼叫端只訂閱自己之收件topic: 呼叫端結束後, 不論是否給clientId, broker皆不替其排隊他人之請求與回應
//- 重連而broker無其session(sessionPresent為false)時, 斷線前等待中之請求reject固定字串'connection lost'(其回應可能已遺失); 斷線期間才發出之請求不受影響
//
//斷線以伺服端關閉該用戶端之連線模擬; 重連以伺服端之新連線閘門(captureBroker)扣住, 保證「斷線期間之發布」確實發生於重連之前(事件閘門, 不以延時)
describe('api-session', function() {

    this.timeout(120000)

    let port = 8777 //各測試檔須使用不同port
    let host = '127.0.0.1'
    let dir = getTmpDir('api-session')
    let token = 'token-for-session'
    let url = 'mqtt://127.0.0.1'

    let srv = null
    let capB = null
    let capP = null
    let clients = []
    let seenIds = new Set()

    //inboxOf, 收件topic
    let inboxOf = (id) => `wpubsub/res/${id}`

    //track, 記錄本案建立之client, 於afterEach清除
    let track = (c) => {
        clients.push(c)
        return c
    }

    //untrack
    let untrack = (c) => {
        let i = clients.indexOf(c)
        if (i >= 0) {
            clients.splice(i, 1)
        }
    }

    //nextAutoIn, 等待下一個新出現之自動產生clientId(cl-開頭)之client-in, 須於建構前呼叫
    let nextAutoIn = () => {
        return waitEvent(srv.wps, 'client-in', {
            pred: (id) => typeof id === 'string' && id.startsWith('cl-') && !seenIds.has(id),
            ms: 15000,
            desc: '自動clientId之client-in',
        }).then(([id]) => {
            seenIds.add(id)
            return id
        })
    }

    //newComu, 建立WPubsubClientComu(clientId為undefined時自動產生), 等connect與各func之server訂閱確認, 回傳{ c, id }
    let newComu = async(serviceName, funcs, clientId, onProc, timeReconnect = 100) => {
        let pIn = clientId === undefined ? nextAutoIn() : null
        let opt = { url, port, token, timeReconnect }
        if (clientId !== undefined) {
            opt.clientId = clientId
        }
        let c = track(new WPubsubClientComu(serviceName, funcs, opt))
        if (onProc) {
            c.on('procFun', onProc)
        }
        let id = pIn ? await pIn : clientId
        await waitEvent(c, 'connect')
        for (let f of funcs) {
            await waitServerSubscribed(srv, id, `${serviceName}:${f}`)
        }
        return { c, id }
    }

    //newAutoClient, 建立不給clientId之WPubsubClient並等connect, 回傳{ wpc, inbox, id }
    let newAutoClient = async(timeReconnect = 100) => {
        let pIn = nextAutoIn()
        let x = startClient({ url, port, token, timeReconnect })
        track(x.wpc)
        let id = await pIn
        await waitEvent(x.wpc, 'connect')
        return { ...x, id }
    }

    //closeAndWaitOut, 正常結束client並等server之client-out
    let closeAndWaitOut = async(c, id) => {
        let pOut = waitEvent(srv.wps, 'client-out', { pred: (x) => x === id, ms: 15000, desc: `${id}之client-out` })
        await guardPm(c.clear(), 8000, `${id}之clear`)
        untrack(c)
        await pOut
    }

    //dropConn, 伺服端關閉某client之連線(模擬網路中斷), 等server之client-out與client端之close
    let dropConn = async(c, id) => {
        let pOut = waitEvent(srv.wps, 'client-out', { pred: (x) => x === id, ms: 15000, desc: `${id}之client-out` })
        let pClose = waitEvent(c, 'close', { ms: 15000, desc: `${id}之close` })
        let bc = capB.get().clients[id]
        assert.ok(bc && bc.conn, `前提: broker須有${id}之連線`)
        bc.conn.destroy()
        await pOut
        await pClose
    }

    //echoProc
    let echoProc = ({ input, pm }) => {
        pm.resolve({ echo: input })
    }

    //makeHolder, 提供者收到請求時先扣住不回覆(由測試於指定時點才回覆); waitHeld(who, k)以事件同步等到提供者收到input之who、k相符之請求
    let makeHolder = () => {
        let held = []
        let heldWaiters = []
        let findHeld = (who, k) => held.find((h) => h.input && h.input.who === who && h.input.k === k)
        let onProc = ({ input, pm }) => {
            held.push({ input, pm })
            for (let w of heldWaiters.slice()) {
                if (w.ok()) {
                    heldWaiters.splice(heldWaiters.indexOf(w), 1)
                    w.resolve()
                }
            }
        }
        let waitHeld = (who, k) => {
            if (findHeld(who, k)) {
                return Promise.resolve(findHeld(who, k))
            }
            return guardPm(new Promise((resolve) => {
                heldWaiters.push({ ok: () => !!findHeld(who, k), resolve })
            }), 15000, `提供者收到${who}之第${k}則請求`).then(() => findHeld(who, k))
        }
        return { onProc, waitHeld }
    }

    before(async function() {
        cleanDir(dir)
        capB = captureBroker()
        capP = capturePersistence()
        srv = await startServer({ port, host, storage: `${dir}/db`, tokens: [token] })
        await capB.ready() //server-listen不保證broker已建立(broker於監聽後才非同步建立)
        assert.ok(capB.get() && capP.get(), '前提: 須取得broker與持久化之實例')
    })

    afterEach(async function() {
        capB.open() //放行被扣之連線(冪等), 斷言失敗時不波及其後之案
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
        if (capB) {
            capB.restore()
        }
        if (capP) {
            capP.restore()
        }
        cleanDir(dir)
    })

    it('T-SESS-01: 未給clientId者以clean session連線, 結束後broker不留其持久訂閱; 對照: 有給clientId者為持久session並保留', async function() {
        let a = await newAutoClient()
        await a.wpc.subscribe('s1/t', 2)
        await waitServerSubscribed(srv, a.id, 's1/t')
        let g = await startClientConnected({ url, port, token, clientId: 's1-fixed', timeReconnect: 100 })
        track(g.wpc)
        await g.wpc.subscribe('s1/t', 2)

        //broker所見之session種類
        assert.ok(capB.get().clients[a.id].clean === true, '未給clientId者須以clean session連線')
        assert.ok(capB.get().clients['s1-fixed'].clean === false, '對照: 有給clientId者須以持久session連線')

        await closeAndWaitOut(a.wpc, a.id)
        await closeAndWaitOut(g.wpc, 's1-fixed')
        assert.strict.deepStrictEqual(await capP.subsOf(a.id), [], '未給clientId者結束後不得留持久訂閱')
        assert.strict.deepStrictEqual(await capP.subsOf('s1-fixed'), ['s1/t'], '對照: 有給clientId者保留持久訂閱')
    })

    it('T-SESS-02: 未給clientId之呼叫端結束後, broker不替其排隊他人之請求與回應', async function() {
        await newComu('svc-s2', ['f'], 's2-S', echoProc)

        //對照: 有給clientId之一般用戶端Q訂閱請求topic後離線, 其排隊確會隨他人之請求成長(計數與同步點有效)
        let q = await startClientConnected({ url, port, token, clientId: 's2-Q', timeReconnect: 100 })
        track(q.wpc)
        await q.wpc.subscribe('svc-s2:f', 2)
        await closeAndWaitOut(q.wpc, 's2-Q')

        let { c: A, id: idA } = await newComu('', [], undefined)
        assert.strict.deepStrictEqual(await guardPm(A.reqServiceFunc('svc-s2', 'f', { k: 0 }), 15000, 'A之調用'), { echo: { k: 0 } })
        await closeAndWaitOut(A, idA)

        let { c: O } = await newComu('s2-O-svc', [], 's2-O')
        for (let k = 1; k <= 3; k++) {
            assert.strict.deepStrictEqual(await guardPm(O.reqServiceFunc('svc-s2', 'f', { k }), 15000, `O之第${k}次調用`), { echo: { k } })
        }

        //同步點: Q已被排入3則他人之請求(與A若有之排隊同一次排入)
        await capP.waitEnq('s2-Q', 3)
        assert.ok(await capP.countOutgoing('s2-Q') >= 3, '對照: Q之離線排隊須含他人之3則請求')
        assert.ok(capP.countEnq(idA) === 0, `A結束後不得被排入任何訊息, 實得${capP.countEnq(idA)}次`)
        assert.ok(await capP.countOutgoing(idA) === 0, `A之離線排隊須為0則, 實得${await capP.countOutgoing(idA)}則`)
    })

    it('T-SESS-03: 有給clientId之呼叫端結束後, 其持久session只留收件topic之訂閱, 不隨他人之請求與回應成長', async function() {
        await newComu('svc-s3', ['f'], 's3-S', echoProc)

        let q = await startClientConnected({ url, port, token, clientId: 's3-Q', timeReconnect: 100 })
        track(q.wpc)
        await q.wpc.subscribe('svc-s3:f', 2)
        await closeAndWaitOut(q.wpc, 's3-Q')

        let { c: C } = await newComu('s3-C-svc', [], 's3-C')
        assert.strict.deepStrictEqual(await guardPm(C.reqServiceFunc('svc-s3', 'f', { k: 0 }), 15000, 'C之調用'), { echo: { k: 0 } })
        await closeAndWaitOut(C, 's3-C')
        assert.strict.deepStrictEqual(await capP.subsOf('s3-C'), [inboxOf('s3-C')], '呼叫端之持久session只留收件topic之訂閱')

        let { c: O } = await newComu('s3-O-svc', [], 's3-O')
        for (let k = 1; k <= 3; k++) {
            assert.strict.deepStrictEqual(await guardPm(O.reqServiceFunc('svc-s3', 'f', { k }), 15000, `O之第${k}次調用`), { echo: { k } })
        }

        await capP.waitEnq('s3-Q', 3)
        assert.ok(await capP.countOutgoing('s3-Q') >= 3, '對照: Q之離線排隊須含他人之3則請求')
        assert.ok(await capP.countOutgoing('s3-C') === 0, `C之離線排隊須為0則, 實得${await capP.countOutgoing('s3-C')}則`)
    })

    it('T-SESS-04: 未給clientId者短暫斷線期間發布之訊息, 重連後不補收(只收重連後者)', async function() {
        let f = await newAutoClient()
        await f.wpc.subscribe('s4/t', 2)
        await waitServerSubscribed(srv, f.id, 's4/t')
        let p = await startClientConnected({ url, port, token, clientId: 's4-P', timeReconnect: 100 })
        track(p.wpc)

        //斷線, 並扣住其重連
        capB.close()
        let pConn = waitEvent(f.wpc, 'connect', { ms: 30000, desc: 'F之重連' })
        await dropConn(f.wpc, f.id)

        //斷線期間發布(QoS 2之發布確認時, broker已完成派發與離線排隊)
        await p.wpc.publish('s4/t', 'S4-DURING', 2)

        //放行重連
        capB.open()
        await pConn

        //重連後再訂閱一次(冪等)為閘門: SUBACK時訂閱已生效; 其後發布者須收到
        await f.wpc.subscribe('s4/t', 2)
        await p.wpc.publish('s4/t', 'S4-AFTER', 2)
        await f.inbox.waitMatch((m) => m.message === 'S4-AFTER', 15000)
        //再一則往返為閘門(補收者若有, 必先於此送達)
        await p.wpc.publish('s4/t', 'S4-FENCE', 2)
        await f.inbox.waitMatch((m) => m.message === 'S4-FENCE', 15000)

        let during = f.inbox.msgs.filter((m) => m.message === 'S4-DURING')
        assert.ok(during.length === 0, `斷線期間之訊息不得補收, 實收${during.length}則`)
    })

    it('T-SESS-05: 重連而無session時, 斷線前等待中之請求reject\'connection lost\'(timeout為0亦然), 斷線期間發出之請求照常; 對照: 有給clientId者補收回應而不reject', async function() {
        let { onProc, waitHeld } = makeHolder()
        await newComu('svc-s5', ['f'], 's5-S', onProc)

        let { c: A, id: idA } = await newComu('', [], undefined)
        let { c: B } = await newComu('s5-B-svc', [], 's5-B')

        //斷線前發出且等待中之請求(timeout為0: 不逾時)
        let pA1 = A.reqServiceFunc('svc-s5', 'f', { who: 'A', k: 1 }, { timeout: 0 })
        let pB1 = B.reqServiceFunc('svc-s5', 'f', { who: 'B', k: 1 }, { timeout: 0 })
        pA1.catch(() => {})
        pB1.catch(() => {})
        let hA1 = await waitHeld('A', 1)
        let hB1 = await waitHeld('B', 1)

        //斷線, 並扣住重連
        capB.close()
        let pConnA = waitEvent(A, 'connect', { ms: 30000, desc: 'A之重連' })
        let pConnB = waitEvent(B, 'connect', { ms: 30000, desc: 'B之重連' })
        await dropConn(A, idA)
        await dropConn(B, 's5-B')

        //斷線期間發出之請求
        let pA2 = A.reqServiceFunc('svc-s5', 'f', { who: 'A', k: 2 }, { timeout: 0 })
        pA2.catch(() => {})

        //斷線期間提供者回覆兩者(A之回應因無session而遺失; B之回應排入其持久session)
        hA1.pm.resolve({ echo: hA1.input })
        hB1.pm.resolve({ echo: hB1.input })
        await capP.waitEnq('s5-B', 1)

        //放行重連
        capB.open()
        await pConnA
        await pConnB

        //規格: A(無session)斷線前之等待者reject固定字串
        let rA1 = await expectReject(pA1, 15000, 'A斷線前之請求')
        assert.ok(rA1 === 'connection lost', `A斷線前之請求應reject「connection lost」, 實得「${String(rA1)}」`)

        //對照: B(持久session)補收回應而resolve
        assert.strict.deepStrictEqual(await guardPm(pB1, 15000, 'B斷線前之請求'), { echo: { who: 'B', k: 1 } })

        //規格: A斷線期間發出之請求不受影響, 重連後照常完成
        let hA2 = await waitHeld('A', 2)
        hA2.pm.resolve({ echo: hA2.input })
        assert.strict.deepStrictEqual(await guardPm(pA2, 15000, 'A斷線期間之請求'), { echo: { who: 'A', k: 2 } })

        //clear正常返回
        await closeAndWaitOut(A, idA)
        await closeAndWaitOut(B, 's5-B')
    })

    it('T-SESS-06: 收件topic之訂閱被broker拒絕(SUBACK 128)時, 該次調用reject該訂閱錯誤且不發布請求; 下次調用重新訂閱並成功, 其後不再重複訂閱', async function() {
        await newComu('svc-s6', ['f'], 's6-S', echoProc)
        let { c: C } = await newComu('s6-C-svc', [], 's6-C')
        let inbox = inboxOf('s6-C')

        //broker對C之收件topic之第1次訂閱回SUBACK 128(aedes於呼叫時讀broker.authorizeSubscribe, cb(null, null)即拒絕該訂閱)
        let broker = capB.get()
        let origAuth = broker.authorizeSubscribe
        let tries = 0
        broker.authorizeSubscribe = function(client, sub, cb) {
            if (client && client.id === 's6-C' && sub && sub.topic === inbox) {
                tries++
                if (tries === 1) {
                    return cb(null, null)
                }
            }
            return origAuth.call(this, client, sub, cb)
        }

        //記錄交給mqtt.js之請求(請求topic為svc-s6:f, 只有C發布)
        let reqPubs = 0
        let origPub = mqtt.MqttClient.prototype.publish
        mqtt.MqttClient.prototype.publish = function(topic, ...rest) {
            if (topic === 'svc-s6:f') {
                reqPubs++
            }
            return origPub.call(this, topic, ...rest)
        }

        try {
            //規格: 收件topic之訂閱失敗即reject該錯誤(mqtt.js之訂閱錯誤, 其packet.granted含128)、不發布
            let e1 = await expectReject(C.reqServiceFunc('svc-s6', 'f', { k: 1 }, { timeout: 8000 }), 15000, '第1次調用')
            let granted = e1 instanceof Error && e1.packet && Array.isArray(e1.packet.granted) ? e1.packet.granted : []
            assert.ok(granted.includes(128), `第1次調用應reject訂閱錯誤(SUBACK 128), 實得${String(e1)}`)
            assert.ok(tries === 1, `前提: 收件topic應恰被訂閱1次, 實得${tries}次`)
            assert.ok(reqPubs === 0, `收件topic之訂閱失敗時不得發布請求, 實得${reqPubs}則`)

            //規格: 下次調用重試訂閱並成功
            assert.strict.deepStrictEqual(await guardPm(C.reqServiceFunc('svc-s6', 'f', { k: 2 }), 15000, '第2次調用'), { echo: { k: 2 } })
            assert.ok(tries === 2, `第2次調用應重新訂閱收件topic, 實得共${tries}次`)

            //規格: 成功後共用該訂閱, 不再重複訂閱
            assert.strict.deepStrictEqual(await guardPm(C.reqServiceFunc('svc-s6', 'f', { k: 3 }), 15000, '第3次調用'), { echo: { k: 3 } })
            assert.ok(tries === 2, `成功後不得重複訂閱收件topic, 實得共${tries}次`)
            assert.ok(reqPubs === 2, `成功之2次調用各發布1則請求, 實得${reqPubs}則`)
        }
        finally {
            broker.authorizeSubscribe = origAuth
            mqtt.MqttClient.prototype.publish = origPub
        }
    })

    it('T-SESS-07: 有給clientId而broker已無其session(重連之sessionPresent為false)時, 斷線前等待中之請求亦reject\'connection lost\'; 其後之調用照常', async function() {
        let { onProc, waitHeld } = makeHolder()
        await newComu('svc-s7', ['f'], 's7-S', onProc)
        let { c: C } = await newComu('s7-C-svc', [], 's7-C')

        //記錄broker回給C之connack之sessionPresent(只記本案起之連線, 即重連)
        let broker = capB.get()
        let acks = []
        let onAck = (connack, client) => {
            if (client && client.id === 's7-C') {
                acks.push(connack.sessionPresent)
            }
        }
        broker.on('connackSent', onAck)

        try {
            //斷線前發出且等待中之請求(timeout為0: 不逾時)
            let pC1 = C.reqServiceFunc('svc-s7', 'f', { who: 'C', k: 1 }, { timeout: 0 })
            pC1.catch(() => {})
            let hC1 = await waitHeld('C', 1)

            //斷線並扣住重連; 斷線期間broker遺失C之session(移除其持久訂閱, 如換storage重啟)
            capB.close()
            let pConn = waitEvent(C, 'connect', { ms: 30000, desc: 'C之重連' })
            await dropConn(C, 's7-C')
            await capP.get().cleanSubscriptions({ id: 's7-C' })
            await capP.get().cleanIncoming({ id: 's7-C' }) //QoS 2之收件紀錄亦屬session: 斷線早於PUBREL送達者留有紀錄, broker據以回報有session
            assert.strict.deepStrictEqual(await capP.subsOf('s7-C'), [], '前提: broker已無C之持久訂閱')

            //提供者回覆(C之session已不存在, 回應遺失)
            hC1.pm.resolve({ echo: hC1.input })

            //放行重連
            capB.open()
            await pConn
            assert.strict.deepStrictEqual(acks, [false], '前提: 重連之connack之sessionPresent須為false')

            //規格: 判定依sessionPresent, 有給clientId者同樣reject固定字串
            let r1 = await expectReject(pC1, 15000, 'C斷線前之請求')
            assert.ok(r1 === 'connection lost', `C斷線前之請求應reject「connection lost」, 實得「${String(r1)}」`)

            //規格: 重連後之調用照常(收件topic已重新訂閱)
            let pC2 = C.reqServiceFunc('svc-s7', 'f', { who: 'C', k: 2 })
            let hC2 = await waitHeld('C', 2)
            hC2.pm.resolve({ echo: hC2.input })
            assert.strict.deepStrictEqual(await guardPm(pC2, 15000, 'C重連後之請求'), { echo: { who: 'C', k: 2 } })
        }
        finally {
            broker.off('connackSent', onAck)
        }
    })

    it('T-SESS-08: 未給clientId之提供者以clean session連線, 結束後broker不留其請求topic之持久訂閱, 亦不替其排隊他人之請求; 對照: 有給clientId之提供者為持久session並保留', async function() {
        let { c: P, id: idP } = await newComu('svc-s8', ['f'], undefined, echoProc)
        let { c: F } = await newComu('svc-s8', ['f'], 's8-F', echoProc)
        assert.ok(capB.get().clients[idP].clean === true, '未給clientId之提供者須以clean session連線')
        assert.ok(capB.get().clients['s8-F'].clean === false, '對照: 有給clientId之提供者須以持久session連線')

        await closeAndWaitOut(P, idP)
        await closeAndWaitOut(F, 's8-F')
        assert.strict.deepStrictEqual(await capP.subsOf(idP), [], '未給clientId之提供者結束後不得留請求topic之持久訂閱')
        assert.strict.deepStrictEqual(await capP.subsOf('s8-F'), ['svc-s8:f'], '對照: 有給clientId之提供者保留請求topic之持久訂閱')

        //他人之請求(兩提供者皆已離線, 以短timeout了結)
        let { c: O } = await newComu('s8-O-svc', [], 's8-O')
        let pO = O.reqServiceFunc('svc-s8', 'f', { k: 1 }, { timeout: 1500 })
        pO.catch(() => {})

        //同步點: F已被排入該請求(與P若有之排隊同一次排入)
        await capP.waitEnq('s8-F', 1)
        assert.ok(capP.countEnq(idP) === 0, `未給clientId之提供者結束後不得被排入請求, 實得${capP.countEnq(idP)}次`)
        assert.ok(await capP.countOutgoing(idP) === 0, `未給clientId之提供者之離線排隊須為0則, 實得${await capP.countOutgoing(idP)}則`)
        await expectReject(pO, 15000, 'O之調用(無在線提供者而逾時)')
    })

})
