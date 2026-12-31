import get from 'lodash-es/get.js'
import each from 'lodash-es/each.js'
import isestr from 'wsemi/src/isestr.mjs'
import isstr from 'wsemi/src/isstr.mjs'
import isearr from 'wsemi/src/isearr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import evEmit from 'wsemi/src/evEmit.mjs'
import genID from 'wsemi/src/genID.mjs'
import genPm from 'wsemi/src/genPm.mjs'
import pmSeries from 'wsemi/src/pmSeries.mjs'
import pmTimeout from 'wsemi/src/pmTimeout.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import maskDiagErr from 'wsemi/src/maskDiagErr.mjs'
import getDiagSecrets from 'wsemi/src/getDiagSecrets.mjs'
import WPubsubClient from './WPubsubClient.mjs'
import chkTopicPub from './chkTopicPub.mjs'
import chkByteLen from './chkByteLen.mjs'
import chkWellFormed from './chkWellFormed.mjs'
import chkClientId from './chkClientId.mjs'
import clientInner, { keysOptClient } from './clientInner.mjs'
import { encodeMsg } from './msgPayload.mjs'
import toWire, { isRealError } from './toWire.mjs'
import genReportListenerError from './genReportListenerError.mjs'


//prefixReserved, 本套件保留之topic命名空間(serviceName不得以此開頭); prefixInbox, 呼叫端之收件topic前綴(收件topic為wpubsub/res/<clientId>)
let prefixReserved = 'wpubsub/'
let prefixInbox = 'wpubsub/res/'
let msgSvcReserved = 'invalid serviceName: must be a string not starting with wpubsub/'


//keysOptComu, keysOptReq, 建構之opt與reqServiceFunc之optReq所宣告之鍵(debug為true時, 其餘之鍵以固定訊息提示); WPubsubClient之鍵由本層一併讀取後轉交(handleMessage另行拒絕)
let keysOptComu = [...keysOptClient, 'timeout']
let keysOptReq = ['timeout', 'onTrace', 'debug', 'funLog']


//snapOptClient, 由rd(本層之opt讀取, 每鍵只讀一次之快照)組出交給WPubsubClient之opt: 只含其宣告之鍵且值與本層所讀者相同(兩層各讀一次者, 存取器兩次給不同值時兩層所用之設定不一, 如連線所用之token與遮罩所用者);
//讀取拋錯者以同樣會拋錯之存取器表示, 由WPubsubClient依該鍵之規則處置(拒絕建構或改用預設); 未給者不列
function snapOptClient(rd) {
    let r = {}
    for (let k of keysOptClient) {
        let st = rd.status(k)
        if (st === 'given') {
            r[k] = rd.read(k)
        }
        else if (st === 'unreadable') {
            Object.defineProperty(r, k, {
                enumerable: true,
                get: () => {
                    throw new Error('unreadable')
                },
            })
        }
    }
    return r
}


//msgProcNone, msgProcTimeout, 提供服務者之固定拒絕值: 沒有任何procFun監聽器; 逾opt.timeout仍未回覆pm
let msgProcNone = 'no procFun listener'
let msgProcTimeout = 'procFun timeout'


//msgCleared, clear()時仍在等待之請求與clear()之後之呼叫之固定拒絕值
let msgCleared = 'client cleared'


