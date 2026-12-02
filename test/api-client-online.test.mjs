import assert from 'assert'
import net from 'net'
import { mock } from 'node:test'
import {
    getTmpDir,
    cleanDir,
    waitEvent,
    startServer,
    startClient,
    startClientConnected
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): WPubsubClient之subscribe, unsubscribe, publish於尚未上線時之等待為事件驅動, 於connect事件上線當下即繼續, 不受輪詢週期(原waitFun之1秒)量化
//對應規則帳本R-CLIENT-02
//
//時間以假時鐘決定性表達(不以量測毫秒): 呼叫前凍結setInterval(node:test之mock.timers, 不tick), 完成若仍須等任何輪詢週期到來, 便永不完成(防懸置上限用真實計時器)
//keyOnline為WPubsubClient內部等待上線所用之事件名稱(白箱), 其listenerCount即為「等待上線中之呼叫數」
describe('api-client-online', function() {

    this.timeout(60000)

    let port = 8772 //各測試檔須使用不同port
    let dir = getTmpDir('api-client-online')
    let token = 'token-for-client-online'
    let keyOnline = '__online__'

    let srv = null

    //每項操作: 呼叫方式與其成功之回傳
    let ops = [
        { name: 'subscribe', run: (w, t) => w.subscribe(t, 1), expect: (t) => [{ topic: t, qos: 1 }] },
        { name: 'publish', run: (w, t) => w.publish(t, 'm-online', 1), expect: () => 'done' },
        { name: 'unsubscribe', run: (w, t) => w.unsubscribe(t), expect: () => undefined },
    ]

    //guard, 防懸置上限(僅防止測試懸置, 不表達規格); 逾時訊息寫明缺什麼; 用模組載入時保存之真實計時器, 不受假時鐘凍結影響
    let realSetTimeout = globalThis.setTimeout
    let realClearTimeout = globalThis.clearTimeout
    let guard = (pm, ms, desc) => {
        let timer = null
        let pmTimeout = new Promise((resolve, reject) => {
            timer = realSetTimeout(() => {
                reject(new Error(`${desc}(${ms}ms內未完成)`))
            }, ms)
        })
        return Promise.race([pm, pmTimeout]).finally(() => {
            realClearTimeout(timer)
        })
    }

    //flush, 讓已排入之微任務與setImmediate回調先執行(setImmediate不被凍結)
    let flush = () => {
        return new Promise((resolve) => setImmediate(resolve))
    }

    //getFreePort, 取得一個無人監聽之port(先監聽取得再關閉)
    let getFreePort = () => {
        return new Promise((resolve, reject) => {
            let s = net.createServer()
            s.once('error', reject)
            s.listen(0, '127.0.0.1', () => {
                let p = s.address().port
                s.close(() => resolve(p))
            })
        })
    }

    before(async function() {
        cleanDir(dir)
        srv = await startServer({ port, storage: `${dir}/db`, tokens: [token] })
    })

    after(async function() {
        await srv.wps.clear()
        cleanDir(dir)
    })

    //每案結束皆還原假時鐘(失敗時亦然)
    afterEach(function() {
        mock.timers.reset()
    })

    ops.forEach((op) => {

        it(`R-CLIENT-02a: connect前呼叫${op.name}, 於connect事件後即完成, 完成不依賴任何輪詢週期到來(setInterval凍結不tick)`, async function() {
            let t = `co/a/${op.name}`
            let c = startClient({ port, token, clientId: `co-a-${op.name}`, timeReconnect: 300 })
            try {
                let seq = []
                let pmConn = waitEvent(c.wpc, 'connect').then(() => {
                    seq.push('connect')
                })

                //凍結輪詢計時器後才呼叫: 此時client尚未上線(connect事件需待事件迴圈之I/O)
                mock.timers.enable({ apis: ['setInterval'] })
                let pmOp = op.run(c.wpc, t).then((res) => {
                    seq.push('done')
                    return res
                })

                await pmConn
                let res = await guard(pmOp, 10000, `connect事件後${op.name}(假時鐘凍結, 無輪詢週期可等)`)
                assert.strict.deepStrictEqual(res, op.expect(t))
                assert.strict.deepStrictEqual(seq, ['connect', 'done'])
            }
            finally {
                await c.wpc.clear()
            }
        })

    })

    ops.forEach((op) => {

        it(`R-CLIENT-02b: 已online時呼叫${op.name}不等待(不掛等待上線之監聽), 假時鐘凍結下仍完成`, async function() {
            let t = `co/b/${op.name}`

            //client於凍結後才建立(其計時器全為假, 凍結期間mqtt重設keepalive時不會留下清不掉之真實計時器)
            mock.timers.enable({ apis: ['setInterval'] })
            let c = await startClientConnected({ port, token, clientId: `co-b-${op.name}`, timeReconnect: 300 })
            try {
                let pmOp = op.run(c.wpc, t)
                assert.ok(c.wpc.listenerCount(keyOnline) === 0, '已online不應掛等待上線之監聽')
                let res = await guard(pmOp, 10000, `已online之${op.name}`)
                assert.strict.deepStrictEqual(res, op.expect(t))
            }
            finally {
                await c.wpc.clear()
            }
        })

    })

    it('R-CLIENT-02c: connect前同時有多個呼叫(三種操作各2個)等待, connect事件時全部被喚醒並各自完成, 之後訂閱與發布仍可收訊', async function() {
        let c = startClient({ port, token, clientId: 'co-c', timeReconnect: 300 })
        try {
            let pmConn = waitEvent(c.wpc, 'connect')
            mock.timers.enable({ apis: ['setInterval'] })

            let calls = []
            ops.forEach((op) => {
                calls.push({ op, t: `co/c/${op.name}/1` })
                calls.push({ op, t: `co/c/${op.name}/2` })
            })
            let pms = calls.map((x) => x.op.run(c.wpc, x.t))
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), calls.length, '尚未上線時每個呼叫各掛一個等待監聽')

            await pmConn
            let ress = await guard(Promise.all(pms), 10000, '多個等待者於connect後全部完成')
            calls.forEach((x, i) => {
                assert.strict.deepStrictEqual(ress[i], x.op.expect(x.t), `${x.op.name} ${x.t}`)
            })
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), 0, '全部完成後等待監聽須歸零')

            //功能無誤: 訂閱後發布, 收得到
            mock.timers.reset()
            await c.wpc.subscribe('co/c/final', 1)
            await c.wpc.publish('co/c/final', 'm-final', 1)
            await c.inbox.waitMatch((m) => m.topic === 'co/c/final' && m.message === 'm-final')
        }
        finally {
            await c.wpc.clear()
        }
    })

    it('R-CLIENT-02d: 等待結束後無洩漏: 內部等待監聽歸零, 使用者之connect監聽數不變, 等待上限之計時器皆已清除', async function() {
        let c = startClient({ port, token, clientId: 'co-d', timeReconnect: 300 })

        //使用者之connect監聽器(不應因等待而增減)
        c.wpc.on('connect', () => {})
        let nConnect = c.wpc.listenerCount('connect')
        assert.strict.deepStrictEqual(nConnect, 1)

        //記錄長逾時(>=100000ms, 即等待上線之上限)之計時器與被清除者; 其餘委派原函數
        let caps = []
        let cleared = new Set()
        let origSetTimeout = globalThis.setTimeout
        let origClearTimeout = globalThis.clearTimeout
        globalThis.setTimeout = (fn, ms, ...args) => {
            let h = origSetTimeout(fn, ms, ...args)
            if (ms >= 100000) {
                caps.push(h)
            }
            return h
        }
        globalThis.clearTimeout = (h) => {
            cleared.add(h)
            return origClearTimeout(h)
        }
        try {
            let pmConn = waitEvent(c.wpc, 'connect')
            let pms = ops.map((op) => op.run(c.wpc, `co/d/${op.name}`))
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), ops.length)
            assert.strict.deepStrictEqual(caps.length, ops.length, '每個等待者各有一個等待上限之計時器')

            await pmConn
            await guard(Promise.all(pms), 10000, '三個等待者完成')

            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), 0, '內部等待監聽須歸零')
            assert.strict.deepStrictEqual(c.wpc.listenerCount('connect'), nConnect, '使用者之connect監聽數須回到原值')
            assert.ok(caps.every((h) => cleared.has(h)), '等待上限之計時器須皆已清除(否則行程被拖住最久201秒)')
        }
        finally {
            globalThis.setTimeout = origSetTimeout
            globalThis.clearTimeout = origClearTimeout
            await c.wpc.clear()
        }
    })

    //startDeadClient, 建立連不上之client(連到無人監聽之port), 並於假時鐘凍結setTimeout與setInterval下建立(新舊實作皆可決定性推進); 重連間隔設極大使其不於推進期間重連
    let startDeadClient = async(clientId) => {
        let portDead = await getFreePort()
        mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
        return startClient({ port: portDead, token, clientId, timeReconnect: 2000000000 })
    }

    //pending, 記錄呼叫之結果(settled未完成為null; done於完成(成功或失敗)時resolve)
    let pending = (pm) => {
        let o = { settled: null, done: null }
        o.done = pm.then((res) => {
            o.settled = { ok: true, res }
        }, (err) => {
            o.settled = { ok: false, err }
        })
        return o
    }

    it('R-CLIENT-02e: 持續未上線時, 計滿201000ms(原waitFun之201個週期)才reject固定字串exceeded attemptNum, 200999ms時仍等待(既有逾時語意不變)', async function() {
        let c = null
        try {
            c = await startDeadClient('co-e')
            let o = pending(c.wpc.subscribe('co/e/t', 1))
            await flush()

            //逐週期推進200個(200000ms), 再推進999ms(共200999ms): 仍須等待
            for (let i = 0; i < 200; i++) {
                mock.timers.tick(1000)
                await flush()
            }
            mock.timers.tick(999)
            await flush()
            assert.ok(o.settled === null, '200999ms時不應已逾時')

            //第201000ms: 逾時
            mock.timers.tick(1)
            await flush()
            assert.strict.deepStrictEqual(o.settled, { ok: false, err: 'exceeded attemptNum' })
        }
        finally {
            if (c) {
                await c.wpc.clear()
            }
        }
    })

    it('R-CLIENT-02h: 逾時前等待監聽仍在, 逾時後(reject)等待監聽移除, 且三種操作皆同(各逾時一次)', async function() {
        let c = null
        try {
            c = await startDeadClient('co-h')
            let os = ops.map((op) => pending(op.run(c.wpc, `co/h/${op.name}`)))
            await flush()
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), ops.length, '逾時前等待監聽仍在')

            mock.timers.tick(200999)
            await flush()
            assert.ok(os.every((o) => o.settled === null), '200999ms時不應已逾時')
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), ops.length, '逾時前等待監聽仍在')

            mock.timers.tick(1)
            await flush()
            os.forEach((o, i) => {
                assert.strict.deepStrictEqual(o.settled, { ok: false, err: 'exceeded attemptNum' }, ops[i].name)
            })
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), 0, '逾時後等待監聽須移除')
        }
        finally {
            if (c) {
                await c.wpc.clear()
            }
        }
    })

    //broker之關閉與重啟(同port與storage), up記錄broker是否運行中, 供finally確保還原
    let up = true
    let stopBroker = async(wpc) => {
        let pmClose = waitEvent(wpc, 'close')
        up = false
        await srv.wps.clear()
        await pmClose //client發出close(此時offline)
    }
    let startBroker = async() => {
        srv = await startServer({ port, storage: `${dir}/db`, tokens: [token] })
        up = true
    }

    it('R-CLIENT-02f: 斷線重連期間呼叫(subscribe, publish)須等到重連成功之connect事件才完成, 之前不完成', async function() {
        let c = await startClientConnected({ port, token, clientId: 'co-f', timeReconnect: 300 })
        try {
            await stopBroker(c.wpc)

            //斷線期間呼叫
            let oSub = pending(c.wpc.subscribe('co/f/t', 1))
            let oPub = pending(c.wpc.publish('co/f/t', 'm-f', 1))
            await flush()
            assert.ok(oSub.settled === null && oPub.settled === null, 'broker未重啟前不得完成')

            //重啟, client以timeReconnect自動重連
            let pmConn = waitEvent(c.wpc, 'connect')
            await startBroker()
            await pmConn

            await guard(Promise.all([oSub.done, oPub.done]), 10000, '重連後subscribe與publish')
            assert.strict.deepStrictEqual(oSub.settled, { ok: true, res: [{ topic: 'co/f/t', qos: 1 }] })
            assert.strict.deepStrictEqual(oPub.settled, { ok: true, res: 'done' })
        }
        finally {
            await c.wpc.clear()
            if (!up) {
                await startBroker()
            }
        }
    })

    it('R-CLIENT-02i: 斷線重連期間之等待監聽: 斷線期間每個呼叫各掛一個, 重連成功後全部移除', async function() {
        let c = await startClientConnected({ port, token, clientId: 'co-i', timeReconnect: 300 })
        try {
            await stopBroker(c.wpc)

            let pms = [c.wpc.subscribe('co/i/t', 1), c.wpc.publish('co/i/t', 'm-i', 1)]
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), 2, '斷線期間之呼叫各掛一個等待監聽')

            let pmConn = waitEvent(c.wpc, 'connect')
            await startBroker()
            await pmConn
            await guard(Promise.all(pms), 10000, '重連後subscribe與publish')
            assert.strict.deepStrictEqual(c.wpc.listenerCount(keyOnline), 0, '重連後等待監聽須歸零')
        }
        finally {
            await c.wpc.clear()
            if (!up) {
                await startBroker()
            }
        }
    })

    it('R-CLIENT-02g: 等待上線者之喚醒不依賴使用者之connect監聽器(connect前呼叫後, 使用者移除全部connect監聽器仍完成)', async function() {
        let c = startClient({ port, token, clientId: 'co-g', timeReconnect: 300 })
        try {
            //connect前呼叫(等待中), 隨後使用者(或其他程式)移除全部connect監聽器
            let pm = c.wpc.subscribe('co/g/t', 1)
            c.wpc.removeAllListeners('connect')
            assert.strict.deepStrictEqual(c.wpc.listenerCount('connect'), 0)

            let granted = await guard(pm, 10000, '移除connect監聽器後之subscribe')
            assert.strict.deepStrictEqual(granted, [{ topic: 'co/g/t', qos: 1 }])
        }
        finally {
            await c.wpc.clear()
        }
    })

})
