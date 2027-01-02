import { Aedes } from 'aedes'
import aedesPersistenceLevel from 'aedes-persistence-level'
import net from 'net'
import path from 'path'
import { Level } from 'level'
import isestr from 'wsemi/src/isestr.mjs'
import iseobj from 'wsemi/src/iseobj.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import getDiag from 'wsemi/src/getDiag.mjs'
import chkValues from 'wsemi/src/chkValues.mjs'
import cstr from 'wsemi/src/cstr.mjs'
import evem from 'wsemi/src/evem.mjs'
import evEmit from 'wsemi/src/evEmit.mjs'
import chkWellFormed from './chkWellFormed.mjs'
import genStallGuard from './genStallGuard.mjs'
import guardSubs from './guardSubs.mjs'
import { decodeMsg } from './msgPayload.mjs'


//keysOpt, 本函數宣告之opt鍵(opt.debug為true時, 其餘之鍵以固定訊息提示)
let keysOpt = ['port', 'host', 'storage', 'tokens', 'maxSubscriptions', 'maxMessageBytes', 'stallTimeoutMs', 'debug', 'funLog']


//stallWarned, 沒有進度之連線被中斷之警告是否已輸出(每個行程一次)
let stallWarned = false


//maxPreAuthBytes, 通過驗證前每一連線可收取之位元組數上限(固定, 不設選項): 五個欄位(clientId、遺囑主題、遺囑內容、username、password)皆達65535位元組之CONNECT共327,699位元組, 不會誤拒合法之連線
let maxPreAuthBytes = 524288


//maxPreAuthReads, 通過驗證前每一連線可取得資料之次數上限(固定, 不設選項): 每次取得之資料各為一個Buffer, 以1位元組小段送出者每位元組占約540位元組記憶體, 只限位元組數不足以限制記憶體;
//上列最大之CONNECT以536位元組分段約612次, 不會誤拒
let maxPreAuthReads = 4096


//copyTokens, 逐元素檢測token白名單(須全為非空字串, 稀疏陣列之缺漏位置與存取器元素亦不合; 且須格式正確, 否則用戶端送來者恆對不上, 見chkWellFormed), 回傳檢測當下之副本; 不合者拋固定訊息(只帶索引, 不帶值)
function copyTokens(tokens) {
    let r = chkValues(tokens, 'S1', 'opt.tokens')
    if (!r.ok) {
        throw new Error(r.msg)
    }
    let i = r.vs.findIndex((v) => !chkWellFormed(v))
    if (i >= 0) {
        throw new Error(`invalid opt.tokens[${i}]: must be a well-formed string`)
    }
    return r.vs
}


//errWillTopic, 遺囑主題之判定(CONNECT端與清理端共用): 可發布回傳'', 否則回傳原因(固定字串, 不帶主題)
//判準與aedes對一般PUBLISH者相同(lib/utils.js validateTopicName: 空字串、含#、含+、超過broker.maxTopicLevels層; aedes不匯出該判定); 非字串者(僅storage內之紀錄可能)亦屬無效
function errWillTopic(topic, maxTopicLevels) {
    if (!isestr(topic) || topic.includes('#') || topic.includes('+')) {
        return 'topic is not a valid topic name'
    }
    if (topic.split('/').length > maxTopicLevels) {
        return 'topic has too many levels'
    }
    return ''
}