/**
 * 建立一個 MQTT 客戶端，支援持久連線、Token 驗證、自動重連、訂閱與發佈功能
 *
 * 以 `reqServiceFunc` 調用服務時，輸入、成功值與拒絕值皆以 JSON 傳輸：
 * 任何深度之 Error 轉為一般物件 `{ name, message, code?, cause?, errors?, ... }`（自有可列舉屬性，不含 `stack`；Error 自定義之 `toJSON` 不採用亦不呼叫；呼叫端不會重建 Error 實例）；
 * 所稱 Error 指真正之錯誤實例（含跨 realm 與 `DOMException`），只具字串 `name`、`message` 之一般物件或類別實例依 JSON 語意傳輸；
 * 拒絕值整份與任何深度之 Error（含輸入與成功值內者）之憑證（網址帳密、密碼類鍵、broker token）遮成 `***`（`DOMException` 之訊息亦同，其 `name`、`message`、`code` 照傳），其餘一般資料不遮；
 * 例外（`maskDiagErr` 之限制）：`code`、`cause`、`errors` 只在類別原型之存取器上，而 `name`、`message` 與自有屬性皆無可遮之內容時，該三者之值不受檢查（`cause`、`errors` 內之 Error 仍會遮），原樣傳送；拒絕值為自帶 `toJSON` 之一般物件而其回傳值內含 Error 者，檢查憑證時仍會呼叫該 Error 之 `toJSON`（結果不送出）。
 * broker token 以字串比對遮罩：長度未達 4 個字元（UTF-16 碼元）者不會被遮（過短之字串會命中一般文字），請使用足夠長之 token。
 *
 * `procFun` 監聽器同步拋錯時，其後之 `procFun` 監聽器不再呼叫，呼叫端收到以該拋出值為拒絕值之回覆；async 監聽器之拒絕亦同（惟其後之監聽器照呼叫）。拋錯或拒絕前 pm 已回覆者，以先前之回覆為準。
 * 拋出值另於本端以 `error` 事件交出（無 `error` 監聽者則以 `console.error` 輸出安全摘要）。監聽器勿回傳 `pm` 本身或其他共用之 Promise，否則其業務上之拒絕會被當成監聽器出錯而通報。
 *
 * 提供服務者之等待有終點：收到請求而沒有任何 `procFun` 監聽器者，立即回覆拒絕值 `'no procFun listener'`；有監聽器而逾本端之 `opt.timeout`（預設 300000 毫秒，`0` 不設上限）仍未以 `pm` 回覆者，回覆拒絕值 `'procFun timeout'` 並不再等待，
 * 其後才了結之 `pm` 不再回覆（監聽器內之工作不會被取消）。`clear()` 時仍在等待者不再等待，亦不回覆（由呼叫端逾時了結）。
 *
 * `procFun` 之事件物件恰為 `{ func, input, pm }`，不含呼叫者身分；`input` 內自報之身分（使用者名稱、clientId 等）任何能連線者皆可填寫，不可信，不得據以授權。
 *
 * 通訊協定：提供者只訂閱請求 topic `<serviceName>:<func>`；呼叫端不訂閱請求 topic，只訂閱自己之收件 topic `wpubsub/res/<clientId>`（首次調用時才訂閱），
 * 請求帶 `replyTo`（呼叫端之收件 topic），提供者驗證 `replyTo`（須為 `wpubsub/res/` 之下之單一層，非空且不含 `+`、`#`、`/`）後只回覆至該處；
 * `replyTo` 無效之請求不執行服務、不回覆，只於本端記錄固定詞彙 `invalid replyTo`（不含其值）。故呼叫端之間收不到彼此之請求與回應。
 * 提供者與呼叫端須為同一版本（不相容舊版之請求與回應）。`serviceName` 不得以 `wpubsub/` 開頭（保留給收件 topic）。
 * 信任邊界：上述隔離只對照本套件介面使用之用戶端；持 token 者仍可明確訂閱讀取任何 topic（含他人之收件 topic），需防持 token 者時須另行授權。
 *
 * `reqServiceFunc(serviceName, func, input, optReq = {})` 回傳 Promise，reject 值為服務端之拒絕值，或下列固定字串：
 * `'invalid serviceName: must be a non-empty string without + or #'`、`'invalid serviceName: must be a string not starting with wpubsub/'`、`'invalid func: must be a non-empty string without + or #'`、
 * `'invalid topic: must be a non-empty string without + or # of at most 65535 bytes'`、`'invalid topic: must be a well-formed string'`、`'invalid input: must be serializable to JSON'`、
 * `'invalid input: must make a packet of at most opt.maxMessageBytes bytes'`（請求之封包逾本端之 `opt.maxMessageBytes`；以上皆先於任何訂閱與發布）、
 * `'invalid result: must be serializable to JSON'`、`'invalid reason: must be serializable to JSON'`、
 * `'invalid result: must make a packet of at most opt.maxMessageBytes bytes'`、`'invalid reason: must make a packet of at most opt.maxMessageBytes bytes'`（以上由提供者回覆；末二者為回應之封包逾提供者之 `opt.maxMessageBytes`）、
 * `'no procFun listener'`、`'procFun timeout'`（以上兩者由提供者回覆，見上）、`'request timeout'`、`'client cleared'`、`'invalid response'`、`'connection lost'`；收件 topic 之訂閱或請求之發布失敗則 reject 該錯誤（訂閱失敗者不發布）。
 * `'invalid response'` 為有等待者之回應形狀不合法（`func` 非非空字串、`mode` 非 `output`，或 `output.state` 非 `success`／`error`；`mode:'input'` 之訊息會被忽略）。
 * `'connection lost'` 為斷線後重連而 broker 未保留本端之 session（未指定 clientId 者必然如此）時，斷線前已送出而仍在等待回應之請求：其回應可能已遺失，故不再等待；
 * 尚未送出之請求（含斷線期間才發出者，以及上線後隨即又斷線而未及送出者）不受影響，於再上線時送出一次。
 *
 * 請求預設 300000 毫秒逾時（可由建構 `opt.timeout` 或每次呼叫之 `optReq.timeout` 覆蓋，`0` 表不逾時）；
 * 逾時只代表呼叫端不再等待，**不取消**服務端之執行。
 * 請求一經拒絕（不論原因），尚未送出者不再送出，其後上線亦然；已送出而未獲 broker 確認即斷線者，重連後 broker 未保留本端之 session 時亦不再送出，
 * broker 保留 session（指定 clientId）時則仍會送達並執行，即使其間已逾時。故**拒絕不代表沒有執行**：重送非冪等之請求前須自行確認。
 * `clear()` 會使等待中請求 reject `'client cleared'`，其後之呼叫亦立即以同字串 reject（先於引數之檢查，不論是否已斷線）。
 *
 * `optReq`：`timeout`（本次呼叫之逾時毫秒數，無效者改用建構值）；`onTrace`（本次呼叫之觀察回調 `(e) => {}`，`e` 為凍結之事件物件 `{ type, ... }`，
 * 依序為 `start`、`timeout`（僅逾時者）、`settle`（`by` 為 `'timeout'` 即逾時，為 `'pm'` 即其他之了結，`ok` 為是否成功），`timeout` 為 `0` 時不呼叫；其拋錯與回傳之 rejection 皆忽略）；
 * `debug`、`funLog`（本次呼叫之無效值警告，同建構之同名選項）。
 *
 * @param {String} serviceName - 服務名稱, 不得以 wpubsub/ 開頭(否則拒絕建構)
 * @param {Array} funcs - 函數名稱陣列, 空陣列代表僅調用不提供服務(不訂閱任何請求topic; 首次調用時才訂閱自己之收件topic); 請求topic `<serviceName>:<func>` 之 UTF-8 逾 65535 位元組或格式不正確(含未配對之代理碼元)者不訂閱(其餘照常), 以 console.log 記錄固定詞彙 `subscribe topic catch` 與固定訊息 `invalid topic: ...`(不含主題)
 * @param {Object} [opt={}] - 設定選項, 於建構時各鍵讀取一次, 本類別與其內之WPubsubClient用同一份值(檢測規則見WPubsubClient之說明; opt.url、opt.port、opt.token、opt.clientId、opt.maxMessageBytes給了而無效或opt非一般物件即拒絕建構; opt.handleMessage不收, 給了即拒絕建構)
 * @param {String} [opt.url='mqtt://localhost'] - MQTT broker 連線 URL, <協定>://<主機>, 不得帶帳密、埠、路徑、查詢或錨點
 * @param {Number|String} [opt.port=8080] - Broker 連線 port
 * @param {String} [opt.token=''] - 連線時用來驗證的 Token(亦用於遮罩拒絕值內之憑證), 字串, UTF-8 至多 65535 位元組, 給了而非字串、超長或格式不正確即拒絕建構
 * @param {Number|String} [opt.timeout=300000] - 服務調用之預設逾時毫秒數, 亦為提供服務時等待 procFun 監聽器回覆之上限, 整數0~2147483647, 0代表不逾時, 無效者改用預設
 * @param {String} [opt.clientId] - 指定 Client ID(非空字串, 不得含 +、# 或 /, UTF-8 至多 65523 位元組), 收件topic為 wpubsub/res/<clientId>; 若未指定則自動產生(clean session, 見WPubsubClient)
 * @param {Number|String} [opt.timeReconnect=2000] - 斷線後重新連線的間隔時間（毫秒）
 * @param {Number|String} [opt.maxMessageBytes=104857600] - 單一發布(含請求與回應)之封包大小上限, 整數1~2147483647, 給了而無效即拒絕建構, 見WPubsubClient
 * @param {Boolean} [opt.debug=false] - 是否於一般之鍵改用預設時, 及有未宣告之選項鍵(如拼錯之鍵名)時輸出警告
 * @param {Function} [opt.funLog] - 警告輸出函數, 僅opt.debug為true時有作用, 未給則用console.warn
 * @throws {Error} serviceName以wpubsub/開頭, 或opt之檢測不通過(見WPubsubClient)
 * @throws {Error} 'invalid opt.handleMessage: must not be given to WPubsubClientComu' (opt.handleMessage給了, 含函數與讀取拋錯; 本類別以同一用戶端收發服務調用之請求與回應, 不收此鍵)
 * @returns {Object} - 傳回一個具有 `subscribe`、`unsubscribe`、`publish`、`reqServiceFunc`、`clear` 方法的事件物件
 * @example
 *
 * import WPubsubClientComu from './src/WPubsubClientComu.mjs'
 *
 * //服務端A, 提供service-for-A之calc-A
 * let wpcA = new WPubsubClientComu('service-for-A', ['calc-A'], {
 *     port: 8081,
 *     token: 'token-for-test',
 *     clientId: 'id-for-client-A',
 * })
 * wpcA.on('procFun', ({ func, input, pm }) => {
 *     if (func === 'calc-A') {
 *         let { p1, p2 } = input
 *         pm.resolve(`${p1}+${p2}=${p1 + p2}`)
 *     }
 * })
 *
 * //調用端B, 僅調用不提供服務
 * let wpcB = new WPubsubClientComu('service-for-B', [], {
 *     port: 8081,
 *     token: 'token-for-test',
 *     clientId: 'id-for-client-B',
 * })
 * let r = await wpcB.reqServiceFunc('service-for-A', 'calc-A', { p1: 1, p2: 2.5 })
 * console.log(r)
 * // => '1+2.5=3.5'
 *
 * await wpcA.clear()
 * await wpcB.clear()
 */
