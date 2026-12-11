import assert from 'assert'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    getTmpDir,
    cleanDir,
    injectPersistenceDelay,
    waitEvent,
    waitServerSubscribed,
    startServer
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): WPubsubClientComu之服務調用, 於「服務端之回應先於請求之發布確認(QoS 2之PUBCOMP)到達」時仍須取得結果
//對應規則帳本R-COMU-01
//
//以測試替身(injectPersistenceDelay之incomingDelHook)於req之PUBREL處理處設閘門, 扣住req之PUBCOMP, 直到回應已送達req才放行(事件閘門, 不以延時),
//使「回應先到, 發布確認後到」決定性發生. 修前(發布確認後才登記等待者)於此條件下回應被視為無等待者而丟棄, reqServiceFunc永不返回
describe('api-comu', function() {

    this.timeout(60000)

    let port = 8770 //各測試檔須使用不同port
    let dir = getTmpDir('api-comu')
    let token = 'token-for-comu'

    let srv = null
    let svc = null
    let req = null
    let restore = null

    //未處理之拒絕(mocha不會把非mocha錯誤之unhandledRejection轉為失敗, 故自行收集並斷言)
    let unhandled = []
    let onUnhandled = (reason) => {
        unhandled.push(reason)
    }

    //guard, reqServiceFunc之防懸置上限(僅防止測試懸置, 不表達規格); 逾時訊息寫明缺什麼
    let guard = (pm, ms, desc) => {
        let timer = null
        let pmTimeout = new Promise((resolve, reject) => {
            timer = setTimeout(() => {
                reject(new Error(`${desc}(${ms}ms內未返回)`))
            }, ms)
        })
        return Promise.race([pm, pmTimeout]).finally(() => {
            clearTimeout(timer)
        })
    }

    before(async function() {
        cleanDir(dir)

        process.on('unhandledRejection', onUnhandled)

        srv = await startServer({ port, storage: `${dir}/db`, tokens: [token] })

        //服務端: 提供calc(回傳成功)與boom(回傳失敗)
        svc = new WPubsubClientComu('svc-comu', ['calc', 'boom'], { port, token, clientId: 'comu-svc', timeReconnect: 300 })
        svc.on('procFun', ({ func, input, pm }) => {
            if (func === 'calc') {
                pm.resolve(`${input.p1}+${input.p2}=${input.p1 + input.p2}`)
            }
            else if (func === 'boom') {
                pm.reject('boom-error')
            }
        })
        await waitEvent(svc, 'connect')
        await waitServerSubscribed(srv, 'comu-svc', 'svc-comu:calc')
        await waitServerSubscribed(srv, 'comu-svc', 'svc-comu:boom')

        //調用端(funcs給一個不被使用之名稱, 以其訂閱經server確認作為調用端就緒之閘門)
        req = new WPubsubClientComu('svc-comu-req', ['idle'], { port, token, clientId: 'comu-req', timeReconnect: 300 })
        await waitEvent(req, 'connect')
        await waitServerSubscribed(srv, 'comu-req', 'svc-comu-req:idle')
    })

    afterEach(function() {
        if (restore) {
            restore()
            restore = null
        }
    })

    after(async function() {
        process.off('unhandledRejection', onUnhandled)
        if (restore) {
            restore()
            restore = null
        }
        for (let c of [req, svc]) {
            if (c) {
                await c.clear()
            }
        }
        if (srv) {
            await srv.wps.clear()
        }
        cleanDir(dir)
    })

    //holdPubcompUntilResponse, 扣住req之PUBCOMP直到topic所指func之回應(mode=output)已送達req且WPubsubClientComu已處理該回應; 回傳等待回應送達之promise
    //回應以func辨識而不以topic辨識: 回應發至呼叫端之收件topic(R-COMU-08), 不在請求topic上
    //WPubsubClientComu收到message後以setTimeout(1ms)脫勾才處理(procOutput), 故閘門於回應送達後再排一個同為1ms之計時器作屏障:
    //Node對同時長之計時器依建立順序觸發, 屏障觸發時procOutput必已執行(修前於此時找不到等待者而丟棄回應), 此為順序保證而非等待時間長短
    let holdPubcompUntilResponse = (topic) => {
        let func = topic.slice(topic.indexOf(':') + 1)
        let pmResp = waitEvent(req, 'message', {
            pred: (m) => m.message && m.message.mode === 'output' && m.message.func === func,
            desc: `回應未送達req(topic=${topic})`,
        })
        pmResp.catch(() => {}) //逾時之拒絕由閘門(await處)承接, 避免先成為未處理之拒絕
        restore = injectPersistenceDelay({
            incomingDelHook: async (client) => {
                if (client.id === 'comu-req') {
                    await pmResp
                    await new Promise((resolve) => setTimeout(resolve, 1))
                }
            },
        })
        return pmResp
    }

    it('R-COMU-01a: 服務端之成功回應先於請求之發布確認(PUBCOMP)到達時, reqServiceFunc仍取得結果', async function() {
        let pmResp = holdPubcompUntilResponse('svc-comu:calc')

        let r = await guard(req.reqServiceFunc('svc-comu', 'calc', { p1: 2, p2: 3 }), 10000, 'reqServiceFunc未返回(回應先於發布確認到達而被丟棄)')
        assert.strict.deepStrictEqual(r, '2+3=5')

        //前提: 回應確實已送達req(閘門已放行)
        await pmResp
    })

    it('R-COMU-01b: 服務端之失敗回應先於請求之發布確認(PUBCOMP)到達時, reqServiceFunc拒絕並帶回錯誤, 且不產生未處理之拒絕', async function() {
        let pmResp = holdPubcompUntilResponse('svc-comu:boom')

        let err = null
        try {
            await guard(req.reqServiceFunc('svc-comu', 'boom', {}), 10000, 'reqServiceFunc未返回(回應先於發布確認到達而被丟棄)')
        }
        catch (e) {
            err = e
        }
        assert.ok(err === 'boom-error', `reqServiceFunc應拒絕為服務端回傳之錯誤boom-error, 實得: ${err instanceof Error ? err.message : String(err)}`)

        //前提: 回應確實已送達req(閘門已放行)
        await pmResp

        //回應先於發布確認到達並reject時, 等待者之promise於被await前不得成為未處理之拒絕(unhandledRejection於該次reject後之微任務結束即觸發, 此時必已發生)
        assert.ok(unhandled.length === 0, `不得有未處理之拒絕, 實得: ${unhandled.map((x) => String(x))}`)
    })

})