/**
 * 建立一個支援 Token 驗證與 LevelDB 持久化儲存的 MQTT Server
 *
 * 建構為同步, 內部非同步啟動 aedes broker(須Node.js 22.19以上); 埠於建構時即開始監聽, 連線待broker就緒才處理.
 * broker啟動失敗(如storage被他處占用)以'broker-error'事件通知; clear()依序關閉broker, server與LevelDB: 一步失敗仍執行其後各步(埠與資料庫照常釋放), 最後以第一個錯誤reject; 並行與重複呼叫共用同一次收尾、得同一結果.
 * 監聽尚未開始(opt.host之位址解析未完成)時呼叫clear()者, 待監聽開始或失敗後才關閉, 完成後該埠必已釋放; 呼叫clear()之後不再派發'server-listen'.
 * 'publish'事件之引數依序為clientId、topic、message、qos; 非本套件格式之訊息(他種MQTT用戶端所發布, 如非JSON之文字、二進位資料)message為'', 另以最後一個引數raw交出訊息內容位元組之副本(Uint8Array), 本套件格式者無此引數; 內容恰為'{}'者視為本套件格式.
 * 訂閱時讀取保留訊息失敗(資料庫於讀取中被關閉、紀錄無法解碼等)亦以'broker-error'事件通知(拋出值為原錯誤), 該次訂閱之保留訊息中止送達, 訂閱本身照常生效.
 * 刪除舊遺囑(連線時、正常斷線時等)失敗亦以'broker-error'事件通知(拋出值為原錯誤), 連線與斷線照常進行; 連線時帶新遺囑者, 新遺囑以同一clientId寫入而覆寫舊紀錄, 其餘情形(連線未帶遺囑、正常斷線)未刪除之舊紀錄留在storage.
 * 遺囑須可發布: 主題須為合法主題名(非空字串、不含'#'與'+')、至多100層且通過發布授權(不得以'$SYS/'開頭); 不合者連線以CONNACK returnCode 5(Not authorized)拒絕, 並以'broker-error'通知.
 * storage內已有之上述發不出之遺囑, 於遺囑清理時移除並以'broker-error'通知(訊息固定, 不帶遺囑內容); 移除失敗者只以'broker-error'交出原錯誤, 紀錄保留, 之後各輪清理再移除; 清理中發布失敗者以'broker-error'交出原錯誤, 紀錄保留到下一輪再發布.
 * broker只接受MQTT 3.1.1(與3.1)之連線, MQTT 5之連線以CONNACK returnCode 1(Unacceptable protocol version)拒絕.
 * 每一連線可訂閱之相異topic filter數上限為opt.maxSubscriptions(預設1000, 0為不限); 超過者該filter之SUBACK回128(用戶端之subscribe()以Error reject), 同一次訂閱之其餘filter照常生效,
 * 'subscribe'事件之subscriptions含被拒者(qos為128). 已持久化之訂閱於重連還原時不受上限限制.
 * 用戶端送來之單一封包大小上限為opt.maxMessageBytes(預設104857600), 以MQTT封包之線上大小(固定標頭加其後全部)計: 恰等於上限者照收, 多1位元組即中斷該連線(MQTT 3.1.1無「訊息過大」之回覆), 不派發該訊息,
 * 並以'client-error'通知(訊息為'packet too large'; 連線封包因尚無clientId而不通知). 此上限適用於每一種封包, 含帶token之連線封包(CONNECT): 須大於token與clientId(及遺囑)所占之大小, 否則全部用戶端皆連不上. 伺服端送出者不受此限.
 * 被中斷之用戶端於重連後會重送尚未確認之QoS 1、2訊息, 超過上限之訊息因而使連線反覆中斷, 直到該用戶端clear(): 上限須大於用戶端會送出之最大訊息; 本套件之用戶端以其同名選項(預設相同)於送出前即拒絕, 改動本選項者用戶端須一併改為相同之值.
 * 通過驗證前, 每一連線至多收取524288位元組(固定): 超過即中斷該連線, 不回覆任何封包, 亦不進行驗證.
 * 待送給用戶端之資料連續opt.stallTimeoutMs毫秒(預設20000)沒有任何進度之連線會被中斷, 並以'client-error'通知(訊息為'drain timeout'); 有進度者不論送多久皆不中斷.
 * 用戶端自行重連; 指定clientId者, 尚未確認之QoS 1、2訊息於重連後補收.
 * 每一來源之連線數不設上限, 由部署端(防火牆、反向代理)限制.
 *
 * 未給opt.tokens(或為空陣列)者允許所有連線, 並於開始監聽前固定輸出一次警告(不受opt.debug控制): opt.funLog為函數者以(標籤, { fn, reason: 'noAuthenticate' })交給它, 否則console.warn.
 *
 * 事件監聽器(server-listen, server-error, broker-error, client-in, client-out, client-error, subscribe, publish)彼此隔離: 一個監聽器同步拋錯或其回傳之Promise被reject(如async監聽器), 其餘監聽器照呼叫, 伺服端照常運作.
 * 有'error'監聽者時, 拋出值以{ fun: 'listener', name, msg, args }交給它; 否則只以console.error輸出安全摘要{ errType, errCode }(不含訊息).
 *
 * opt須為一般物件(原型為Object.prototype或null), 只讀其自有屬性.
 * 各鍵(監聽埠opt.port、監聽位址opt.host、寫入目標opt.storage、安全相關opt.tokens、opt.maxSubscriptions、opt.maxMessageBytes與opt.stallTimeoutMs)給了而無效, 或opt本身非一般物件, 建構即同步拋出Error, 先於開啟資料庫與監聽.
 * 'server-listen'事件之內容為{ port, address }, address為實際之監聽位址(net.Server之address(): { address, family, port }).
 *
 * @param {Object} [opt={}] - 設定參數物件
 * @param {Number|String} [opt.port=8080] - 要監聽的 TCP 連接埠, 整數1~65535(可為數字字串), 給了而無效即拒絕建構
 * @param {String} [opt.host] - 監聽位址(如'127.0.0.1'只接受本機連線), 非空字串, 給了而無效即拒絕建構; 未給(undefined、null)則監聽全部介面; 位址不存在於本機時以'server-error'事件通知
 * @param {String} [opt.storage='./_db'] - 持久化資料儲存目錄 (LevelDB 路徑), 非空字串且不含NUL字元, 給了而無效即拒絕建構; 相對路徑以建構當下之工作目錄定為絕對路徑, 其後切換工作目錄不影響
 * @param {Array} [opt.tokens=[]] - 可接受的連線 token 列表(非空字串之陣列)；未給或空陣列則允許所有連線(啟動時固定輸出一次警告)；給了而非非空字串之陣列(如字串、['']、[undefined])或其元素格式不正確(含未配對之代理碼元)即拒絕建構；白名單與是否驗證於建構時定案, 其後改寫該陣列不影響
 * @param {Number|String} [opt.maxSubscriptions=1000] - 每一連線可訂閱之相異topic filter數上限, 非負整數(可為數字字串), 0為不限, 給了而無效即拒絕建構; WPubsubClientComu之每一連線訂閱數為funcs之數目加1(收件topic)
 * @param {Number|String} [opt.maxMessageBytes=104857600] - 用戶端送來之單一MQTT封包大小上限(位元組, 含固定標頭), 整數1~2147483647(可為數字字串), 給了而無效即拒絕建構; 亦適用於帶token之連線封包, 須大於token與clientId所占之大小
 * @param {Number|String} [opt.stallTimeoutMs=20000] - 待送給用戶端之資料沒有任何進度之時限(毫秒), 整數1~2147483647(可為數字字串), 給了而無效即拒絕建構; 連續達此時限沒有進度之連線會被中斷, 有進度者不中斷; 連線速度低於約每秒32KB者宜加大
 * @param {Boolean} [opt.debug=false] - 是否提示未宣告之選項鍵(如拼錯之鍵名), 每個鍵每行程提示一次; 連線因opt.stallTimeoutMs被中斷時亦提示, 每行程一次
 * @param {Function} [opt.funLog] - 提示與啟動警告之輸出函數 `(msg, info) => {}`, 未給則用console.warn; 其拋錯不影響啟動
 * @throws {Error} opt本身非一般物件、opt.port、opt.host、opt.storage、opt.tokens、opt.maxSubscriptions、opt.maxMessageBytes或opt.stallTimeoutMs給了而無效
 * @returns {Object} - 傳回一個具有 `clear` 方法的事件物件(以 `on()` 監聽上列事件), `clear()` 依序關閉broker、server與LevelDB並回傳Promise(重複呼叫回傳同一個)
 * @example
 *
 * import w from 'wsemi'
 * import WPubsubServer from './src/WPubsubServer.mjs'
 *
 * let test = () => {
 *     let pm = w.genPm()
 *
 *     let ms = []
 *
 *     let opt = {
 *         port: 8080,
 *         storage: './_db',
 *         tokens: ['token-for-test'],
 *     }
 *     let wps = new WPubsubServer(opt)
 *     wps.on('server-listen', (msg) => {
 *         console.log('server-listen', msg)
 *         ms.push({ 'server-listen': msg })
 *     })
 *     wps.on('client-in', (clientId) => {
 *         console.log('client-in', clientId)
 *         ms.push({ 'client-in': clientId })
 *     })
 *     wps.on('client-out', (clientId) => {
 *         console.log('client-out', clientId)
 *         ms.push({ 'client-out': clientId })
 *     })
 *     wps.on('subscribe', (clientId, subscriptions) => {
 *         console.log('subscribe', clientId, subscriptions)
 *         ms.push({ 'subscribe': clientId, 'subscriptions': JSON.stringify(subscriptions) })
 *     })
 *     wps.on('publish', (clientId, topic, payload, qos) => {
 *         console.log('publish', clientId, topic, payload, qos)
 *         ms.push({ 'publish': clientId, topic, 'payload': payload, qos })
 *     })
 *     wps.on('server-error', (err) => {
 *         console.log('server-error', err)
 *     })
 *     wps.on('broker-error', (err) => {
 *         console.log('broker-error', err)
 *     })
 *     wps.on('client-error', (clientId, err) => {
 *         console.log('client-error', clientId, err)
 *     })
 *
 *     setTimeout(async () => {
 *         await wps.clear()
 *         console.log('ms', ms)
 *         pm.resolve(ms)
 *     }, 6000)
 *
 *     return pm
 * }
 * await test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 * // => ms [
 * //   { 'server-listen': { port: 8080, address: { address: '::', family: 'IPv6', port: 8080 } } },
 * //   { 'client-in': 'id-for-client' },
 * //   {
 * //     subscribe: 'id-for-client',
 * //     subscriptions: '[{"topic":"task","qos":2}]'
 * //   },
 * //   { publish: 'id-for-client', topic: 'task', payload: 'result', qos: 2 },
 * //   { 'client-out': 'id-for-client' }
 * // ]
 *
 */
