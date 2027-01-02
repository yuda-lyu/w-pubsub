import mqtt from 'mqtt'
// import mqtt from 'mqtt/build/index.js' //nodejs執行時真正入口, 為package.json內main, 但因路徑與自動補.js導致錯誤無法使用
// import mqtt from '../node_modules/mqtt/build/index.js' //nodejs執行時真正入口, 為package.json內main, 因新版import模組無法識別.js會再另外補.js, 以及相對路徑無法識別問題, 故須改用此格式import
import isestr from 'wsemi/src/isestr.mjs'
import isstr from 'wsemi/src/isstr.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import evem from 'wsemi/src/evem.mjs'
import evEmit from 'wsemi/src/evEmit.mjs'
import genID from 'wsemi/src/genID.mjs'
import genPm from 'wsemi/src/genPm.mjs'
import chkTopicPub from './chkTopicPub.mjs'
import chkByteLen from './chkByteLen.mjs'
import chkWellFormed from './chkWellFormed.mjs'
import chkClientId from './chkClientId.mjs'
import clientInner, { keysOptClient } from './clientInner.mjs'
import { encodeMsg, decodeMsg } from './msgPayload.mjs'
import genReportListenerError from './genReportListenerError.mjs'


//protocolsUrl, 本套件支援之連線協定: mqtt.js於Node可建立者(mqtt, tcp為TCP; mqtts, ssl, tls為TLS; ws, wss為WebSocket; 瀏覽器版mqtt.js只有WebSocket, mqtt與tcp走ws, mqtts走wss)
//其餘協定mqtt.js不報錯而靜默改用其他協定(Node為明文mqtt), 故不收
let protocolsUrl = ['mqtt', 'mqtts', 'tcp', 'ssl', 'tls', 'ws', 'wss']


//chkUrl, 連線目標須恰為<協定>://<主機>(主機為名稱、IPv4或[IPv6]): 埠由opt.port指定, 憑證由opt.token指定
//本套件以`${url}:${port}`組連線字串, url夾帶路徑、查詢、錨點或尾端斜線會使opt.port失效(改連url內之埠或預設埠)或改變clientId, 夾帶埠則兩埠衝突, 帶帳密會覆蓋opt.token
//訊息為固定詞彙, 不回顯url(可能含帳密)
function chkUrl(url) {
    let m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([\s\S]*)$/.exec(url)
    if (m) {
        let [, protocol, authority, rest] = m
        if (!protocolsUrl.includes(protocol.toLowerCase())) {
            throw new Error(`invalid opt.url: must use one of the protocols ${protocolsUrl.join(', ')}`)
        }
        if (authority.includes('@')) {
            throw new Error('invalid opt.url: must not contain user info (use opt.token)')
        }
        if (rest === '' && /^(\[[0-9A-Fa-f:.]+\]|[\p{L}\p{M}\p{N}_.-]+)$/u.test(authority)) {
            return
        }
    }
    throw new Error('invalid opt.url: must be <protocol>://<host> without port, path, query or hash (use opt.port)')
}


//snapTopic, subscribe與unsubscribe之topic引數(字串、字串陣列、或subscribe之{主題:{qos}}物件)取呼叫當下之副本:
//陣列複製其項, 一般物件(isPlainObj)複製其自有可列舉屬性且各主題之選項物件(值為一般物件者)亦各複製一層, 其餘(字串與非一般物件)原樣回傳以保留型別供檢查(errTopicSub, errTopicUnsub)判定;
//主題清單(陣列之項、物件之鍵)與各主題之選項固定, 等待上線期間呼叫端增刪或改寫不影響, 檢查之主題與選項即送出之主題與選項
//以Object.fromEntries建立副本(定義自有屬性, 鍵為__proto__亦不改動副本之原型)
function snapTopic(topic) {
    if (Array.isArray(topic)) {
        return topic.slice()
    }
    if (isPlainObj(topic)) {
        return Object.fromEntries(Object.entries(topic).map(([k, v]) => [k, isPlainObj(v) ? { ...v } : v]))
    }
    return topic
}


//errTopicEach, 任一主題(字串本身、陣列各項、物件各鍵)不通過chk即回固定訊息(陣列帶索引, 不含主題), 否則回空字串; 非字串者不屬本檢查(交由mqtt.js)
function errTopicEach(topic, chk, must) {
    let isBad = (t) => typeof t === 'string' && !chk(t)
    let msg = (name) => `invalid ${name}: must be ${must}`
    if (Array.isArray(topic)) {
        let i = topic.findIndex(isBad)
        return i < 0 ? '' : msg(`topic[${i}]`)
    }
    let ts = topic !== null && typeof topic === 'object' ? Object.keys(topic) : [topic]
    return ts.some(isBad) ? msg('topic') : ''
}


//errTopicStr, 主題之字串內容: 先查逾65535位元組者(mqtt.js無法編碼, 見chkByteLen), 再查格式不正確者(送出之主題與原值不同, 見chkWellFormed)
function errTopicStr(topic) {
    return errTopicEach(topic, chkByteLen, 'a string of at most 65535 bytes') || errTopicEach(topic, chkWellFormed, 'a well-formed string')
}


//getPubSize, PUBLISH封包之線上大小(位元組, 含固定標頭; MQTT 3.1.1), 算法同伺服器端判定opt.maxMessageBytes所用者:
//1位元組類型 + 剩餘長度欄(每7位元1位元組) + 剩餘長度(主題長度欄2 + 主題 + QoS 1/2之封包識別碼2 + payload)
//payload為encodeMsg所得之位元組, 即送出者
function getPubSize(topic, payload, qos) {
    let n = 2 + new TextEncoder().encode(topic).length + (qos > 0 ? 2 : 0) + payload.length
    let nLen = 1
    for (let r = n; r >= 128; r = Math.floor(r / 128)) {
        nLen++
    }
    return 1 + nLen + n
}


//errTopicUnsub, unsubscribe之topic引數須為非空字串, 或非空字串之陣列, 否則回固定訊息(陣列之項帶索引, 不含引數之值), 合格者回空字串; 先於errTopicStr檢查
//mqtt.js之unsubscribe只收字串與字串陣列(不收subscribe之{主題:{qos}}物件形式): 物件、數字、布林、bigint、symbol、包裝字串、類陣列物件、Date、Map與空字串(含陣列之空字串項)
//使mqtt.js產生空或無效之取消清單, mqtt-packet銷毀連線(該呼叫reject Connection closed, 隨後重連), null、undefined與陣列之非字串項則以原生TypeError reject, 故不交給mqtt.js
//topic為snapTopic之副本; 陣列之空洞(該索引無值)與非字串項同為無效項; 空陣列不在此檢查(mqtt.js以Error reject, 不送出, 連線不中斷)
function errTopicUnsub(topic) {
    if (isstr(topic)) {
        return isestr(topic) ? '' : 'invalid topic: must be a non-empty string'
    }
    if (!Array.isArray(topic)) {
        return 'invalid topic: must be a string or an array of strings'
    }
    for (let i = 0; i < topic.length; i++) {
        if (!isestr(topic[i])) {
            return `invalid topic[${i}]: must be a non-empty string`
        }
    }
    return ''
}


//isQos, QoS須為數字0、1或2(mqtt.js對其他數字不報錯而靜默以0訂閱, 對非數字則產生無效封包而銷毀連線)
function isQos(v) {
    return v === 0 || v === 1 || v === 2
}


