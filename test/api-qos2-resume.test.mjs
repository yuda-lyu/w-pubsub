import assert from 'assert/strict'
import fs from 'fs'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import { getTmpDir, cleanDir, guardPm, captureBroker, waitEvent, startServer, startClient, startClientConnected } from './tools/pubsubTestHelper.mjs'
import { getFreePort } from './tools/childCommon.mjs'
import { startCutProxy } from './tools/cutProxy.mjs'


//整合測試(本機起broker與client, 不連外): QoS 2之四次往返於PUBREC、PUBCOMP之前後中斷, 重連後之處理次數與其後之收發, 對應規則帳本R-SESS-02
//各格自有轉送、用戶端與主題, 於同一伺服端同時執行; 呼叫端發出請求之各格見api-comu-settled之T-SET-01(階段pubrec-lost、pubrel-lost、pubcomp-lost、response即本檔之四個中斷點)
describe('api-qos2-resume', function() {

    this.timeout(60000)

    let url = 'mqtt://127.0.0.1'
    let token = 'token-for-qos2'
    let dir = getTmpDir('api-qos2-resume')
    let srv = null
    let broker = null

    //中斷點: 封包型別(5為PUBREC, 7為PUBCOMP)與其送達之前後
    let points = {
        'PUBREC前': [5, 'before'],
        'PUBREC後': [5, 'after'],
        'PUBCOMP前': [7, 'before'],
        'PUBCOMP後': [7, 'after'],
    }

    //經轉送之用戶端於該往返中之身分
    let roles = {
        'WPubsubClient發布': 'send',
        'WPubsubClient收訊': 'recv',
        'WPubsubClient收訊(handleMessage)': 'handle',
        'WPubsubClientComu提供者收請求': 'provider',
        'WPubsubClientComu呼叫端收回應': 'caller',
    }

    //getExpect, 規格: 給clientId者每則恰處理1次.
    //未給者為clean session: 重連後伺服端不記得未完成之往返, 故自己發布而未得PUBREC者重送後成為另一則(2次), 自己收訊而未得PUBREL者不補收(0次); 其餘1次
    let getExpect = (role, bId, point) => {
        if (bId) {
            return { n: 1, value: 'ok' }
        }
        if (role === 'send') {
            return { n: point === 'PUBREC前' ? 2 : 1, value: 'ok' }
        }
        if (role === 'recv') {
            return { n: point.startsWith('PUBREC') ? 0 : 1, value: 'ok' }
        }
        if (role === 'provider') {
            return point.startsWith('PUBREC') ? { n: 0, value: 'reject request timeout' } : { n: 1, value: 'ok' }
        }
        return { n: 1, value: point.startsWith('PUBREC') ? 'reject connection lost' : 'ok' } //caller: 請求已執行, 回應未收到者reject
    }

    //getPresent, 規格: 給clientId者重連時CONNACK之sessionPresent, 於伺服端有其訂閱或未完成之QoS 2往返(已收PUBLISH、未收PUBREL)時為true
    let getPresent = (role, bId, point) => (bId ? role !== 'send' || point.startsWith('PUBREC') : null)

    //until, 逐次檢查直到成立(僅以逾時防止懸置)
    let until = async(f, desc, ms = 15000) => {
        let t = Date.now()
        while (!f()) {
            assert.ok(Date.now() - t < ms, `GUARD(${desc})`)
            await new Promise((resolve) => setTimeout(resolve, 5))
        }
    }

    //countSub, 伺服端收到某過濾式之訂閱次數
    let countSub = (topic) => srv.events.filter((e) => e.type === 'subscribe' && e.subscriptions.some((s) => s.topic === topic)).length

    let nCell = 0

    //runCell, 執行一格, 回傳{ n(待測訊息被處理之次數), value(發布或請求之結果), sessionPresent(重連之CONNACK), barriers(重連後兩則後續訊息之結果) }
    let runCell = async(role, bId, point) => {
        let id = `q2-${++nCell}`
        let topic = `${id}/x`
        let opt = { url, port: srv.port, token }
        let proxy = await startCutProxy(srv.port)
        let optCut = { ...opt, port: proxy.port, timeReconnect: 50, ...(bId ? { clientId: `${id}-cut` } : {}) }
        let closers = [() => proxy.close()]
        let toRes = (pm) => pm.then((r) => (['done', 'ghost'].includes(r) ? 'ok' : r), (err) => `reject ${err instanceof Error ? err.message : err}`)

        //newComu, 建立WPubsubClientComu並等到連上
        let newComu = async(o, serviceName, funcs) => {
            let wpc = new WPubsubClientComu(serviceName, funcs, o)
            closers.push(() => wpc.clear())
            await waitEvent(wpc, 'connect', { ms: 15000 })
            return wpc
        }
        let inputs = []
        let serve = (wpc) => {
            wpc.on('procFun', ({ input, pm }) => {
                inputs.push(input)
                pm.resolve(input)
            })
        }

        try {
            let cut = null //經轉送之用戶端
            let go = null //送出一則, 回傳其結果
            let got = null //已處理之全部內容

            //中斷於待測訊息之PUBREC或PUBCOMP(各則各1個, 第1個屬前置之訊息). 兩者由收訊者送出: 發布者之往返為伺服端送來(down), 收訊者之往返為自己送出(up);
            //呼叫端另有送出請求之往返, 其PUBREC與PUBCOMP為down, 與收回應之往返方向不同, 不致混淆
            let pmCut = proxy.cutAt(role === 'send' ? 'down' : 'up', ...points[point], 2)

            if (role === 'send') {
                let sub = await startClientConnected({ ...opt, clientId: `${id}-sub` })
                closers.push(() => sub.wpc.clear())
                await sub.wpc.subscribe(topic, 2)
                let pub = await startClientConnected(optCut)
                closers.push(() => pub.wpc.clear())
                cut = pub.wpc
                go = (m) => pub.wpc.publish(topic, m, 2)
                got = () => sub.inbox.msgs.map((m) => m.message)
            }
            else if (role === 'recv' || role === 'handle') {
                let handled = []
                let sub = startClient({ ...optCut, ...(role === 'handle' ? { handleMessage: async({ message }) => handled.push(message) } : {}) })
                closers.push(() => sub.wpc.clear())
                await waitEvent(sub.wpc, 'connect', { ms: 15000 })
                await sub.wpc.subscribe(topic, 2)
                let pub = await startClientConnected({ ...opt, clientId: `${id}-pub` })
                closers.push(() => pub.wpc.clear())
                cut = sub.wpc
                go = (m) => pub.wpc.publish(topic, m, 2)
                got = () => (role === 'handle' ? handled : sub.inbox.msgs.map((m) => m.message))
            }
            else {
                let prov = await newComu({ ...(role === 'provider' ? optCut : { ...opt, clientId: `${id}-prov` }) }, id, ['f'])
                serve(prov)
                await until(() => countSub(`${id}:f`) >= 1, '提供者之訂閱')
                let caller = await newComu(role === 'caller' ? optCut : { ...opt, clientId: `${id}-caller` }, '', [])
                cut = role === 'provider' ? prov : caller
                go = (m) => caller.reqServiceFunc(id, 'f', m, { timeout: role === 'provider' && !bId && m === 'ghost' ? 1500 : 30000 })
                got = () => inputs
            }

            //先完成一則, 確認往返照常
            await guardPm(go('warm'), 15000, '前置')
            await until(() => got().includes('warm'), '前置送達')

            let pmClose = waitEvent(cut, 'close', { ms: 15000 })
            let pm = toRes(go('ghost'))
            await guardPm(pmCut, 15000, `${point}中斷`)
            await pmClose

            //重連
            let sessionPresent = null
            let onAck = (connack, client) => {
                if (bId && client?.id === `${id}-cut`) {
                    sessionPresent = connack.sessionPresent
                }
            }
            broker.on('connackSent', onAck)
            let pmConnect = waitEvent(cut, 'connect', { ms: 15000 })
            proxy.restore()
            await pmConnect
            broker.off('connackSent', onAck)

            //clean session之收訊者重連後重新訂閱完成, 才送出後續訊息(呼叫端於下次請求時才重新訂閱, 不須等)
            if (!bId && ['recv', 'provider'].includes(role)) {
                await until(() => countSub(role === 'provider' ? `${id}:f` : topic) >= 2, '重新訂閱')
            }

            //後續兩則為屏障
            let barriers = []
            for (let m of ['b1', 'b2']) {
                let r = await guardPm(go(m), 15000, `後續${m}`)
                barriers.push(r === 'done' || r === m ? 'ok' : r)
                await until(() => got().includes(m), `後續${m}送達`)
            }
            let value = await guardPm(pm, 35000, '待測訊息之結果')
            let all = got()
            return { n: all.filter((m) => m === 'ghost').length, others: all.filter((m) => m !== 'ghost'), value, sessionPresent, barriers }
        }
        finally {
            for (let f of closers.reverse()) {
                await guardPm(f(), 15000, '收尾')
            }
        }
    }

    let cells = []
    for (let [name, role] of Object.entries(roles)) {
        for (let bId of role === 'handle' ? [true] : [true, false]) { //handleMessage須搭配clientId
            for (let point of Object.keys(points)) {
                cells.push({ key: `${name}, ${bId ? '有' : '未'}給clientId, ${point}`, role, bId, point })
            }
        }
    }
    let results = new Map()

    before(async function() {
        cleanDir(dir)
        fs.mkdirSync(dir, { recursive: true })
        let port = await getFreePort()
        let cap = captureBroker()
        try {
            srv = { port, ...await startServer({ port, host: '127.0.0.1', storage: `${dir}/db`, tokens: [token] }) }
            broker = await cap.ready()
        }
        finally {
            cap.restore()
        }
        let rest = [...cells]
        await Promise.all(Array.from({ length: 12 }, async() => {
            while (rest.length > 0) {
                let { key, role, bId, point } = rest.shift()
                results.set(key, await runCell(role, bId, point).catch((err) => ({ err })))
            }
        }))
    })

    after(async function() {
        if (srv) {
            await guardPm(srv.wps.clear(), 15000, 'server之clear')
        }
        cleanDir(dir)
    })

    for (let { key, role, bId, point } of cells) {
        it(`T-QOS2-01[${key}]`, function() {
            let r = results.get(key)
            if (r.err) {
                throw r.err
            }
            assert.deepEqual(r, { ...getExpect(role, bId, point), others: ['warm', 'b1', 'b2'], sessionPresent: getPresent(role, bId, point), barriers: ['ok', 'ok'] })
        })
    }

    it('T-QOS2-02: 全部各格完成後, 除中斷當下正寫往該連線者(connection closed)外伺服端沒有錯誤事件, 亦無未完成之QoS 2往返留在有給clientId之session', async function() {
        assert.deepEqual(srv.errors.map((e) => [e.type, e.clientId, e.err?.message]).filter(([type, , msg]) => type !== 'client-error' || msg !== 'connection closed'), [])
        assert.deepEqual([...broker._inboundWindows.keys()], [])
    })

})