function WPubsubClientComu(serviceName, funcs, opt = {}) {

    //check serviceName
    if (!isestr(serviceName)) {
        serviceName = '[empty]' //允許不當service只當client調用
    }

    //serviceName不得以wpubsub/開頭: wpubsub/為收件topic之保留命名空間, 以其組出之請求topic可等於他人之收件topic(如clientId含:者), 提供者與僅調用者同規則, 先於連線
    if (serviceName.startsWith(prefixReserved)) {
        throw new Error(msgSvcReserved)
    }

    //check funcs
    if (!isearr(funcs)) {
        funcs = [] //允許不當service只當client調用
    }

    //topics, kpTopic
    let topics = []
    let kpTopic = {}
    each(funcs, (func) => {
        let topic = `${serviceName}:${func}`
        topics.push(topic)
        kpTopic[topic] = func
    })
    // console.log('topics', topics)
    // console.log('kpTopic', kpTopic)

    //waits, 等待中之請求: id → { job, settle(ok, v) }, settle為該請求之單一了結點(見reqServiceFunc)
    let waits = new Map()

    //bCleared
    let bCleared = false

    //rd, 本層之opt讀取: 全部宣告之鍵於此各讀一次(keys, 快照), 本層與WPubsubClient皆用同一份; opt本身給了而非一般物件即拋錯(同WPubsubClient)
    let rd = getOptReader('w-pubsub WPubsubClientComu', opt, { known: keysOptComu, keys: keysOptComu }).assertOpt()

    //handleMessage, 不收: 服務調用之請求與回應亦經同一用戶端收訊, 給了處理函數會使內部訊息經過它、且確認時點改變; 給了(含函數, 及讀取拋錯)即拒絕建構, 先於任何連線
    if (rd.status('handleMessage') !== 'absent') {
        throw new Error('invalid opt.handleMessage: must not be given to WPubsubClientComu')
    }

    //wpc, 只轉交WPubsubClient宣告之鍵: 未宣告之鍵已於上方提示, 不重複提示
    let wpc = new WPubsubClient(snapOptClient(rd))

    //inner, WPubsubClient之內部資訊(實際之clientId、等待上線、連線狀態與收訊之掛鉤), 不屬公開介面
    let inner = clientInner.get(wpc)

    //inboxTopic, 本端之收件topic: 呼叫端只訂閱此topic收回應、不訂閱請求topic, 故呼叫端之間收不到彼此之請求與回應
    let inboxTopic = `${prefixInbox}${inner.clientId}`

    //ensureInbox, 收件topic之訂閱: 首次調用時才訂閱並共用(只提供服務者不訂閱); 訂閱失敗即清除, 下次調用重試
    //重連後之重新訂閱由mqtt.js於broker未保留session時自動進行
    let pmInbox = null
    let ensureInbox = () => {
        if (pmInbox === null) {
            let pm = wpc.subscribe(inboxTopic, 2)
            pmInbox = pm
            pm.catch(() => {
                if (pmInbox === pm) {
                    pmInbox = null
                }
            })
        }
        return pmInbox
    }

    //onSessionNone, 重連而broker未保留session(sessionPresent為false): 斷線期間發至收件topic之回應已不會送達, 斷線前已交給mqtt.js之請求即reject 'connection lost'而不待逾時
    //尚未交出者(job.mid為null: 斷線期間才發出, 或上線被喚醒後隨即又斷線)不在其內, 於本次上線送出; broker保留session者(指定clientId)照常等待補收
    inner.onSessionNone = () => {
        for (let { job, settle } of waits.values()) {
            if (job.mid !== null) {
                settle(false, 'connection lost')
            }
        }
    }

    //tagProc, procFun派發之診斷label; reportProc, 監聽器出錯之本端通報(同用戶端之error事件契約)
    let tagProc = 'w-pubsub WPubsubClientComu'
    let reportProc = genReportListenerError(wpc, tagProc)

    //opt.timeout與opt.token(一般鍵無效改用預設, opt.debug時警告)
    let timeoutDefault = rd.int('timeout', 300000, { use: 'timer' }, 'an integer from 0 to 2147483647')
    let token = rd('token', '', isstr, 'a string', '\'\'')

    //secrets, 拒絕值遮罩所用之憑證(網址帳密另由maskDiagErr之內建樣式處理)
    let secrets = getDiagSecrets({ values: [token] })

    //pickErrBase, 錯誤之基本欄位(只取字串或有限數, 不含stack與其他可能不可序列化之屬性)
    let pickErrBase = (e) => {
        let o = {}
        let name = e.name
        if (typeof name === 'string') {
            o.name = name
        }
        let message = e.message
        if (typeof message === 'string') {
            o.message = message
        }
        let code = e.code
        if (typeof code === 'string' || (typeof code === 'number' && Number.isFinite(code))) {
            o.code = code
        }
        return o
    }

    //encodeOutput, 服務端之輸出編碼: 拒絕值整份遮罩; 不可序列化者回固定訊息(成功改回報失敗)
    let encodeOutput = (state, v, func) => {
        try {
            let m = state === 'error' ? maskDiagErr(v, secrets) : v
            return { state, msg: toWire(m, secrets) }
        }
        catch (err) {}
        console.log(`procInput output of func[${func}] is not serializable to JSON`)
        if (state === 'success') {
            return { state: 'error', msg: 'invalid result: must be serializable to JSON' }
        }
        try {
            let m = maskDiagErr(v, secrets)
            if (isRealError(m)) {
                return { state, msg: toWire(pickErrBase(m), secrets) }
            }
        }
        catch (err) {}
        return { state, msg: 'invalid reason: must be serializable to JSON' }
    }

    //sProcStop, 提供服務者等待中之中止用Promise, 供clear()了結: 等待上限之計時器(預設300秒)未清會使行程於clear()後多活
    let sProcStop = new Set()
    let STOP = {} //中止之標記(以物件識別, 不與使用端之回覆值相混)

    //waitProc, 等待procFun監聽器以pm回覆並組出輸出: 至多等待本端之opt.timeout(0不設上限), 逾時回固定訊息; clear()者回null(不回覆)
    //pm於逾時或clear()之後才了結者不再回覆, 其拒絕由race之處理者接住, 不成未處理之拒絕
    let waitProc = async(pm, func) => {

        //check, 已clear(監聽器內呼叫clear, 或clear後才輪到處理)者不等待
        if (bCleared) {
            pm.catch(() => {})
            return null
        }

        let pmStop = genPm()
        sProcStop.add(pmStop)
        let race = Promise.race([pm, pmStop])
        let bTimeout = false
        let onTrace = (e) => {
            if (e.type === 'timeout') {
                bTimeout = true
            }
        }
        try {
            let r = await (timeoutDefault > 0 ? pmTimeout(race, timeoutDefault, { onTrace }) : race)
            // console.log('r', r)
            return r === STOP ? null : encodeOutput('success', r, func)
        }
        catch (err) {
            return bTimeout ? { state: 'error', msg: msgProcTimeout } : encodeOutput('error', err, func)
        }
        finally {
            sProcStop.delete(pmStop)
        }
    }

    //procSubscribe
    let procSubscribe = async(topics) => {

        //check, 須以是否為陣列判定: 空陣列(僅調用不提供服務)不得包成[[]]而呼叫subscribe([])
        if (!Array.isArray(topics)) {
            topics = [topics]
        }

        await pmSeries(topics, async(topic) => {
            // console.log(`subscribe topic[${topic}]...`)

            //subscribe
            await wpc.subscribe(topic, 2)
                // .then((res) => {
                //     console.log(`subscribe topic[${topic}] then`, res)
                // })
                .catch((err) => {
                    //clear()後尚未訂閱完之topic(等待上線者於clear()當下被reject, 其後各topic亦立即reject)不記錄: 不再上線, 非訂閱失敗
                    if (bCleared) {
                        return
                    }
                    //超長與格式不正確之topic不帶入記錄(固定訊息不含值), 其err即subscribe之固定訊息
                    console.log(chkByteLen(topic) && chkWellFormed(topic) ? `subscribe topic[${topic}] catch` : `subscribe topic catch`, err)
                })
            // console.log(`subscribe topic[${topic}] done`)

        })
    }

    //訂閱topics
    procSubscribe(topics)
        .catch((err) => {
            console.log(err) //已於內部攔截, 預期不會觸發
        })

    //procInput
    let procInput = async(topic, message) => {
        // console.log('procInput...', topic, message)

        //check
        if (topics.indexOf(topic) < 0) {
            // console.log('kpTopicFun', kpTopicFun)
            // console.log('procInput', `topic[${topic}] is not in kpTopicFun`)
            return
        }

        //id
        let id = get(message, 'id', '')
        if (!isestr(id)) {
            throw new Error(`invalid id`)
        }

        //func
        let func = get(message, 'func', '')
        if (!isestr(func)) {
            throw new Error(`invalid func`)
        }

        //mode
        let mode = get(message, 'mode', '')
        if (mode !== 'input' && mode !== 'output') {
            throw new Error(`invalid mode`)
        }
        if (mode !== 'input') {
            return
        }

        //replyTo, 回應之目的: 須為收件命名空間之下之單一層(wpubsub/res/<clientId>, clientId合chkClientId: 非空、不含+、#、/、至多65523位元組; 且格式正確, 同WPubsubClient對opt.clientId之檢查),
        //故必為至多65535位元組之可發布topic; 無效即不執行服務亦不回覆, 拋固定詞彙由message處理端記錄(不回顯其值)
        let replyTo = get(message, 'replyTo', '')
        if (!isstr(replyTo) || !replyTo.startsWith(prefixInbox) || !chkClientId(replyTo.slice(prefixInbox.length)) || !chkWellFormed(replyTo)) {
            throw new Error(`invalid replyTo`)
        }

        //core, 交procFun監聽器處理, 回傳輸出{ state, msg }; clear()而不回覆者回傳null
        let core = async(topic, message) => {

            //func, 本服務之func名稱(由topic查得); 亦供記錄用, 不得以線上傳入之func寫入console
            let func = get(kpTopic, topic, '')
            // console.log('func', func)

            //inp
            let inp = get(message, 'input', null)
            // console.log('inp', inp)

            //pm
            let pm = genPm()

            //emit, 回覆型派發(wsemi evEmit, 規則帳本R-EVENT-05): 監聽器同步拋錯即中止其後之監聽器(避免對同一pm再回覆), 以該拋出值reject本次pm使遠端收到錯誤回覆;
            //回傳之Promise被reject(如async監聽器)亦以其拒絕值reject本次pm(已回覆者不受影響); 拋出值另於本端通報
            let bThrew = false
            let b = evEmit(wpc, 'procFun', [{ func, input: inp, pm }], {
                tag: tagProc,
                funSettle: (err) => {
                    bThrew = true
                    pm.reject(err)
                },
                funError: reportProc,
            }) //不能通過pm通知處理結束, 得要再調整

            //沒有任何監聽器: 無人會回覆pm, 立即回固定訊息(evEmit於沒有監聽器或監聽器同步拋錯時皆回傳false, 後者已呼叫funSettle)
            if (b === false && !bThrew) {
                return { state: 'error', msg: msgProcNone }
            }

            return waitProc(pm, func)
        }

        //output
        // console.log('procInput core...', topic, message)
        let output = await core(topic, message)
        // console.log('procInput core done', topic, message)

        //check, 等待中已clear者不回覆
        if (output === null) {
            return
        }

        //stmg
        let stmg = {
            func,
            id,
            mode: 'output',
            output,
        }

        //payload, 判定大小與送出用同一份; 回應之封包逾本端之opt.maxMessageBytes者無法發布: 改回固定訊息, 使呼叫端立即得知而不待逾時(固定訊息亦逾者不送出, 由下方記錄)
        let payload = encodeMsg(stmg)
        let msgBad = inner.errMsgSize(replyTo, payload, 2, output.state === 'success' ? 'result' : 'reason')
        if (msgBad) {
            stmg.output = { state: 'error', msg: msgBad }
            payload = encodeMsg(stmg)
            msgBad = inner.errMsgSize(replyTo, payload, 2)
        }

        //publish, 回應output至請求者之收件topic
        // console.log('procInput publish...', topic, stmg)
        await (msgBad ? Promise.reject(msgBad) : inner.deliver(replyTo, payload, 2))
            // .then((res) => {
            //     console.log(`procInput publish topic[${topic}] for output then`, res)
            // })
            .catch((err) => {
                console.log(`procInput publish topic[${topic}] for output catch`, err)
            })
        // console.log('procInput publish done', topic, stmg)

        // console.log('procInput done', topic, message)
    }

    //procOutput
    let procOutput = async(topic, message) => {

        //id
        let id = get(message, 'id', '')
        if (!isestr(id)) {
            throw new Error(`invalid id`)
        }

        //wait, 先以id查等待者
        let wait = waits.get(id)

        //mode
        let mode = get(message, 'mode', '')

        //有等待者: mode為input者為自己請求之回送(不得reject自己), 其餘一律了結(不console回應內容、不throw)
        if (wait !== undefined) {
            if (mode === 'input') {
                return
            }
            let { settle } = wait
            let func = get(message, 'func', '')
            let out = get(message, 'output', null)
            let state = get(out, 'state', '')
            if (!isestr(func) || mode !== 'output' || (state !== 'success' && state !== 'error')) {
                settle(false, 'invalid response')
                return
            }
            settle(state === 'success', get(out, 'msg', null))
            return
        }

        //無等待者: 維持現行處理(驗證後非output者忽略; 無效訊息拋出由message處理端記錄)
        //func
        let func = get(message, 'func', '')
        if (!isestr(func)) {
            throw new Error(`invalid func`)
        }

        //mode
        if (mode !== 'input' && mode !== 'output') {
            throw new Error(`invalid mode`)
        }

        // console.log('procOutput done', topic, message)
    }

    //處理message, 經內部掛鉤收訊而不監聽對外之message事件: 使用端移除監聽器者照常收請求與回應, 使用端自行派發之message事件不成為請求或回應
    inner.onMessage = ({ topic, message }) => {
        // console.log(`message`, topic, message)

        //setTimeout脫勾避免卡住mqtt處理其他事件
        setTimeout(() => {

            //收件topic上之訊息為回應, 只交procOutput; 其餘(請求topic)只交procInput
            if (topic === inboxTopic) {

                //procOutput
                procOutput(topic, message)
                    .catch((err) => {
                        console.log(err) //無效之回應由此記錄(固定詞彙)
                    })

            }
            else {

                //procInput
                procInput(topic, message)
                    .catch((err) => {
                        console.log(err) //無效之請求由此記錄(固定詞彙)
                    })

            }

        }, 1)

    }

    //reqServiceFunc(serviceName, func, input, optReq = {})
    //serviceName、func: 非空字串且不含 + 或 #; input: JSON可表示之值(Error會轉一般物件)
    //optReq.timeout: 本次呼叫之逾時毫秒數(覆蓋opt.timeout, 0不逾時); optReq.onTrace: (e)=>{}, e為凍結之{type, ...}
    //reject值: 固定字串(invalid serviceName / invalid func / invalid topic / invalid input / invalid result / invalid reason / no procFun listener / procFun timeout / request timeout / client cleared / invalid response / connection lost)、收件topic之訂閱或請求之發布失敗之錯誤, 或服務端之拒絕值(Error轉一般物件、遮憑證)
    let reqServiceFunc = async(serviceName, func, input, optReq = {}) => {
        // console.log('reqServiceFunc...', serviceName, func, input)

        //已clear, 先於引數之檢查與編碼: clear()之後之呼叫不論引數為何皆得同一結果
        if (bCleared) {
            return Promise.reject(msgCleared)
        }

        //必須參數, 先於任何副作用: serviceName、func與組出之topic
        if (!isestr(serviceName) || serviceName.indexOf('+') >= 0 || serviceName.indexOf('#') >= 0) {
            return Promise.reject('invalid serviceName: must be a non-empty string without + or #')
        }
        if (serviceName.startsWith(prefixReserved)) {
            return Promise.reject(msgSvcReserved) //同建構之規則: 以保留命名空間組出之請求topic可等於他人之收件topic
        }
        if (!isestr(func) || func.indexOf('+') >= 0 || func.indexOf('#') >= 0) {
            return Promise.reject('invalid func: must be a non-empty string without + or #')
        }
        let topic = `${serviceName}:${func}`
        if (!chkTopicPub(topic)) {
            return Promise.reject('invalid topic: must be a non-empty string without + or # of at most 65535 bytes')
        }
        if (!chkWellFormed(topic)) {
            return Promise.reject('invalid topic: must be a well-formed string')
        }

        //optReq, 每次呼叫之timeout覆蓋建構值; onTrace觀察回調
        let rdReq = getOptReader('w-pubsub WPubsubClientComu reqServiceFunc', optReq, { known: keysOptReq })
        let timeout = rdReq.int('timeout', timeoutDefault, { use: 'timer' }, 'an integer from 0 to 2147483647')
        let onTrace = rdReq('onTrace', null, isfun, 'a function', 'null')

        //input, 先編碼(不可序列化即於訂閱與發布前reject)
        let inp = null
        try {
            inp = toWire(input, secrets)
        }
        catch (err) {
            return Promise.reject('invalid input: must be serializable to JSON')
        }

        //讀取optReq或編碼input時(存取器、toJSON)已呼叫clear()者
        if (bCleared) {
            return Promise.reject(msgCleared)
        }

        //id
        let id = genID()

        //stmg, replyTo為本端之收件topic(提供者只回覆至此)
        let stmg = {
            func,
            id,
            mode: 'input',
            input: inp,
            replyTo: inboxTopic,
        }

        //payload, 判定大小與送出用同一份; 請求之封包逾本端之opt.maxMessageBytes者先於訂閱與發布reject
        let payload = encodeMsg(stmg)
        let msgBad = inner.errMsgSize(topic, payload, 2, 'input')
        if (msgBad) {
            return Promise.reject(msgBad)
        }

        //job, 本次請求與WPubsubClient共用之狀態(見clientInner)
        let job = { done: false, release: null, mid: null }

        //end, 了結之當下即同步標記(其後不再交給mqtt.js)、釋放等待上線之登記與計時器並移除等待者, 不待pmm之後續微任務; 不取消服務端執行, 不unsubscribe; 回傳是否由本次了結(先到者為準)
        let end = () => {
            if (job.done) {
                return false
            }
            job.done = true
            waits.delete(id)
            if (job.release !== null) {
                job.release()
            }
            return true
        }

        //settle, 本次請求之單一了結點(回應、connection lost、clear()、訂閱或發布失敗), 先到者為準; 逾時者由pmTimeout了結, 只經end標記(見trace)
        //pmm之處理者(pmTimeout內之競賽, 或timeout為0時之呼叫端)皆於本函式同一次同步執行內掛上(其間無await), 而reject最早來自send之catch或message事件(皆晚於此), 故無須另掛空catch
        let pmm = genPm()
        let settle = (ok, v) => {
            if (!end()) {
                return
            }
            if (ok) {
                pmm.resolve(v)
            }
            else {
                pmm.reject(v)
            }
        }

        //須於發布前登記: 服務端之回應可能先於publish之確認(QoS 2之PUBCOMP)到達(負載下或服務端即為自己時), 若待發布確認後才登記, 該回應會被視為無等待者而丟棄, 請求將永不返回
        waits.set(id, { job, settle })

        //send
        let send = async() => {
            //各請求自行等待上線後才訂閱共用之收件topic: 由訂閱自行等待者, 其登記與計時器無從隨請求之了結釋放
            await inner.waitOnline(job)
            if (job.done) {
                return
            }
            //先確保已訂閱本端之收件topic(SUBACK後才發布, 回應不致先於訂閱生效而遺失); 訂閱失敗即拋(不發布), 由send之catch了結等待者
            await ensureInbox()
            //其間已了結或離線者由deliver判定
            await inner.deliver(topic, payload, 2, job)
        }

        //timeout, 0代表不逾時(不包pmTimeout); 逾時者不了結pmm而由pmTimeout勝出(onTrace之settle事件之by為timeout), 其拒絕值改為固定字串
        let p = pmm
        if (timeout > 0) {
            let bTimeout = false
            let trace = (e) => {
                if (e.type === 'timeout') {
                    bTimeout = end() //先於使用端之onTrace
                }
                //回傳值交還wsemi: 使用端回調回傳之rejection由其忽略, 不致成為未處理之拒絕
                return onTrace ? onTrace(e) : undefined
            }
            p = pmTimeout(pmm, timeout, { onTrace: trace })
                .catch((err) => Promise.reject(bTimeout ? 'request timeout' : err))
        }

        //send
        send().catch((err) => {
            settle(false, err)
        })

        //等待請求返回結果
        return p
    }

    //clear, 先了結等待者(呼叫端之請求, 與提供服務者等待pm回覆者)再關閉client
    let clearOrigin = wpc.clear
    let clear = async() => {
        bCleared = true
        for (let { settle } of waits.values()) {
            settle(false, msgCleared)
        }
        for (let pmStop of sProcStop) {
            pmStop.resolve(STOP)
        }
        return clearOrigin()
    }

    //save
    wpc.reqServiceFunc = reqServiceFunc
    wpc.clear = clear

    return wpc
}


export default WPubsubClientComu