//errTopicSub, subscribe之topic引數須為非空字串、非空字串之陣列, 或{主題:{qos}}之一般物件(isPlainObj; 鍵為非空字串, 值為一般物件且其qos為0、1或2), 否則回固定訊息(陣列之項帶索引, 不含引數之值), 合格者回空字串; 先於errTopicStr檢查
//各主題選項之其餘鍵(nl, rap, rh等)不檢查
//mqtt.js對空字串、包裝字串、陣列之空字串項與包裝字串項、物件之空鍵、值非一般物件(含{}、數字、字串、布林、陣列、函數)或qos非數字之選項、類陣列物件產生無效之訂閱清單, mqtt-packet銷毀連線(該呼叫reject Connection closed,
//且訂閱清單已記入mqtt.js之重訂清單, 每次重連都再送出而反覆斷線), null、undefined與陣列之非字串項則以原生TypeError reject, 數字、布林、Date、Map等以Error reject, 故不交給mqtt.js
//topic為snapTopic之副本; 陣列之空洞(該索引無值)與非字串項同為無效項; 空陣列與空物件{}不在此檢查(mqtt.js以Error reject, 不送出, 連線不中斷)
function errTopicSub(topic) {
    if (isstr(topic)) {
        return isestr(topic) ? '' : 'invalid topic: must be a non-empty string'
    }
    if (Array.isArray(topic)) {
        for (let i = 0; i < topic.length; i++) {
            if (!isestr(topic[i])) {
                return `invalid topic[${i}]: must be a non-empty string`
            }
        }
        return ''
    }
    if (isPlainObj(topic)) {
        for (let [k, v] of Object.entries(topic)) {
            if (!isestr(k)) {
                return 'invalid topic: must be a non-empty string'
            }
            if (!isPlainObj(v) || !isQos(v.qos)) {
                return 'invalid topic: must be an object whose values are objects with qos 0, 1 or 2'
            }
        }
        return ''
    }
    return 'invalid topic: must be a string, an array of strings or a { topic: { qos } } object'
}


//errSubQos, subscribe之第2引數qos須為0、1或2, 否則回固定訊息, 合格者回空字串; 於errTopicSub與errTopicStr之後檢查
//只用於字串與字串陣列形式(物件形式以各主題之qos為準, mqtt.js不使用第2引數, 故不檢查)
function errSubQos(topic, qos) {
    if (isPlainObj(topic) || isQos(qos)) {
        return ''
    }
    return 'invalid qos: must be one of 0, 1, 2'
}