function WPubsubServer(opt = {}) {

    //tag, 選項讀取與診斷之標籤
    let tag = 'w-pubsub WPubsubServer'

    //rd, opt之讀取(opt須為一般物件、只讀自有屬性且每鍵只取一次), 全部檢測先於任何副作用(開啟資料庫、監聽)
    //各鍵皆決定服務開在何處、寫入何處或誰可連線, 以嚴格讀取, 給了而無效即拋錯拒絕建構
    let rd = getOptReader(tag, opt, { known: keysOpt })

    //port, 監聽埠, 給了而無效即拒絕建構(改用預設會使服務開在另一埠)
    let port = rd.strictInt('port', 8080, { use: 'port' }, 'an integer from 1 to 65535')

    //host, 監聽位址, 給了而非非空字串即拒絕建構(改用預設會使服務開在全部介面); 未給則監聽全部介面
    let host = rd.strict('host', '', isestr, 'a non-empty string')

    //storage, 寫入目標, 給了而非非空字串或含NUL字元即拒絕建構(改用預設會使持久化資料靜默寫往他處)
    //level於建構之後才開庫, 故檢測後即轉為絕對路徑(abs; 預設值不轉換, 由此處先轉), 其後只用該值(建構後呼叫端切換工作目錄不影響)
    let storage = rd.strictPath('storage', path.resolve('./_db'), { abs: true }) //LevelDB路徑

    //tokens, 安全相關: 空陣列代表不驗證、全部放行, 故給了而非「非空字串之陣列」即拒絕建構, 不得改用預設
    //可用的合法 Token 列表取檢測當下之副本, 是否驗證與查詢皆只用此副本(建構後呼叫端改寫其陣列不影響)
    let stTokens = new Set(copyTokens(rd.strict('tokens', [], Array.isArray, 'an array of non-empty strings')))

    //maxSubscriptions, 每一連線可訂閱之相異topic filter數上限(aedes之同名選項, 0為不限), 超過者該filter之SUBACK回128, 同一封包內其餘照常;
    //aedes預設0(不限), 單一連線可用大量filter耗盡記憶體與持久化空間(GHSA-7rcr-g932-x8pv), 本套件預設1000. 安全相關, 給了而非非負整數即拒絕建構
    let maxSubscriptions = rd.strictInt('maxSubscriptions', 1000, { min: 0 }, 'a non-negative integer')

    //maxMessageBytes, 用戶端送來之單一封包大小上限(aedes之maximumPacketSize, 以線上大小計, 於固定標頭解出宣告長度時即判定, 不待收完); 安全相關, 給了而無效即拒絕建構
    let maxMessageBytes = rd.strictInt('maxMessageBytes', 104857600, { min: 1, max: 2147483647 }, 'an integer from 1 to 2147483647')

    //stallTimeoutMs, 待送之資料沒有進度之時限(毫秒), 給了而無效即拒絕建構; 沒有「不檢查」之值
    let stallTimeoutMs = rd.strictInt('stallTimeoutMs', 20000, { min: 1, max: 2147483647 }, 'an integer from 1 to 2147483647')

    //diag, 提示之出口: opt.funLog為函數者交給它, 否則console.warn; funLog拋錯或回傳被reject皆不影響啟動
    let diag = getDiag({ funLog: rd.read('funLog') }, { safeKeys: ['fn', 'reason'] })

    //ev
    let ev = evem()

    //emit, 對外事件一律由此派發(wsemi evEmit): 逐一呼叫監聽器, 一個監聽器同步拋錯或其回傳之Promise被reject, 不影響其後之監聽器與broker、server之處理;
    //伺服端無error事件之契約, 出錯之通報用evEmit之預設(有error監聽者則emit('error', {fun:'listener', name, msg, args}), 否則診斷出口)
    let emit = (name, ...args) => {
        evEmit(ev, name, args, { tag })
    }

    //db
    let db = new Level(storage)

    //persistenceInstance
    let persistenceInstance = aedesPersistenceLevel(db)

    //持久session以重疊之過濾式訂閱者, 補正其訂閱索引
    guardSubs(persistenceInstance)

    //保留訊息之串流掛錯誤監聽: aedes以stream.pipe()取用(lib/handlers/subscribe.js)而不監聽來源之error, 讀取失敗(clear()關閉資料庫時仍在讀、紀錄無法解碼等)
    //即成uncaughtException使行程結束. 有監聽後該次訂閱之保留訊息中止送達, 訂閱本身照常, 錯誤以'broker-error'交出. createRetainedStream一併處理(aedes 2.2.1只用Combi)
    for (let name of ['createRetainedStream', 'createRetainedStreamCombi']) {
        let create = persistenceInstance[name].bind(persistenceInstance)
        persistenceInstance[name] = (...args) => {
            let stream = create(...args)
            stream.on('error', (err) => {
                emit('broker-error', err)
            })
            return stream
        }
    }

    //wsSwept, 清理端已判授權通過而交給aedes之遺囑; kpKeep, 其中發布失敗而須保留紀錄者(鍵為clientId與brokerId, aedes於回呼成功後緊接以此呼叫delWill)
    let wsSwept = new WeakSet()
    let kpKeep = new Set()
    let keyWill = (id, brokerId) => JSON.stringify([id, brokerId])

    //delWill之拒絕接手: aedes於每個CONNECT以delWill(client).finally(...)刪舊遺囑(lib/handlers/connect.js storeWill)而無catch, 讀取失敗(clear()關閉資料庫時連線仍在建立、
    //該clientId之遺囑紀錄無法解碼等)即成unhandledRejection使行程結束. 於此接住, 以'broker-error'交出並回傳undefined(與「無舊遺囑」同; aedes各呼叫處皆不取用回傳值), 連線照常進行
    let delWill = persistenceInstance.delWill.bind(persistenceInstance)
    persistenceInstance.delWill = async (...args) => {
        try {
            if (kpKeep.delete(keyWill(args[0].id, args[0].brokerId))) {
                return
            }
            return await delWill(...args)
        }
        catch (err) {
            emit('broker-error', err)
        }
    }

    //passWill, 遺囑是否通過發布授權(與aedes發布遺囑所用之同一authorizePublish); 回呼給err或拋錯皆為不通過
    let passWill = (broker, client, will) => new Promise((resolve) => {
        try {
            broker.authorizePublish(client, will, (err) => resolve(!err))
        }
        catch (err) {
            resolve(false)
        }
    })

    //sweepWills, 遺囑清理(伺服端非正常結束所遺留之紀錄)之讀取: aedes對發不出者(主題無效、超過層數上限、授權不通過)靜默移除(aedes.js _clearWills), 使用端無從得知;
    //故於此先判定, 移除並以'broker-error'回報(訊息固定, 不帶遺囑內容), 不交給aedes
    let sweepWills = async function*(broker, wills) {
        for await (let will of wills) {
            let reason = errWillTopic(will.topic, broker.maxTopicLevels)
            if (!reason && !await passWill(broker, broker.clients[will.clientId] || null, will)) {
                reason = 'publish is not authorized'
            }
            if (reason) {
                //以未包裝之delWill移除(包裝版吞錯, 分不出成敗): 失敗者紀錄仍在, 只交出原錯誤而不回報已移除, 下一輪清理再讀到、再移除
                try {
                    await delWill({ id: will.clientId, brokerId: will.brokerId })
                }
                catch (err) {
                    emit('broker-error', err)
                    continue
                }
                emit('broker-error', new Error(`will message dropped: ${reason}`))
                continue
            }
            wsSwept.add(will)
            yield will
        }
    }

    //guardWillSweep, 包裝broker實例與持久化之遺囑清理路徑, 須於broker建立後呼叫
    let guardWillSweep = (broker) => {

        //streamWill: 只由aedes之_clearWills以for await取用, 故回傳非同步產生器即可
        let streamWill = persistenceInstance.streamWill.bind(persistenceInstance)
        persistenceInstance.streamWill = (brokers) => sweepWills(broker, streamWill(brokers))

        //authorizePublish: 清理端已判過者直接放行, 每筆只授權一次(改寫封包之授權不重複改寫, 兩次判定不一致亦不致拒絕)
        let authorizePublish = broker.authorizePublish
        broker.authorizePublish = function(client, packet, callback) {
            if (wsSwept.has(packet)) {
                return callback(null)
            }
            return authorizePublish.call(this, client, packet, callback)
        }

        //publish: 清理中發布失敗(保留訊息寫入失敗、資料庫已關閉等)者aedes只試一次即移除紀錄; 於此接住, 以'broker-error'交出原錯誤, 並保留紀錄供下一輪
        let publish = broker.publish
        broker.publish = function(...args) {
            let [will, callback] = args //清理端之呼叫形式為publish(will, callback)
            if (!wsSwept.has(will)) {
                return publish.apply(this, args)
            }
            let fail = (err) => {
                kpKeep.add(keyWill(will.clientId, will.brokerId))
                emit('broker-error', err)
                callback()
            }
            try {
                return publish.call(this, will, (err) => (err ? fail(err) : callback()))
            }
            catch (err) {
                fail(err)
            }
        }

    }

    //guardPreAuth, 通過驗證前之收取量上限: aedes以conn.read()取資料, 於此以socket累計收到之位元組數與取得資料之次數判定, 超過即中斷(不回覆封包), 該段資料不交給aedes解析
    let guardPreAuth = (socket) => {
        let read = socket.read
        let n = 0
        let refuse = () => {
            socket.destroy()
            return null
        }
        socket.read = function(...args) {
            if (socket.bytesRead > maxPreAuthBytes) {
                return refuse()
            }
            let b = read.apply(this, args)
            if (b !== null) {
                n++
            }
            return n > maxPreAuthReads ? refuse() : b
        }
    }

    //releasePreAuth, 通過驗證後解除(移除實例上之包裝, 還原為原型之read), 其後之大小由maxMessageBytes限制
    let releasePreAuth = (socket) => {
        delete socket.read
    }

    //wmWillReason, 遺囑主題不合者之原因(client -> 固定字串), 由takeBadWill記下、acceptConnect取用
    let wmWillReason = new WeakMap()

    //takeBadWill, 遺囑主題無效或超過層數上限者, 記下原因並自CONNECT封包移除該遺囑; 須於preConnect呼叫: aedes於preConnect之後、authenticate之前自行檢查遺囑主題,
    //不合者不回CONNACK即斷線(MQTT 3.x), 移除後才走得到authenticate, 由acceptConnect以returnCode 5拒絕(token錯誤者先得4); 連線既必被拒絕, 移除之遺囑不會被存入或發布
    let takeBadWill = (client, packet) => {
        if (!packet.will) {
            return
        }
        let reason = errWillTopic(packet.will.topic, client.broker.maxTopicLevels)
        if (reason) {
            wmWillReason.set(client, `will ${reason}`)
            packet.will = undefined
        }
    }

    //acceptConnect, token通過後之放行: 遺囑之主題無效、超過層數上限(takeBadWill已判定)或發布授權不通過者以CONNACK returnCode 5拒絕連線, 使該紀錄不寫入storage;
    //client._will為本次CONNECT之遺囑(aedes於authenticate前設定, lib/handlers/connect.js init), 以副本做授權判定, 授權改寫封包者不改到寫入之紀錄
    let acceptConnect = async (client, callback) => {
        let reason = wmWillReason.get(client)
        let will = client._will
        if (will && !await passWill(client.broker, client, { ...will })) {
            reason = 'publish of the will message is not authorized'
        }
        if (reason) {
            let err = new Error(`connection refused: ${reason}`)
            err.returnCode = 5 // MQTT 3.1.1: "Connection Refused: not authorized"
            emit('broker-error', err)
            return callback(err, false)
        }
        releasePreAuth(client.conn)
        return callback(null, true)
    }

    //authenticate
    let authenticate = (client, username, password, callback) => {
        // console.log('authenticate', client.id, username, password)
        // console.log('client.id', client.id)
        // console.log('username', username)
        // console.log('password', password)

        //check
        if (stTokens.size === 0) {
            return acceptConnect(client, callback)
        }

        //check
        if (!isestr(username)) {
            let err = new Error('missing token')
            err.returnCode = 4 // MQTT 3.1.1: "Connection Refused: bad username or password"
            return callback(err, false)
        }

        //token
        let token = cstr(username)

        //check
        if (stTokens.has(token)) {
            // console.log('client conn', `token[${token}]`, `client.id[${client.id}]`)
            return acceptConnect(client, callback)
        }

        //err
        let err = new Error('invalid token')
        err.returnCode = 4
        // console.log('client deny', `token[${token}]`, `client.id[${client.id}]`)
        return callback(err, false)
    }

    //protectDedupe, 緩解aedes之派發去重缺陷(規則帳本R-BROKER-05; 2.2.1之lib/client.js dedupe仍在):
    //aedes以「已派發之最高brokerCounter」去重, 但brokerCounter於broker.publish起點指派, 其後才經持久化寫入(非同步)派發, 且QoS1之PUBACK先於發布;
    //同一發布者連續發布時, 前一則之寫入較慢而被後一則超車, 派發時其計數較小而被視為重複, 靜默丟棄(遺失).
    //改為以「已派發之計數集合」精確去重: 只丟棄真正重複者(同一訊息經重疊訂閱多次派發), 不丟棄計數較小而尚未派發者;
    //超出視窗(dedupeWindow)者不記錄, 寧可重複不遺失. 順序仍不保證(MQTT規範僅要求同一主題與QoS之送達順序, aedes於持久化寫入較慢時不維持, 見帳本).
    //須於連線最前(preConnect)掛接: aedes於registerClient之前即還原持久化訂閱, 其派發函數於訂閱建立時即被取用
    let dedupeWindow = 4096
    let wsProtected = new WeakSet()
    let protectDedupe = (client) => {
        if (wsProtected.has(client) || !client.duplicates) {
            return
        }
        wsProtected.add(client)

        let kpSeen = Object.create(null) //brokerId -> { max, set }

        //訂閱之派發一律經deliverQoS(降為QoS 0者由其內部轉deliver0, 沿用此處所調整之水位)
        let deliverQoS = client.deliverQoS
        client.deliverQoS = (packet, cb) => {

            //無brokerId者(如保留訊息)aedes不去重
            let brokerId = packet && packet.brokerId
            if (!brokerId) {
                return deliverQoS(packet, cb)
            }

            //seen
            let counter = packet.brokerCounter
            let st = kpSeen[brokerId]
            if (!st) {
                st = { max: 0, set: new Set() }
                kpSeen[brokerId] = st
            }
            let dup = st.set.has(counter)
            if (!dup) {
                st.set.add(counter)
                if (counter > st.max) {
                    st.max = counter
                }
                if (st.set.size > dedupeWindow * 2) {
                    for (let c of st.set) {
                        if (c <= st.max - dedupeWindow) {
                            st.set.delete(c)
                        }
                    }
                }
            }

            //調整aedes內建之最高水位, 使其放行未派發者(水位設為counter-1)並丟棄真正重複者(水位設為counter), 其餘處置仍由aedes執行
            client.duplicates[brokerId] = dup ? counter : counter - 1

            return deliverQoS(packet, cb)
        }
    }

    //preConnect
    let preConnect = (client, packet, callback) => {
        protectDedupe(client)
        //CONNECT已收齊, 於驗證完成前不再讀取(驗證通過後由aedes續讀): 不等CONNACK即接著送訊息之用戶端, 其後之資料不得計入通過驗證前之上限;
        //aedes自身於開始驗證時才停讀, 解出CONNECT至該時之間仍會讀入
        client.pause()
        takeBadWill(client, packet)
        //MQTT 5: 本broker只提供MQTT 3.1.1(與3.1); aedes 2.x起接受v5, 而持久化層不保留v5之屬性, 本套件之用戶端亦只用3.1.1.
        //aedes於preConnect拒絕即不回CONNACK地斷線, 於authenticate拒絕只得Not authorized(135); 改寫版本號使aedes以
        //「不支援之協定版本」(CONNACK returnCode 1, 與aedes 1.x相同)拒絕之
        if (packet.protocolVersion === 5) {
            packet.protocolVersion = 6
        }
        callback(null, true)
    }

    //broker, 於start內建立
    let broker = null

    //start, aedes須await Aedes.createBroker建立broker(持久化setup為async), 故broker啟動流程為非同步, 對外仍維持同步建構
    let start = async () => {

        //broker
        broker = await Aedes.createBroker({
            persistence: persistenceInstance,
            authenticate,
            preConnect,
            maxSubscriptions,
            maximumPacketSize: maxMessageBytes,
            drainTimeout: 0, //aedes自第一次未排空起計至全部排空, 送得慢而有進度者亦會逾時, 故關閉而改由stall判定
        })

        //遺囑清理之守門
        guardWillSweep(broker)

        //客戶端連線
        broker.on('client', (client) => {
            // console.log('client in', `client.id[${client.id}]`)
            emit('client-in', client.id)

            //error
            client.on('error', (err) => {
                // console.error(`Client error [${client.id}]:`, err)
                emit('client-error', client.id, err)
            })

        })

        //客戶端訂閱
        broker.on('subscribe', (subscriptions, client) => {
            if (iseobj(client)) {
                // console.log('client subscribe', `client.id[${client.id}]`, `topics[${subscriptions.map(s => s.topic).join(', ')}]`)
                emit('subscribe', client.id, subscriptions)
            }
        })

        //客戶端發佈訊息
        broker.on('publish', (packet, client) => {
            if (iseobj(client)) {
                // console.log('client publish', `client.id[${client.id}]`, `topic[${packet.topic}]`, `qos[${packet.qos}]`, packet.payload.toString())
                //raw, 非本套件格式者才有, 加於最後一個引數; 其為副本, 監聽器改寫不影響送往訂閱者之內容
                let { message, raw } = decodeMsg(packet.payload)
                emit('publish', client.id, packet.topic, message, packet.qos, ...(raw === undefined ? [] : [raw]))
            }
        })

        //客戶端斷線
        broker.on('clientDisconnect', (client) => {
            // console.log('client out', `client.id[${client.id}]`)
            emit('client-out', client.id)
        })

        //error
        broker.on('error', (err) => {
            // console.error('Broker error:', err)
            emit('broker-error', err) // 也可以轉發出去
        })

    }

    //pmStart, 啟動失敗(如持久化資料庫無法開啟)時以broker-error通知, 不使未捕捉之拒絕發生
    let pmStart = start()
        .catch((err) => {
            emit('broker-error', err)
        })

    //pmClear, clear()之收尾(進行中或已了結), 未呼叫clear()為null
    let pmClear = null

    //sSocket, 開啟中之連線, 供broker關閉失敗時中斷(broker未能關閉其連線者, server.close()會一直等待連線結束)
    let sSocket = new Set()

    //stall, 各連線之送出進度檢查
    let stall = genStallGuard(stallTimeoutMs)

    //cutStalled, 中斷待送之資料逾時限沒有進度之連線, 由aedes之client交出錯誤('client-error'); 提示為固定詞彙, 不含用戶端之識別與訊息內容
    let cutStalled = (socket) => {
        if (rd.debug && !stallWarned) {
            stallWarned = true
            diag(`[${tag}] a connection is closed, no data could be sent to it within opt.stallTimeoutMs`, { fn: tag, reason: 'stallTimeoutMs' }, undefined, 'warn')
        }
        socket.destroy(new Error('drain timeout'))
    }

    //server, 與0.x相同於建構時立即監聽, 連線先暫停至broker就緒才交給broker.handle, 使server-listen後即可連線, 不會因broker啟動中而被拒絕
    let server = net.createServer({ pauseOnConnect: true }, (socket) => {
        sSocket.add(socket)
        socket.once('close', () => {
            sSocket.delete(socket)
        })
        pmStart.then(() => {
            if (broker && !broker.closed) {
                guardPreAuth(socket)
                stall.watch(socket, () => cutStalled(socket))
                broker.handle(socket)
            }
            else {
                socket.destroy() //broker啟動失敗或已關閉
            }
        }, () => {
            socket.destroy() //啟動流程本身被reject(防線): 不得使連線停在暫停狀態
        })
    })

    //error
    server.on('error', (err) => {
        // console.error('Server error:', err)
        emit('server-error', err) // 也可以轉發出去
    })

    //pmListen, 監聽已開始或已失敗(埠被占用、位址解析失敗等)即了結: 有給host者監聽前須先解析位址, 其間呼叫clear()者須待其有結果才關得到
    let pmListen = new Promise((resolve) => {
        server.once('listening', resolve)
        server.once('error', resolve)
    })

    //未給tokens(或為空陣列)者任何能連線者皆可使用: 全部檢測通過後、開始監聽前固定提示一次, 不受opt.debug控制
    if (stTokens.size === 0) {
        diag(`[${tag}] no verification is set, anyone who can connect can use this service; set opt.tokens to require it`, { fn: tag, reason: 'noAuthenticate' }, undefined, 'warn')
    }

    //listen, 有給host者只在該位址監聽; server-listen另帶實際之監聽位址; 已呼叫clear()者不派發(隨即關閉)
    let onListen = () => {
        // console.log(`Server started and listening on port ${port}`)
        if (pmClear !== null) {
            return
        }
        emit('server-listen', { port, address: server.address() })
    }
    if (host) {
        server.listen(port, host, onListen)
    }
    else {
        server.listen(port, onListen)
    }

    //closeBroker, 失敗者中斷仍開啟之連線, 使其後之closeServer得以完成
    let closeBroker = () => {
        return new Promise((resolve, reject) => {
            if (!broker) {
                return resolve()
            }
            broker.close((err) => {
                if (err) {
                    return reject(err)
                }
                resolve()
            })
        })
            .catch((err) => {
                for (let socket of sSocket) {
                    socket.destroy()
                }
                throw err
            })
    }

    //closeServer, 未監聽(監聽失敗)者無須關閉
    let closeServer = () => {
        return new Promise((resolve, reject) => {
            if (!server.listening) {
                return resolve()
            }
            server.close((err) => {
                if (err) {
                    return reject(err)
                }
                resolve()
            })
        })
    }

    //closeDb, aedes之broker.close不會關閉持久化資料庫, 須自行關閉才能釋放LevelDB鎖供同路徑重啟
    let closeDb = async () => {
        await db.close()
    }

    //closeAll, 依序關閉; 一步失敗仍執行其後各步(否則埠與LevelDB鎖不釋放, 同路徑同埠無法再啟動), 最後以第一個錯誤拒絕
    let closeAll = async () => {
        await pmStart //等待啟動流程結束, 避免啟動中呼叫clear而殘留broker或埠
        await pmListen
        let errs = []
        for (let close of [closeBroker, closeServer, closeDb]) {
            try {
                await close()
            }
            catch (err) {
                errs.push(err)
            }
        }
        stall.stop()
        if (errs.length > 0) {
            throw errs[0]
        }
    }

    //clear, 並行與重複呼叫共用同一次收尾
    let clear = () => {
        if (pmClear === null) {
            pmClear = closeAll()
        }
        return pmClear
    }

    //save
    ev.clear = clear

    return ev
}


export default WPubsubServer