/**
 * 建立一個 MQTT 客戶端，支援持久連線、Token 驗證、自動重連、訂閱與發佈功能
 *
 * `subscribe`、`unsubscribe`、`publish` 於尚未上線（含斷線重連期間）呼叫時會等待上線：已上線則立即執行，否則於 `connect` 事件發生當下繼續（事件驅動，無輪詢延遲）；
 * 最久等待 201 秒，仍未上線則 reject 固定字串 `'exceeded attemptNum'`；`clear()` 後不再上線，故 `clear()` 當下仍在等待者，與 `clear()` 之後才呼叫而當時尚未上線者，皆立即 reject 同一字串（不再等到逾時，亦不使行程多活）；`clear()` 之後才呼叫而連線尚未關閉（仍為上線狀態）者，立即 reject 固定字串 `'client cleared'`。`clear()` 之後之呼叫一律先判定此點，不論引數是否有效。讀取引數或序列化 msg 時（存取器、`toJSON` 內）呼叫 `clear()` 者，該次不論是否上線，亦不論引數是否有效、msg 是否超過大小上限，皆 reject `'client cleared'`、不送出。
 *
 * `publish` 之 topic 須為非空字串、不含萬用字元 `+` 或 `#`、UTF-8 長度不超過 65535 位元組，無效即於等待上線前 reject 固定字串
 * `'invalid topic: must be a non-empty string without + or # of at most 65535 bytes'`（mqtt.js 不檢查發布 topic，broker 拒收後會無限重送並使 `clear()` 永不返回）。
 * `publish` 之第 3 引數 `qos` 須為 0、1 或 2（未給或 `undefined` 為 2；與 `subscribe` 之 `qos` 同一判定），其餘於等待上線前 reject 固定字串 `'invalid qos: must be one of 0, 1, 2'`，不送出、連線不中斷，訊息不含引數之值
 * （mqtt.js 對 3、-1、1.5、`true`、`{}`、函數、字串 `'x'` 與 `'3'` 等以原生 TypeError reject；對 `null`、`''`、`NaN`、`false`、`0n` 以 QoS 0 送出，對 `'1'`、`'2'`、`[1]`、`[2]`、`new Number(1)`、`1n` 等以該 QoS 送出，皆靜默 resolve；`'0'`、`[0]`、`new Number(0)` 亦 resolve，但封包畸形而未送達，其後同一連線之下一封包會被 broker 誤讀而斷線）；檢查依序為 topic、`qos`，其後才處理 msg。
 * `publish` 之 msg 於呼叫當下即序列化為 JSON（先於等待上線）：其後改寫 msg 不影響送出之內容；不可序列化者（循環參考、BigInt 等）立即 reject 其原生錯誤。
 * 封包之線上大小（含固定標頭；主題與內容以 UTF-8 計）超過 `opt.maxMessageBytes` 者，不送出、連線不中斷，立即 reject 固定字串 `'invalid msg: must make a packet of at most opt.maxMessageBytes bytes'`。
 *
 * 寫入 MQTT 字串欄位者（`publish`、`subscribe`、`unsubscribe` 之主題，`opt.token`，`opt.clientId`）須為格式正確之字串，即不含未配對之代理碼元（同 `String.prototype.isWellFormed`；含之者於傳輸時會被改寫，對方收到之值不同）：
 * 主題不合者於等待上線前 reject 固定字串 `'invalid topic: must be a well-formed string'`（陣列帶索引：`'invalid topic[1]: ...'`），次於上述之型別與超長檢查；`opt.token`、`opt.clientId` 不合者拒絕建構。msg 之內容不受此限（以 JSON 跳脫傳送，往返不變）。
 *
 * `subscribe`、`unsubscribe` 之 topic（字串、字串陣列；`subscribe` 另可為 `{ 主題: { qos } }` 物件）任一主題之 UTF-8 長度超過 65535 位元組時，整批不送出，於等待上線前 reject 固定字串
 * `'invalid topic: must be a string of at most 65535 bytes'`（陣列帶索引：`'invalid topic[1]: ...'`），不含主題本身。主題清單（陣列之項、物件之鍵）與各主題之選項（物件之值）取呼叫當下之副本，其後增刪或改寫不影響送出之內容。
 *
 * `subscribe` 之 topic 只收非空字串、非空字串之陣列，或 `{ 主題: { qos } }` 之一般物件（鍵為非空字串，值為一般物件且其 `qos` 為 0、1 或 2；其餘選項鍵不檢查）；
 * 第 2 引數 `qos` 須為 0、1 或 2（未給為 2；只用於字串與字串陣列形式，物件形式以各主題之 `qos` 為準而不檢查此引數）。mqtt.js 對其餘引數不報錯：多數產生無效之訂閱封包而使連線被銷毀並反覆重連，`qos` 為 3、-1、1.5、NaN 者則靜默以 QoS 0 訂閱，故於等待上線前即 reject 固定字串、整批不送出、連線不中斷，訊息不含引數之值：
 * topic 非字串、陣列與一般物件者（數字、布林、bigint、symbol、函數、包裝字串、`Date`、`Map`、`Set`、類別實例、`null`、`undefined`）reject
 * `'invalid topic: must be a string, an array of strings or a { topic: { qos } } object'`；空字串或物件之空鍵 reject `'invalid topic: must be a non-empty string'`；
 * 陣列之項非非空字串（含空洞）reject `'invalid topic[1]: must be a non-empty string'`（帶索引）；物件之值非一般物件（`null`、`undefined`、原始值、陣列、函數）或其 `qos` 非 0、1、2（含未給）reject
 * `'invalid topic: must be an object whose values are objects with qos 0, 1 or 2'`；`qos` 引數無效 reject `'invalid qos: must be one of 0, 1, 2'`。檢查依序為型別與選項、超長、`qos` 引數；
 * 空陣列與空物件 `{}` 維持由 mqtt.js 以 Error reject（不送出、連線不中斷；尚未上線時先等待上線，萬用字元位置不合之主題如 `a#b` 亦由 mqtt.js 判定）。
 *
 * `unsubscribe` 之 topic 只收非空字串或非空字串之陣列（mqtt.js 之取消訂閱不收 `subscribe` 之 `{ 主題: { qos } }` 物件形式，給了會使連線被中斷）：
 * 非字串且非陣列者（物件、數字、布林、bigint、symbol、函數、包裝字串、類陣列物件、`Date`、`Map`、`null`、`undefined`）reject 固定字串
 * `'invalid topic: must be a string or an array of strings'`；空字串 reject `'invalid topic: must be a non-empty string'`；
 * 陣列之項非非空字串（含空洞）reject `'invalid topic[1]: must be a non-empty string'`（帶索引）；皆於等待上線前 reject、不送出、連線不中斷，訊息不含引數之值。
 * 檢查先於上述之超長檢查；空陣列維持由 mqtt.js 以 Error reject（不送出、連線不中斷）。
 *
 * 收到之訊息以 `message` 事件交出 `{ topic, message }`，`message` 為發布之值。非本套件格式之訊息（他種 MQTT 用戶端所發布，如非 JSON 之文字、二進位資料）`message` 為 `''`，另帶 `raw`：訊息內容位元組之副本（`Uint8Array`，要文字者以 `new TextDecoder().decode(raw)` 取得）；
 * 本套件格式者不帶 `raw`。內容恰為 `{}` 者與發布 `undefined` 所得者相同，視為本套件格式（`message` 為 `''`，不帶 `raw`）。
 *
 * 本套件之運作（等待上線、處理函數、服務調用、`clear()`）不依賴此事件物件上之監聽器：使用端移除監聽器（含 `removeAllListeners()`）或自行派發同名事件，只影響使用端自己之監聽器。
 *
 * 事件監聽器（`connect`、`reconnect`、`message`、`error`、`offline`、`close`、`end`）彼此隔離：一個監聽器同步拋錯或其回傳之 Promise 被 reject（如 async 監聽器），其餘監聽器照呼叫，
 * 收訊、重連與 `clear()` 照常。連線未獲接受即中斷者（對端接受連線後隨即關閉、WebSocket 握手被反向代理拒絕、伺服端未回應即斷線等），於每一段連不上之期間以 `error` 事件通知一次固定訊息
 * `'connection is closed before it is accepted, will reconnect'`，先於該次之 `close` 事件，其後照常重連；已有其他錯誤者不另通知。除 `error` 外之事件，拋出值原樣以 `error` 事件交給 `error` 監聽者；沒有 `error` 監聽者，或拋錯者即 `error` 監聽器時，只以 `console.error` 輸出安全摘要 `{ errType, errCode }`（不含訊息）。
 *
 * opt須為一般物件(原型為Object.prototype或null), 只讀其自有屬性; 一般之鍵給了而無效即改用預設(opt.debug為true時另輸出警告, 不含傳入之值).
 * 連線目標(opt.url, opt.port)、憑證(opt.token, 含超過65535位元組者)與身分(opt.clientId)給了而無效, 或opt本身非一般物件, 建構即同步拋出Error, 先於任何連線.
 *
 * Session: 指定 `opt.clientId` 者以持久 session 連線（clean 為 false：斷線期間之 QoS 1/2 訊息於同 clientId 重連後補收，結束後 broker 保留其訂閱）；
 * 未指定者自動產生 clientId 並以 clean session 連線（重連時不續用舊 session：斷線期間發布之訊息不補收，結束後 broker 不保留其訂閱與排隊）。
 *
 * 處理函數（`opt.handleMessage`，須搭配 `opt.clientId`）：給了即改為「處理函數了結且成功後才向 broker 確認」（QoS 1 之 PUBACK、QoS 2 之 PUBCOMP；QoS 0 無確認），未給者收到即確認。
 * 每收到一則訊息以 `{ topic, message }`（與同一則 `message` 事件之值相同，非本套件格式者亦帶 `raw`，兩者各得一份位元組，就地改寫互不影響；`message` 事件先派發）呼叫一次；同步回傳非 thenable 或 thenable 兌現為成功。
 * 同一連線上依序處理：處理函數未了結前，其後收到之任何封包（含本端發布、訂閱之確認）皆不處理，故勿在其中等待同一用戶端之 `publish`（QoS 1/2）、`subscribe`、`unsubscribe`。
 * 同步拋錯或 thenable 被拒絕為失敗：拋出值原樣交給 `error` 監聽者（無則經診斷出口）；QoS 1/2 不確認，待同一連線上其後已送達之訊息處理完才斷線（連續 200 毫秒沒有下一次呼叫；持續收訊時，於失敗後滿 `max(1000, 5 × timeReconnect)` 毫秒時正在執行之呼叫了結時）、依 `timeReconnect` 重連，broker 重送本則（QoS 0 只通報）。
 * 處理中連線已結束者（斷線、broker 重啟、keepalive 逾時），重連後本則再次呼叫處理函數（前一次呼叫可能尚未了結），故處理函數須冪等；前一次呼叫其後成功者，僅於同一則正在新連線上再次處理時確認之，其餘不送確認而由重送之呼叫確認。
 * 處理函數執行中 broker 之任何封包（含 keepalive 之 PINGRESP）皆不處理（keepalive 預設 60 秒）：單次呼叫逾約 30 秒即可能被判逾時而斷線（至遲約 90 秒），排在其前之訊息累計處理逾約 30 秒者亦同；重連後重送（不遺失，部分呼叫重複），故每次呼叫宜遠短於 30 秒。
 * `clear()` 不等待處理中之處理函數；本則不確認（下次以同 `clientId` 連線時重送），其後收到之訊息不派發、不呼叫處理函數。
 * QoS 2 之限制：PUBREC 於收到時即送出，訊息只存在本行程記憶體，行程結束（含 `clear()` 後建立新用戶端）即遺失；需跨行程不遺失者，訂閱時指定 `qos` 1。
 *
 * `clear()` 結束用戶端並停止重連（於 `offline`、`reconnect` 監聽器內呼叫亦然）：已連線者先送完在途之 QoS 1/2 發布才結束；未連線（斷線中、連線建立中）或等候期間斷線者直接結束，
 * 尚未了結之 `publish` 以固定字串 `'client cleared'` reject。
 *
 * @param {Object} [opt={}] - 設定選項
 * @param {String} [opt.url='mqtt://localhost'] - MQTT broker 連線 URL, 須恰為<協定>://<主機>(主機為名稱、IPv4或[IPv6]), 協定限 mqtt、mqtts、tcp、ssl、tls、ws、wss(瀏覽器端實際以WebSocket連線: mqtts、ssl、tls、wss加密, 其餘不加密), 不得帶帳密、埠、路徑、查詢或錨點; 給了而無效即拒絕建構
 * @param {Number|String} [opt.port=8080] - Broker 連線 port, 整數1~65535(可為數字字串), 給了而無效即拒絕建構
 * @param {String} [opt.token=''] - 連線時用來驗證的 Token, 字串(空字串代表不帶憑證), UTF-8 至多 65535 位元組(MQTT 字串欄位長度上限), 給了而非字串、超長或格式不正確即拒絕建構(訊息固定, 不含 token)
 * @param {String} [opt.clientId] - 指定 Client ID(非空字串, 不得含 +、# 或 /, UTF-8 至多 65523 位元組, 格式須正確), 給了而無效即拒絕建構; 未給(undefined、null)則自動產生(cl- 開頭)並以 clean session 連線
 * @param {Number|String} [opt.timeReconnect=2000] - 斷線後重新連線的間隔時間（毫秒）, 整數1~2147483647, 無效者改用預設 2000
 * @param {Number|String} [opt.maxMessageBytes=104857600] - 單一發布之封包大小上限(線上大小, 含固定標頭), 整數1~2147483647, 給了而無效即拒絕建構; 超過者該次發布 reject 固定字串; 與伺服器端之同名選項取相同之值(大於伺服器端者, 超過其上限之發布仍會使伺服器端中斷連線)
 * @param {Boolean} [opt.debug=false] - 是否於一般之鍵改用預設時, 及有未宣告之選項鍵(如拼錯之鍵名)時輸出警告
 * @param {Function} [opt.funLog] - 警告輸出函數, 僅opt.debug為true時有作用, 未給則用console.warn
 * @param {Function} [opt.handleMessage] - 訊息之處理函數 `({ topic, message }) => any`（可為 async）, 了結且成功後才向 broker 確認; 須搭配opt.clientId; 給了而無效即拒絕建構; 未給(undefined、null)則收到即確認
 * @throws {Error} opt本身非一般物件、opt.url、opt.port、opt.token、opt.clientId或opt.maxMessageBytes給了而無效
 * @throws {Error} 'invalid opt.handleMessage: must be a function' (opt.handleMessage給了而非函數, 或讀取拋錯)
 * @throws {Error} 'invalid opt.handleMessage: must be used with opt.clientId' (給了opt.handleMessage而未給opt.clientId)
 * @returns {Object} - 傳回一個具有 `subscribe`、`unsubscribe`、`publish`、`clear` 方法的事件物件
 * @example
 *
 * import w from 'wsemi'
 * import WPubsubClient from './src/WPubsubClient.mjs'
 * // import WPubsubClient from './dist/w-pubsub-client.umd.js'
 * // import WPubsubClient from './dist/w-pubsub-client.wk.umd.js'
 *
 * let test = async () => {
 *     let pm = w.genPm()
 *
 *     let ms = []
 *
 *     let clientId = 'id-for-client'
 *
 *     let opt = {
 *         port: 8080,
 *         token: 'token-for-test',
 *         clientId,
 *     }
 *     let wpc = new WPubsubClient(opt)
 *     // console.log('wpc', wpc)
 *
 *     let topic = 'task'
 *
 *     wpc.on('connect', () => {
 *         console.log('connect')
 *         ms.push({ clientId: `connect` })
 *     })
 *     wpc.on('reconnect', () => {
 *         console.log('reconnect')
 *     })
 *     wpc.on('offline', () => {
 *         console.log('offline')
 *     })
 *     wpc.on('message', ({ topic, message }) => {
 *         console.log(`message`, topic, message)
 *         ms.push({ clientId: `receive topic[${topic}], message[${message}]` })
 *     })
 *     wpc.on('close', () => {
 *         console.log('close')
 *         ms.push({ clientId: `close` })
 *     })
 *     wpc.on('end', () => {
 *         console.log('end')
 *     })
 *     wpc.on('error', (err) => {
 *         console.log('error', err)
 *     })
 *
 *     await wpc.subscribe(topic, 2)
 *         .then((res) => {
 *             console.log('subscribe then', res)
 *             ms.push({ clientId: `subscribe`, subscriptions: JSON.stringify(res) })
 *         })
 *         .catch((err) => {
 *             console.log('subscribe catch', err)
 *         })
 *
 *     await wpc.publish(topic, 'result', 2)
 *         .then((res) => {
 *             console.log('publish then', res)
 *             ms.push({ clientId: `publish`, res })
 *         })
 *         .catch((err) => {
 *             console.log('publish catch', err)
 *         })
 *
 *     setTimeout(async() => {
 *         await wpc.clear()
 *         try { //使用worker版時要另外呼叫terminate中止
 *             wpc.terminate()
 *         }
 *         catch (err) {}
 *         console.log('ms', ms)
 *         pm.resolve(ms)
 *     }, 5000)
 *
 *     return pm
 * }
 * await test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 * // => ms [
 * //   { clientId: 'connect' },
 * //   {
 * //     clientId: 'subscribe',
 * //     subscriptions: '[{"topic":"task","qos":2}]'
 * //   },
 * //   { clientId: 'publish', res: 'done' },
 * //   { clientId: 'receive topic[task]' },
 * //   { clientId: 'close' }
 * // ]
 *
 */
function WPubsubClient(opt = {}) {

    //rd, opt之讀取(opt須為一般物件、只讀自有屬性且每鍵只取一次), 全部檢測先於任何副作用(連線)
    //一般之鍵給了而無效即改用預設; 連線目標(url, port)與憑證(token)以嚴格讀取, 給了而無效即拋錯拒絕建構
    let rd = getOptReader('w-pubsub WPubsubClient', opt, { known: keysOptClient })

    //url, 連線目標, 給了而無效即拒絕建構(改用預設會使憑證與訊息靜默送往localhost)
    let url = rd.strict('url', 'mqtt://localhost', isestr, 'a non-empty string')
    chkUrl(url)

    //port, 連線目標, 給了而無效即拒絕建構(改用預設會使憑證與訊息送往另一埠)
    let port = rd.strictInt('port', 8080, { use: 'port' }, 'an integer from 1 to 65535')

    //token, 憑證, 給了而非字串或UTF-8超過65535位元組即拒絕建構(空字串為合法值, 代表不帶憑證; 訊息固定, 不含token)
    //token進入CONNECT封包之username欄, 欄位長度以2位元組記錄, 超長者無法編碼(連線停在半個封包, 其後行程以未捕捉例外結束, 見chkByteLen)
    let token = rd.strict('token', '', (v) => isstr(v) && chkByteLen(v), 'a string of at most 65535 bytes')
    rd.strict('token', '', chkWellFormed, 'a well-formed string') //格式不正確者伺服器端收到之值不同, 恆驗證不過

    //clientId, 身分, 給了而無效即拒絕建構(改用自動產生之id會使持久session與離線補收靜默失效); 須為非空字串且不含+、#、/、至多65523位元組(chkClientId)
    //未給(undefined、null)即自動產生, 並以clean session連線(bAutoId)
    let clientIdGiven = rd.strict('clientId', '', chkClientId, 'a non-empty string without +, # or / of at most 65523 bytes')
    rd.strict('clientId', '', chkWellFormed, 'a well-formed string') //格式不正確者伺服器端所記之clientId不同, 由其組出之收件topic亦對不上
    let bAutoId = clientIdGiven === ''
    let clientId = bAutoId ? `cl-${genID()}` : clientIdGiven

    //handleMessage, 訊息之處理函數: 給了即改為處理函數了結且成功後才向broker確認(見下之收訊); 給了而非函數即拒絕建構(未給、undefined、null為未給)
    let funHandle = rd.strict('handleMessage', null, isfun, 'a function')
    //須搭配opt.clientId: 未給者以clean session連線, 重連時broker丟棄未確認之訊息, 不確認而等重送無從成立
    if (funHandle !== null && bAutoId) {
        throw new Error('invalid opt.handleMessage: must be used with opt.clientId')
    }

    //timeReconnect, 上限為計時器毫秒上限(超過者Node視為1ms)
    let timeReconnect = rd.int('timeReconnect', 2000, { min: 1, max: 2147483647 }, 'an integer from 1 to 2147483647')

    //maxMessageBytes, 單一發布之封包大小上限(線上大小), 名稱、預設與值域同伺服器端, 給了而無效即拒絕建構: 超過伺服器端上限之QoS 1/2發布會使連線反覆中斷(重連後重送), 故於送出前即拒絕
    let maxMessageBytes = rd.strictInt('maxMessageBytes', 104857600, { min: 1, max: 2147483647 }, 'an integer from 1 to 2147483647')

    //host, 主機; transformWsUrl, 主機為[IPv6]者由此組出WebSocket之網址: mqtt.js取自網址之主機不帶方括號, 用以組網址即無法解析
    //是否經WebSocket不由協定判斷(瀏覽器版mqtt.js將mqtt等亦改走WebSocket), 故凡[IPv6]者皆給, 不經WebSocket者mqtt.js不呼叫
    let host = url.slice(url.indexOf('://') + 3)
    let transformWsUrl = (u, o) => `${o.protocol}://${host}:${o.port}${o.path}`

    //client
    let client = mqtt.connect(`${url}:${port}`, {
        clientId,
        username: token, //提供token驗證
        password: '', //不提供
        clean: bAutoId, //指定clientId者為持久Session(離線補收); 自動產生者為clean session(重連不續用舊session, 結束後broker不保留其訂閱與排隊)
        reconnectPeriod: timeReconnect, //斷線後自動重連時間
        ...(host.startsWith('[') ? { transformWsUrl } : {}), //主機為[IPv6]者才給, 見上
    })

    //ev
    let ev = evem()

    //emitRaw, 本套件所建事件物件之emit, 供辨別使用端是否已覆寫(覆寫者自行取得事件之內容, 不需監聽器)
    let emitRaw = ev.emit

    //waiters, 尚未了結之等待上線者{ wake, abort }: 上線時逐一wake, clear()時逐一abort; 不經對外之事件物件(使用端移除監聽器或自行派發事件皆不影響)
    let waiters = new Set()

    //inner, 套件內部用之資訊與掛鉤(不屬公開介面): 實際之clientId; waitOnline、errMsgSize、deliver於下方定義後掛上; onSessionNone(重連而broker未保留session)、onMessage({ topic, message })由WPubsubClientComu掛上
    let inner = { clientId, waiters, waitOnline: null, errMsgSize: null, deliver: null, onSessionNone: null, onMessage: null }
    clientInner.set(ev, inner)

    //emit, 對外事件一律由此派發(wsemi evEmit): 逐一呼叫監聽器, 一個監聽器同步拋錯或其回傳之Promise被reject, 不影響其後之監聽器與本套件其後之處理(收訊、重連、clear);
    //除error外之事件, 拋出值改以error事件交出(無error監聽者則經診斷出口); error事件之監聽器出錯只經診斷出口
    let tag = 'w-pubsub WPubsubClient'
    let reportError = genReportListenerError(ev, tag)
    let emit = (name, ...args) => {
        evEmit(ev, name, args, { tag, funError: name === 'error' ? null : reportError })
    }

    //online
    let online = false

    //bCleared, 已呼叫clear(): 用戶端不再上線(亦不再重連)
    let bCleared = false

    //bAnswered, 本次連線已獲接受, 或已交出錯誤; bUnaccepted, 本段連不上之期間已通知未獲接受(上線後重新起算)
    let bAnswered = false
    let bUnaccepted = false

    //timeWaitOnline, 等待上線之上限(毫秒), 同原wsemi waitFun之預設(最大嘗試次數200, 週期1000ms; 計數超過200即第201個週期仍未上線才逾時)
    let timeWaitOnline = (200 + 1) * 1000

    //errWaitOnline, 等待上線未成(逾時, 或clear()而不再上線)之reject值: 固定字串(同原waitFun)
    let errWaitOnline = 'exceeded attemptNum'

    //errClear, 因clear()而未送出或未了結之reject值: 固定字串
    let errClear = 'client cleared'

    //errCleared, clear()之後才呼叫者之reject值: 連線已關閉或未上線者同等待上線者(errWaitOnline), 連線尚未關閉(online仍為真)者為errClear; 未clear()回空字串
    //先於引數之檢查與序列化: clear()之後之呼叫不論引數為何皆得同一結果
    let errCleared = () => {
        if (!bCleared) {
            return ''
        }
        return online ? errClear : errWaitOnline
    }

    //waitOnline, 事件驅動等待上線(不輪詢): 已online則立即繼續, 否則登記於waiters, 於上線(mqtt.js之connect事件)當下即繼續(多個等待者皆被喚醒); 登記與逾時計時器於結束時皆移除
    //超過timeWaitOnline仍未上線時reject固定字串errWaitOnline(同原waitFun); 斷線重連期間呼叫者, 於重連成功時繼續
    //clear()後不再上線: 於clear()當下仍在等待者立即reject同一字串(逾時計時器未清會使行程多活至多timeWaitOnline)
    //job, 服務調用之請求(見clientInner), 未給為一般之訂閱與發布: 於job.release掛上釋放函數, 請求了結時呼叫即移除計時器與登記並結束等待
    let waitOnline = (job = null) => {
        if (online) {
            return Promise.resolve()
        }
        if (bCleared) {
            return Promise.reject(errWaitOnline)
        }
        return new Promise((resolve, reject) => {
            let timer = null
            let waiter = null
            //release, 移除計時器與登記(了結時皆必呼叫)
            let release = () => {
                clearTimeout(timer)
                waiters.delete(waiter)
            }
            waiter = {
                wake: () => {
                    release()
                    resolve()
                },
                abort: () => { //逾時或clear()了結
                    release()
                    reject(errWaitOnline)
                },
            }
            //等待者只存在於offline期間, 任何上線皆已喚醒並清除本計時器, 故逾時時必為未上線
            timer = setTimeout(waiter.abort, timeWaitOnline)
            waiters.add(waiter)
            if (job !== null) {
                job.release = waiter.wake
            }
        })
    }

    //waitOnlineJob, 服務調用之請求等待上線: 喚醒後又已離線者續等(交給mqtt.js者會由其暫存而於重連後送出); 已了結者不等, 由呼叫端以job.done判定不送出
    let waitOnlineJob = async (job) => {
        let bWait = () => !online && !job.done
        while (bWait()) {
            await waitOnline(job)
        }
    }
    inner.waitOnline = waitOnlineJob

    //sHeld, 已交給mqtt.js而未獲確認之服務調用請求(job)
    let sHeld = new Set()

    //packetreceive, 連線獲准(CONNACK)而broker未保留本端之session: 等待中之請求已收不到回應而了結(onSessionNone), 未獲確認者自mqtt.js之暫存移除而不重送
    //須於此處置: mqtt.js於本事件之後才重送暫存, 重送完畢後才派發connect事件
    //只移除服務調用之請求, 一般發布照常由mqtt.js重送; broker保留session者不移除: 其可能已記下該封包識別碼, 移除後該識別碼用於另一則時會被視為重複而不送達
    client.on('packetreceive', (packet) => {
        if (packet.cmd !== 'connack' || packet.returnCode !== 0 || packet.sessionPresent) {
            return
        }
        if (inner.onSessionNone) {
            inner.onSessionNone()
        }
        for (let job of sHeld) {
            client.removeOutgoingMessage(job.mid)
        }
    })

    //connect
    client.on('connect', () => {
        // console.log(`client in`, clientId)
        bAnswered = true
        bUnaccepted = false
        online = true
        for (let waiter of [...waiters]) { //先喚醒等待上線者, 不受對外connect監聽器之數量與其拋錯影響
            waiter.wake()
        }
        emit('connect')
    })

    //bBeforeReconnect, mqtt.js於offline事件之後才建重連計時器, 於reconnect事件之後才呼叫connect(); 派發中(監聽器內)同步end()清不到該計時器與其後之連線, 故clear()於此期間延後結束
    let bBeforeReconnect = false

    //emitBeforeReconnect, 派發mqtt.js於其後才建重連計時器或連線之事件
    let emitBeforeReconnect = (name) => {
        bBeforeReconnect = true
        emit(name)
        bBeforeReconnect = false
    }

    //reconnect, 自動重連期間每次retry都會觸發一次
    client.on('reconnect', () => {
        // console.log(`client reconnect`, clientId)
        emitBeforeReconnect('reconnect')
    })

    //subscribe
    let subscribe = async(topic, qos = 2) => {
        //qos:
        //0, 最多送一次
        //1, 至少送一次, 保證送到但可能重複送
        //2, 剛好送一次, 保證只送一次且不重複

        //已clear
        let msgCleared = errCleared()
        if (msgCleared) {
            return Promise.reject(msgCleared)
        }

        //topic, 只收非空字串、非空字串之陣列與{主題:{qos}}之一般物件(errTopicSub), 其後之超長與格式不正確者(errTopicStr)與qos(errSubQos)同; 無效者先於等上線reject, 不送出(mqtt.js會銷毀連線)
        let tp = snapTopic(topic)

        //讀取topic時(存取器內)已呼叫clear()者, 同publish
        if (bCleared) {
            return Promise.reject(errClear)
        }

        let msgBad = errTopicSub(tp) || errTopicStr(tp) || errSubQos(tp, qos)
        if (msgBad) {
            return Promise.reject(msgBad)
        }

        //pm
        let pm = genPm()

        //wait online, 喚醒後已clear()者(如connect監聽器內呼叫)不送出
        await waitOnline()
        if (bCleared) {
            return Promise.reject(errClear)
        }

        //訂閱主題
        client.subscribe(tp, { qos }, (err, granted) => {
            // granted => [
            //   { topic: 'generate/report', qos: 2 },
            //   { topic: 'news/update', qos: 1 }
            // ]
            if (err) {
                pm.reject(err)
            }
            else {
                pm.resolve(granted)
            }
        })

        return pm
    }

    //unsubscribe
    let unsubscribe = async(topic) => {

        //已clear
        let msgCleared = errCleared()
        if (msgCleared) {
            return Promise.reject(msgCleared)
        }

        //topic, 只收非空字串或非空字串之陣列(errTopicUnsub), 其後之超長與格式不正確者同subscribe; 無效者先於等上線reject, 不送出(mqtt.js會銷毀連線)
        let tp = snapTopic(topic)

        //讀取topic時(存取器內)已呼叫clear()者, 同publish
        if (bCleared) {
            return Promise.reject(errClear)
        }

        let msgBad = errTopicUnsub(tp) || errTopicStr(tp)
        if (msgBad) {
            return Promise.reject(msgBad)
        }

        //pm
        let pm = genPm()

        //wait online, 同subscribe
        await waitOnline()
        if (bCleared) {
            return Promise.reject(errClear)
        }

        //取消訂閱主題
        client.unsubscribe(tp, (err) => {
            if (err) {
                pm.reject(err)
            }
            else {
                pm.resolve()
            }
        })

        return pm
    }

    //sInflight, 尚未了結之publish之abort函數
    let sInflight = new Set()

    //errMsgSize, 封包大小超過opt.maxMessageBytes者之固定訊息, 未超過回空字串; payload為encodeMsg所得之位元組; name為訊息中之引數名稱(由WPubsubClientComu判定請求與回應時為input、result、reason)
    let errMsgSize = (topic, payload, qos, name = 'msg') => {
        if (getPubSize(topic, payload, qos) <= maxMessageBytes) {
            return ''
        }
        return `invalid ${name}: must make a packet of at most opt.maxMessageBytes bytes`
    }
    inner.errMsgSize = errMsgSize

    //deliver, 等待上線後交給mqtt.js, 確認後resolve 'done'; topic、payload(encodeMsg所得之位元組)、qos與大小由呼叫端先行檢查
    //job, 服務調用之請求(見clientInner), 未給為一般發布: 已了結者不送出, 判定與交給mqtt.js之間沒有await
    let deliver = async (topic, payload, qos, job = null) => {

        //wait online, 同subscribe
        await (job === null ? waitOnline() : waitOnlineJob(job))
        if (bCleared) {
            return Promise.reject(errClear)
        }
        if (job !== null && job.done) {
            return
        }

        //pm
        let pm = genPm()

        //abort, clear()強制結束用戶端後mqtt.js不再呼叫回呼, 由clear()拒絕尚未了結者
        let abort = () => {
            pm.reject(errClear)
        }
        sInflight.add(abort)

        //optPub, 服務調用之請求另記下其封包識別碼(mqtt.js於配置識別碼並存入暫存之當下同步呼叫cbStorePut)
        let optPub = { qos }
        if (job !== null) {
            sHeld.add(job)
            optPub.cbStorePut = () => {
                job.mid = client.getLastMessageId()
            }
        }

        //發布主題
        client.publish(topic, payload, optPub, (err) => {
            sInflight.delete(abort)
            sHeld.delete(job)
            if (err) {
                pm.reject(err)
            }
            else {
                pm.resolve('done')
            }
        })

        return pm
    }
    inner.deliver = deliver

    //publish
    let publish = async (topic, msg, qos = 2) => {
        //qos:
        //0, 最多送一次
        //1, 至少送一次, 保證送到但可能重複送
        //2, 剛好送一次, 保證只送一次且不重複

        //已clear
        let msgCleared = errCleared()
        if (msgCleared) {
            return Promise.reject(msgCleared)
        }

        //topic, 先於等上線: 無效之topic會使broker拒收並無限重送, 且clear()永不返回
        if (!chkTopicPub(topic)) {
            return Promise.reject('invalid topic: must be a non-empty string without + or # of at most 65535 bytes')
        }
        if (!chkWellFormed(topic)) {
            return Promise.reject('invalid topic: must be a well-formed string')
        }

        //qos, 次於topic且先於等上線與msg之處理, 與subscribe同以isQos判定: mqtt.js對3、-1、1.5、true、{}、函數、'x'、'3'等以原生TypeError reject, 對null、NaN、'1'、[1]、1n等靜默resolve並照常送出, 對'0'、[0]、new Number(0)則resolve但封包畸形
        if (!isQos(qos)) {
            return Promise.reject('invalid qos: must be one of 0, 1, 2')
        }

        //payload, 一律以JSON字串傳輸: msg可為JSON可表示之值(物件、字串、數字、布林、null等);
        //Buffer、Uint8Array等二進位型別不保留(經JSON後Buffer變{type,data}、Uint8Array變{"0":..}之一般物件)
        //先於等上線: 送出者為呼叫當下之內容(其後改寫msg不影響), 不可序列化者由JSON.stringify拋錯而立即reject
        let payload = encodeMsg(msg)
        // console.log('msg', msg)

        //序列化msg時(存取器、toJSON)已呼叫clear()者, 先於大小之檢查與等上線(否則依大小與是否上線而得不同之拒絕值)
        if (bCleared) {
            return Promise.reject(errClear)
        }

        //封包大小, 超過者不送出, 連線不中斷
        let msgBad = errMsgSize(topic, payload, qos)
        if (msgBad) {
            return Promise.reject(msgBad)
        }

        return deliver(topic, payload, qos)
    }

    //以下errSkip、isSkip、wmMsg、fnRelease只用於有給處理函數(funHandle)者; 未給者收訊與確認時點(收到即確認)不變
    //errSkip, 回呼mqtt.js表示「不確認、續處理下一封包」之標記(以同一參照辨識, 不對外通報)
    let errSkip = new Error('skip acknowledgement')

    //drop, 待斷開之連線: { stream, due(已達上限), ending(已停止交付其後之QoS 1/2), tQuiet, tMax }, 無待斷者為null
    let drop = null

    //isSkip, 該訊息是否不派發、不呼叫處理函數、不確認(由broker重送): clear()之後收到者, 以及stream已銷毀或已停止交付(ending)之連線上仍在佇列之QoS 1/2(確認送不出或不再交付, 重連後重送)
    let isSkip = (packet) => bCleared || (packet.qos > 0 && (client.stream.destroyed || (drop !== null && drop.ending && drop.stream === client.stream)))

    //wmMsg, 已派發message事件之封包 → 該事件之內容({ topic, message }, 非本套件格式者另有raw), 供處理函數取同一則之相同值
    let wmMsg = new WeakMap()

    //fnRelease, 放行處理中(未了結)之訊息(不確認), 供clear()使end()得以完成
    let fnRelease = null

    //wmIds, 各連線上已交處理函數而尚未確認之QoS 1/2封包: stream → Map(messageId → packet); 確認後即移除, 不於長時間之連線上累積
    let wmIds = new WeakMap()

    //isSame, 兩封包是否為同一則(broker重送者)
    let isSame = (a, b) => a.qos === b.qos && a.topic === b.topic && String(a.payload) === String(b.payload)

    //失敗後之斷線時機(QoS 1/2): 不立即斷開, 先讓同一連線上已送達之其餘訊息處理並確認, 否則broker依原順序重送, 恆失敗之則排在前面者其後各則每次都隨連線被捨棄而永不處理;
    //該連線之處理函數了結後msDropQuiet毫秒內沒有下一次呼叫即斷開(佇列已處理完); 持續收訊時, 自失敗起msDropMax毫秒後於目前之呼叫了結時停止交付本連線其後之QoS 1/2, 再過msDropQuiet毫秒斷開, 使失敗之則仍會重送.
    //回呼mqtt.js後不可立即destroy(): 確認封包由mqtt-packet以cork寫出, 下一輪事件迴圈才uncork, 立即銷毀即遺失
    let msDropQuiet = 200
    let msDropMax = Math.min(Math.max(1000, 5 * timeReconnect), 2147483647)

    //busy, 尚未了結之處理函數呼叫所屬之stream(同一連線上依序處理, 故至多一個)
    let busy = null

    //cancelDrop, 撤銷待斷(連線已結束或clear())
    let cancelDrop = () => {
        if (drop !== null) {
            clearTimeout(drop.tQuiet)
            clearTimeout(drop.tMax)
            drop = null
        }
    }

    //runDrop, 斷開待斷之連線(仍為目前之連線者), mqtt.js依timeReconnect重連後broker重送未確認者(incomingStore保留, QoS 2重送PUBREL)
    let runDrop = () => {
        let { stream } = drop
        cancelDrop()
        if (client.stream === stream) {
            stream.destroy()
        }
    }

    //endDrop, 停止交付待斷連線其後之QoS 1/2, 並於msDropQuiet後斷開(已停止者不重排)
    let endDrop = () => {
        if (drop.ending) {
            return
        }
        drop.ending = true
        clearTimeout(drop.tQuiet)
        drop.tQuiet = setTimeout(runDrop, msDropQuiet)
    }

    //planDrop, 排定斷開stream(已排定者不重排)
    let planDrop = (stream) => {
        if (drop !== null) {
            return
        }
        drop = { stream, due: false, ending: false, tQuiet: null, tMax: null }
        drop.tMax = setTimeout(() => {
            drop.due = true
            if (busy !== stream) {
                endDrop()
            }
        }, msDropMax)
    }

    if (funHandle !== null) {

        //customHandleAcks, mqtt.js於送PUBREC(QoS 2)或派發message(QoS 1)前呼叫(client.options於每封包讀取); isSkip者以失敗回呼, mqtt.js不確認、不派發而續處理下一封包
        let ackOrigin = client.options.customHandleAcks
        client.options.customHandleAcks = (topic, message, packet, cb) => {
            if (isSkip(packet)) {
                cb(errSkip)
                return
            }
            ackOrigin(topic, message, packet, cb)
        }

        //handleMessage, mqtt.js於message事件後呼叫(QoS 2為PUBREL時), 回呼callback()才送確認(PUBACK、PUBCOMP)並處理下一封包
        client.handleMessage = (packet, callback) => {
            let m = wmMsg.get(packet)
            if (m === undefined) { //isSkip者, 未派發message事件
                callback(errSkip)
                return
            }
            wmMsg.delete(packet)

            //stream, 本呼叫所屬之連線
            let stream = client.stream
            busy = stream
            if (drop !== null && drop.stream === stream && !drop.ending) {
                clearTimeout(drop.tQuiet) //仍有訊息在處理, 尚不斷線
            }

            //記錄本連線上以此messageId交付之封包
            if (packet.qos > 0) {
                let ids = wmIds.get(stream)
                if (ids === undefined) {
                    ids = new Map()
                    wmIds.set(stream, ids)
                }
                ids.set(packet.messageId, packet)
            }

            //finish, 回呼mqtt.js至多一次: bAck為true即送確認, 否則不確認而續處理下一封包
            let bDone = false
            let finish = (bAck) => {
                if (bDone) {
                    return
                }
                bDone = true
                if (busy === stream) {
                    busy = null
                }
                //bSend, 是否送確認: 僅送予「目前連線已交付而尚未確認」之同一則. 確認只以messageId辨認, 本呼叫之連線已結束者, broker可能已將該messageId用於另一則(其處理函數未成功, 不得確認),
                //同一則送兩次亦同; 故連線已斷(含尚未重連)、目前連線尚未交付該則或已確認者不送, 由broker重送後之呼叫確認(重送之呼叫處理中者, 前次之成功得確認之, 處理時間逾連線存續者不致一再重送)
                let bSend = bAck
                if (bSend && packet.qos > 0) {
                    let ids = client.connected && !client.stream.destroyed ? wmIds.get(client.stream) : undefined
                    let cur = ids === undefined ? undefined : ids.get(packet.messageId)
                    bSend = cur !== undefined && isSame(cur, packet)
                    if (bSend) {
                        ids.delete(packet.messageId)
                    }
                }
                //待斷之連線已達上限: 回呼前即停止交付其後之QoS 1/2(回呼內可能已同步交付下一封包)
                if (drop !== null && drop.stream === stream && drop.due) {
                    endDrop()
                }
                callback(bSend ? undefined : errSkip)
                //待斷之連線: 回呼後沒有下一次呼叫者, msDropQuiet內仍無即斷開
                if (drop !== null && drop.stream === stream && !drop.ending && busy !== stream) {
                    clearTimeout(drop.tQuiet)
                    drop.tQuiet = setTimeout(runDrop, msDropQuiet)
                }
            }
            fnRelease = () => finish(false)
            if (bCleared) { //本則之message監聽器內呼叫clear()
                Promise.resolve().then(fnRelease)
            }

            //core, 同步拋錯與thenable之拒絕皆為失敗
            let core = async() => {
                await funHandle({ ...m })
            }
            core().then(
                () => finish(!bCleared), //clear()後了結者不確認, 下次以同clientId連線時重送
                (err) => {
                    reportError(err) //原值交error監聽者, 無監聽者經診斷出口
                    //QoS 1/2: 本呼叫之連線仍是目前之連線且未clear()時, 排定斷開之(時機見planDrop), 依timeReconnect重連後broker重送本則
                    if (packet.qos > 0 && !bCleared && client.stream === stream && !stream.destroyed) {
                        planDrop(stream)
                    }
                    finish(false)
                },
            )
        }

    }

    //message
    client.on('message', (topic, message, packet) => {
        // console.log(`client receive`, clientId, topic, message)
        if (funHandle !== null && isSkip(packet)) {
            return
        }
        let m = { topic, ...decodeMsg(message) }
        if (funHandle !== null) { //於派發前記錄: message監聽器內呼叫clear()者, 本則仍呼叫處理函數
            wmMsg.set(packet, m)
        }
        if (inner.onMessage) { //服務調用之收訊, 先於對外事件
            inner.onMessage(m)
        }
        //raw, message事件與處理函數各得一份位元組(就地改寫互不影響); 沒有人取得事件(無message監聽器且未覆寫emit)者不複製
        let bCopy = m.raw !== undefined && funHandle !== null && (ev.emit !== emitRaw || ev.listenerCount('message') > 0)
        emit('message', bCopy ? { ...m, raw: m.raw.slice() } : { ...m })
    })

    // //simplifyError
    // let simplifyError = (err) => {
    //     if (err instanceof AggregateError && Array.isArray(err.errors)) {
    //         return err.errors.map(e => `[${e.address}:${e.port}] ${e.code}`).join(' | ')
    //     }
    //     if (err instanceof Error) {
    //         return err.message || String(err)
    //     }
    //     return String(err)
    // }

    //error
    client.on('error', (err) => {
        // console.log(`client error`, clientId, err.message)
        if (err === errSkip) { //handleMessage放行佇列之內部標記(customHandleAcks), 不是錯誤
            return
        }
        bAnswered = true
        emit('error', err)
        // ev.emit('error', simplifyError(err), err)
    })

    //offline, client判定已離線無法再與broker溝通時觸發
    client.on('offline', () => {
        // console.log(`client offline`, clientId)
        online = false //mqtt.js先派發offline再派發close, 皆先標記離線再派發對外事件
        emitBeforeReconnect('offline')
    })

    //close
    client.on('close', () => {
        // console.log(`client close`, clientId)
        online = false
        cancelDrop() //待斷之連線已結束
        //未獲接受即中斷者(對端接受連線後隨即關閉、WebSocket握手被拒等)mqtt.js不交出錯誤, 於此以固定訊息通知, 每一段連不上之期間一次
        if (!bAnswered && !bUnaccepted && !bCleared) {
            bUnaccepted = true
            emit('error', new Error('connection is closed before it is accepted, will reconnect'))
        }
        bAnswered = false
        emit('close')
    })

    //end, 呼叫client.end()後觸發
    client.on('end', () => {
        // console.log(`client end`, clientId)
        online = false
        emit('end')
    })

    //endClient, 結束mqtt.js用戶端
    let endClient = (cb) => {

        //已在結束中(先前之clear()): end()即回呼, 在途發布由先前者了結
        if (client.disconnecting) {
            client.end(false, {}, cb)
            return
        }

        //未連線(斷線中或連線建立中)者在途訊息無從送達, 強制結束(銷毀stream, 建立中之連線一併中止); 已連線者先送完在途訊息(end(false))
        let bForce = !client.connected || client.stream.destroyed

        //onClose, end(false)只在收到確認時派發outgoingEmpty, 等候期間連線中斷即永不派發, 於此補發使結束得以完成
        let onClose = () => {
            client.emit('outgoingEmpty')
        }

        client.end(bForce, {}, (err) => {
            client.off('close', onClose)

            //尚未了結之publish, mqtt.js不再呼叫其回呼
            for (let abort of sInflight) {
                abort()
            }
            sInflight.clear()

            cb(err)
        })
        if (!bForce) {
            client.once('close', onClose)
        }

    }

    //clear
    let clear = () => {
        return new Promise((resolve, reject) => {
            bCleared = true
            cancelDrop()

            //等待上線者: 不再上線, 立即了結(移除計時器與監聽, 不拖住行程), reject值同逾時
            for (let waiter of [...waiters]) {
                waiter.abort()
            }

            let run = () => {
                endClient((err) => {
                    if (err) {
                        return reject(err)
                    }
                    resolve()
                })
                //處理中者放行(不確認): 有在途發布或佇列積壓時, end()須mqtt.js續處理其後之封包; 不放行則clear()須待處理函數了結(或永不返回); 以microtask避免在呼叫端之堆疊內重入
                if (fnRelease !== null) {
                    Promise.resolve().then(fnRelease)
                }
            }

            //offline、reconnect事件派發中(監聽器內呼叫clear()): 延後至mqtt.js建立重連計時器或呼叫connect()之後才結束, 方清得到
            if (bBeforeReconnect) {
                Promise.resolve().then(run)
            }
            else {
                run()
            }
        })
    }

    //save
    ev.subscribe = subscribe
    ev.unsubscribe = unsubscribe
    ev.publish = publish
    ev.clear = clear

    return ev
}


export default WPubsubClient
