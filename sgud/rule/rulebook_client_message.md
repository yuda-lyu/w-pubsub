# 規則帳本:用戶端:字串上限與格式、訊息大小與內容

本檔由 `rulebook_client.md` 於 2026-12-30 續拆(只搬移,標題與內容不變),索引見 `rulebook.md`.內文之「本檔」「上節」「下表」等為拆分前之說法.

### R-CLIENT-04 收 topic 之公開入口於送出前拒絕超過 65535 位元組者(2026-12-12 新增,排程第 1082 項)

- 規則:
  - MQTT 以 2 位元組記字串欄位長度,topic 之 UTF-8 位元組數上限 65535.長度判定只有 `src/chkByteLen.mjs`(`TextEncoder`;`chkTopicPub`、`chkClientId`、`errTopicStr` 共用;`errTopicStr` 於晚於 1.0.118 起取代 `errTopicLong`,先查長度再查字串格式〔R-CLIENT-13〕,以 `errTopicEach` 逐主題套用).
  - 收 topic 之公開入口全集(新增入口時須併入並補界線案):

| 入口 | 超長之處置 |
|---|---|
| `WPubsubClient.subscribe`(字串、字串陣列、`{ 主題: { qos } }` 物件;2026-12-12 ps1091b 起型別、選項與 `qos` 之無效另依 R-CLIENT-07 拒絕,型別檢查先於長度) | 整批不送出,於 `waitOnline()` 前 reject `invalid topic: must be a string of at most 65535 bytes`(陣列帶索引 `invalid topic[i]: …`),不含主題 |
| `WPubsubClient.unsubscribe`(字串、字串陣列;物件形式非 mqtt.js 之取消訂閱用法,2026-12-12 ps1091 起於型別檢查即拒絕,見 R-CLIENT-06) | 同上(型別與空字串之檢查先於長度) |
| `WPubsubClient.publish` | R-CLIENT-03 之訊息 |
| `WPubsubClientComu.reqServiceFunc`(組出之 `serviceName:func`) | R-COMU-07 之 `chkTopicPub`,同 R-CLIENT-03 之訊息 |
| `new WPubsubClientComu` 之 `funcs`(組出之請求 topic) | 經 `subscribe` 逐項 reject:該 func 不訂閱、`console.log` 記錄固定訊息(不含主題),建構不拋、其餘 func 照常 |
| `opt.clientId`(收件 topic `wpubsub/res/<clientId>`) | 建構即拒絕(R-OPT-02) |

  - `WPubsubServer` 無收 topic 之公開函數.
  - `subscribe`、`unsubscribe` 之 topic 取呼叫當下之副本(`snapTopic`:陣列 `slice`;一般物件〔wsemi `isPlainObj`〕以 `Object.fromEntries(Object.entries(…))` 複製自有可列舉屬性,2026-12-12 ps1091b 起各主題之選項物件〔值為一般物件者〕亦各複製一層;其餘〔字串、非一般物件〕原樣回傳以保留型別供 R-CLIENT-06、R-CLIENT-07 之檢查判定)再檢查、等上線、送出:檢查之主題與選項即送出者,呼叫端等待期間增刪主題或改寫選項不影響(ps1091b 前各主題之 `{ qos }` 物件為原參考,等待期間改寫其 `qos` 會改變送出者).
  - 非字串之 topic 不屬長度檢查(長度檢查只量字串):`unsubscribe` 由 R-CLIENT-06、`subscribe` 由 R-CLIENT-07 之型別檢查先行拒絕.
- why(實測,mqtt 5.17.0、mqtt-packet 9.0.2):mqtt-packet 之 `writeString` 對超過 65535 之長度取不到長度欄位(`writeNumberCached` 得 `undefined`),於固定標頭與 messageId 已寫出後拋 `ERR_INVALID_ARG_TYPE`:該呼叫 reject 原生 `TypeError`,連線停在半個封包(其後之訂閱與 `clear()` 懸置),mqtt.js 先前註冊之內部 Promise 於斷線(含 broker 之 keep-alive 逾時,約 90 秒)時拒絕而無人處理,行程結束.broker(aedes)無缺陷.屬第三方套件內部行為,於本套件擋下,不向上游通報.mqtt 5.18.0 起自身亦擋(2026-12-22 讀原始碼:`subscribe`、`unsubscribe`、`publish` 以回呼回錯而不送出);本套件之檢查仍留:訊息固定、於等上線前即拒,且不受使用端裝到 5.17 影響.
- 盤點:Grep `chkByteLen` 於 `src/`,去除 import 與註解後須 6(定義 1、`chkTopicPub` 1、`chkClientId` 1、`errTopicStr` 1〔以函數傳入 `errTopicEach`〕、`procSubscribe` 之記錄 1、`opt.token` 之讀取 1〔R-CLIENT-05〕);Grep `errTopicStr\(tp\)`(須 2:`subscribe`、`unsubscribe`);Grep `client\.(subscribe|unsubscribe)\(tp` (須 2,送出者為副本);Grep `client\.(subscribe|unsubscribe|publish)\(` 於 `src/WPubsubClient.mjs`(須 3,新增送出站點時對照本表).
- 站點(2026-12-29 重核,不記行號):`src/chkByteLen.mjs`;`src/WPubsubClient.mjs` 之 `snapTopic`、`errTopicEach`、`errTopicStr`、`subscribe`、`unsubscribe`、`publish`.
- 測試:`test/api-topic-limit.test.mjs`(埠 8778)T-TOPIC-01(`subscribe`:恰 65535 位元組之單、多位元組與混合照常;超過者 reject、server 無該訂閱、同一連線其後照常)、02(`unsubscribe` 同)、03(`publish` 邊界,行為保持)、04(陣列與物件形式:任一超長即整批不送出;陣列帶索引)、05(未上線即 reject;副本)、06(`reqServiceFunc` 組出之 topic 65535／超過)、07(`funcs` 超長:其餘照常、記錄固定訊息、無未處理之拒絕)、08(子行程於 Node 預設行為下 6 情境:行程存活、固定訊息、其後訂閱照常、`clear()` 返回;子行程為 `test/tools/childLongTopic.mjs`);`unit-chk-topic-pub.test.mjs` R-CLIENT-03f 同驗 `chkByteLen` 之 65535 邊界.

### R-CLIENT-05 進入 MQTT 封包之字串 opt 須限長:`opt.token` 至多 65535 位元組(2026-12-12 新增,排程第 1091 項)

- 規則:
  - `opt.token` 進入 CONNECT 封包之 `username` 欄;MQTT 字串欄位以 2 位元組記長度,UTF-8 位元組數上限 65535.`WPubsubClient` 以 `rd.strict('token', '', (v) => isstr(v) && chkByteLen(v), 'a string of at most 65535 bytes')` 讀取(長度判定只有 `src/chkByteLen.mjs`,R-CLIENT-04):給了而非字串或超長即同步拋 `invalid opt.token: must be a string of at most 65535 bytes`(非字串與超長同一固定訊息,不含 token),先於 `mqtt.connect`、不發起任何連線.`WPubsubClientComu` 先建構 `WPubsubClient`,故同規則同訊息;其自身對 `token` 之寬鬆讀取(遮罩用)到不了超長者.
  - K3 例外:`token` 為安全相關,給了而無效即拒絕建構,不改用預設(同 R-OPT-02 之 `token` 列).未給(`undefined`、`null`)與 `''` 同為不帶憑證:一次性探測見傳給 MQTT 之 `username` 皆為 `''`(外審追問之核實;api-opt R-OPT-03c 只釘住「不拒絕、照常連線」).
  - 進入 MQTT 封包之字串全集(新增進入封包之字串 opt 時須併入此表並限長):

| 字串 | 來源 | 進入之封包欄位 | 長度之處置 |
|---|---|---|---|
| `clientId` | `opt.clientId`(未給者自動產生 `cl-<id>`,短) | CONNECT `clientId` | `chkClientId` 至多 65523 位元組(R-CLIENT-04、R-OPT-02) |
| `token` | `opt.token` | CONNECT `username` | 本條:至多 65535 位元組,超長拒絕建構 |
| `password` | 常數 `''` | CONNECT `password` | 不收使用者輸入 |
| topic(訂閱、取消訂閱、發布) | `subscribe`、`unsubscribe`、`publish`、`reqServiceFunc`、`funcs`、收件 topic | SUBSCRIBE、UNSUBSCRIBE、PUBLISH `topic` | R-CLIENT-03、R-CLIENT-04 |
| payload | `publish` 之 `msg` | PUBLISH `payload` | 二進位長度欄位為 4 位元組(MQTT 上限約 256 MB),**本輪未測**(需大量記憶體) |
| will(`will.topic`、`will.payload`) | 本套件不設 | — | 不適用:`mqtt.connect` 之選項只有 `clientId`、`username`、`password`、`clean`、`reconnectPeriod` |
| `url`、`port` | `opt.url`、`opt.port` | 不進封包(連線目標) | R-OPT-04;WebSocket 之 URL 不屬 MQTT 封包 |

  - `WPubsubServer` 無進入封包之字串 opt:`opt.tokens` 只與連線之 `username` 比對、不寫入封包;broker(aedes)之建構選項只有 `persistence`、`authenticate`、`preConnect`.
- why(實測,mqtt 5.17.0、mqtt-packet 9.0.2,修前):超長 `token` 使 `new WPubsubClient` 同步拋原生 `TypeError`(`The "chunk" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received undefined`);但 `MqttClient` 已建立、CONNECT 已寫出固定標頭而停在半個封包,**其後約 30 秒 broker 逾時關閉該連線,mqtt.js 之重連計時器再寫 CONNECT 又拋同一 `TypeError`,為計時器回呼內之未捕捉例外,行程結束**(子行程實測離開碼 11〔探測腳本之未捕捉例外處理〕;mocha 內則於任一後續案被判為 `Uncaught TypeError`).建構時之 `try/catch` 擋不住.屬第三方套件內部行為,於本套件擋下,不向上游通報.mqtt 5.18.0 起自身亦擋(不寫出 CONNECT,於次一 tick 發 `error`,依重連設定再試);本套件仍於建構時即拒,不進入重連.
- 盤點:Grep `mqtt\.connect\(` 於 `src/`(須 1:`WPubsubClient`;`WPubsubClientComu`、`WPubsubServer` 無);其選項物件之鍵須恰為 `clientId`、`username`、`password`、`clean`、`reconnectPeriod`(新增鍵,尤其 `will`、`properties`,先併入上表);Grep `rd\.strict\('token'`(須 1,且含 `chkByteLen`);Grep `username:`(須 1,值為 `token`).
- 站點(2026-12-12,ps1091c 重核行號):`src/WPubsubClient.mjs:306-307`(讀取)、`:322-328`(`mqtt.connect` 選項);`src/WPubsubClientComu.mjs` 之 JSDoc.
- 測試:`test/api-token-limit.test.mjs`(埠 8779)T-TOKEN-01(`WPubsubClient`:65536 單位元組、65538 多位元組、65537 混合各建構同步拋固定訊息,訊息與 `debug` 記錄不含 token,不發起連線〔`spyMqttConnect`〕)、02(恰 65535 位元組之單、多位元組與混合照常連線並通過 broker 之白名單驗證;同長度而不在白名單者被拒)、03(`WPubsubClientComu` 提供者與僅調用者超長同訊息、不連線;恰 65535 位元組之提供者照常訂閱)、04(子行程於 Node 預設行為下 3 情境:建構拋固定訊息、未發起連線、行程存活、其後之用戶端照常、`clear()` 返回;子行程為 `test/tools/childLongToken.mjs`);`test/api-opt.test.mjs` R-OPT-03a(非字串之 token 同一新訊息)、R-OPT-03c(`token` 為 `undefined`、`null` 視同未給而不拒絕,行為保持).

### R-CLIENT-11 `publish` 送出者為呼叫當下之內容(2026-12-29 新增,ps1765)

- 規則:`publish` 之檢查與編碼一律先於 `await waitOnline()`,次序為:已 `clear()` → `topic`(R-CLIENT-03、R-CLIENT-13) → `qos`(R-CLIENT-08) → `encodeMsg(msg)` → 編碼期間是否已 `clear()`(R-CLIENT-10 第 6 點) → 封包大小(R-CLIENT-12) → 等上線 → 再判 `bCleared` → 送出.等待期間改寫 `msg` 不影響送出者;不可序列化者(循環、BigInt、`toJSON` 拋錯)立即以 `JSON.stringify` 之原錯誤 reject,不待上線.`subscribe`、`unsubscribe` 之引數以 `snapTopic` 取副本(R-CLIENT-04),遺囑非本套件之選項(用戶端不提供),無同形站點.
- why:編碼原在等上線之後,離線期間以同一物件連續發布者,上線後各則內容皆為最後一次改寫後之值;不可序列化者要等到上線(至多 201 秒)才得知.
- 盤點:`src/WPubsubClient.mjs` 之 `publish` 內沒有 `await`,`encodeMsg(` 與大小判定在 `return deliver(` 之前(等待上線在 `deliver` 內);Grep `JSON\.stringify\(` 於 `src/`,去除註解與 JSDoc 範例後須 3(`msgPayload.mjs` 之 `encodeMsg`、`toWire.mjs`、`WPubsubServer.mjs` 之 `keyWill`〔組遺囑紀錄之鍵,非訊息〕).
- 站點:`src/WPubsubClient.mjs` 之 `publish`.
- 測試:`test/api-publish-guard.test.mjs` T-PG-01(離線期間以同一物件發布多則)、02(不可序列化者立即 reject 與檢查次序).

### R-CLIENT-12 用戶端之單一發布有大小上限:`opt.maxMessageBytes`(2026-12-29 新增,ps1765,排程第 1572 項)

- 規則:`WPubsubClient`、`WPubsubClientComu` 收 `opt.maxMessageBytes`,名稱、預設(104857600)、值域(1～2147483647,可為數字字串)與伺服器端同(R-BROKER-11),`rd.strictInt` 讀取,給了而無效即拒絕建構(`invalid opt.maxMessageBytes: must be an integer from 1 to 2147483647`).`getPubSize(topic, payload, qos)` 算出 PUBLISH 封包之線上大小(固定標頭 1＋剩餘長度欄 1～4＋主題 2＋其 UTF-8 位元組數＋QoS 1/2 之 messageId 2＋內容之 UTF-8 位元組數),恰等於上限者送出,多 1 位元組者該次發布以固定訊息 `invalid msg: must make a packet of at most opt.maxMessageBytes bytes` reject,不送出、連線不中斷.
- 每則訊息只序列化與編碼一次(2026-12-29 ps1925):`encodeMsg` 所得之位元組(`Uint8Array`)同時用於判定大小與交給 mqtt.js;服務調用之請求與回應亦同(經 `inner.errMsgSize`、`inner.deliver`,不經 `publish`).
- 服務調用:請求逾本端上限者於訂閱收件主題與發布之前 reject `invalid input: must make a packet of …`;回應逾提供者之上限者改回拒絕值 `invalid result: …`(成功值)或 `invalid reason: …`(拒絕值),呼叫端不必等到逾時.固定訊息之回應亦逾上限者(上限極小)不送出,只於提供者之主控台記錄固定訊息.
- why:逾伺服器端上限之 QoS 1/2 訊息於每次重連後由 mqtt.js 重送而使連線反覆中斷(R-BROKER-11).兩端上限須由使用端設成一致:用戶端設得比伺服器端大者,逾伺服器端上限之訊息仍有此情形(README 已載).
- 只計 PUBLISH:SUBSCRIBE、UNSUBSCRIBE、CONNECT 之大小由各字串欄位之長度上限(R-CLIENT-04、05)約束,主題陣列之項數不限,不在此上限內.
- 盤點:Grep `getPubSize\(` 於 `src/`(定義 1、`errMsgSize` 內 1);Grep `errMsgSize\(` 於 `src/`(呼叫須 4:`publish`、Comu 之請求、回應、改為固定訊息後之回應);Grep `encodeMsg\(` 於 `src/`(定義 1;呼叫須 4,與前者一一對應);Grep `client\.publish\(` 於 `src/`(須 1:`deliver`);Grep `rd\.strictInt\('maxMessageBytes'` 於 `src/`(須 2:用戶端、伺服器端).
- 站點:`src/WPubsubClient.mjs`(`getPubSize`、`errMsgSize`、讀取、`publish`、`deliver`)、`src/WPubsubClientComu.mjs`(`procInput` 之回應、`reqServiceFunc` 之請求)、`src/clientInner.mjs`(`keysOptClient`、內部之 `errMsgSize`).
- 測試:`test/api-publish-guard.test.mjs` T-PG-07(剩餘長度欄 1～4 位元組各界線、QoS 0/1/2:以同一上限之真伺服器收得到,多 1 位元組者拒絕而連線仍在)、08(離線亦立即;以 UTF-8 計)、09(無效值)、10(預設值之界線)、11(服務調用之請求與回應)、17(每則只序列化與編碼一次,送出者即編碼所得之同一份)、18(固定訊息之回應亦逾上限)、19(請求、回應與固定訊息三處之界線:恰為上限者送達,多 1 位元組者得固定訊息或不送出).線上大小之可能值有空缺(剩餘長度欄增長處,如 2097156 不存在),選界線時須避開.

### R-CLIENT-13 寫入 MQTT 字串欄位者須為格式正確之字串(2026-12-29 新增,ps1765)

- 規則:MQTT 之字串欄位以 UTF-8 編碼,未配對之代理碼元一律成為 U+FFFD,對方收到之值與原值不同.判定只有 `src/chkWellFormed.mjs`(wsemi `chkOrmStr(v, { nul: false })`,不檢查 NUL),各入口如下;訊息固定、不帶值.

| 欄位 | 入口 | 處置 |
|---|---|---|
| CONNECT 之 username | 用戶端 `opt.token` | 拒絕建構 `invalid opt.token: must be a well-formed string` |
| CONNECT 之 clientId | 用戶端 `opt.clientId` | 拒絕建構 `invalid opt.clientId: must be a well-formed string` |
| CONNECT 之 password | 固定為空字串,不收使用端之值 | 不適用 |
| CONNECT 之遺囑 | 本套件之用戶端不提供 | 不適用 |
| PUBLISH 之主題 | `publish`;`reqServiceFunc` 組出之請求主題 | reject `invalid topic: must be a well-formed string` |
| SUBSCRIBE、UNSUBSCRIBE 之主題 | `subscribe`、`unsubscribe`(陣列帶索引) | reject 同上(`invalid topic[i]: …`) |
| 同上 | 提供者之 `serviceName:func` | 經 `subscribe` reject:該項不訂閱,記錄固定詞彙 `subscribe topic catch` |
| 回應之主題 | 請求內之 `replyTo` | 不執行服務,記錄 `invalid replyTo` |
| 比對 username 之名單 | 伺服器端 `opt.tokens` | 拒絕建構 `invalid opt.tokens[i]: must be a well-formed string` |

- 型別、空字串、超長之檢查在前,訊息不變.訊息內容(payload)以 JSON 傳輸,未配對者為跳脫碼而往返相同,不受本規則限制.
- 盤點:Grep `chkWellFormed` 於 `src/`,去除 import、匯出與註解後須 9(定義 1;`WPubsubClient` 4:`token`、`clientId`、`errTopicStr`、`publish`;`WPubsubClientComu` 3:`reqServiceFunc`、`replyTo`、`procSubscribe` 之記錄;`WPubsubServer` 1:`copyTokens`).新增寫入字串欄位之入口時須併入上表.
- 測試:`test/api-publish-guard.test.mjs` T-PG-12(權杖與 clientId)、13(主題四入口)、14(提供者之服務名稱與函數名稱)、15(`replyTo`);`test/api-comu-wire.test.mjs` T-WIRE-09(訊息內容往返相同).

### R-MSG-01 訊息內容之格式與非本套件格式者之 `raw`(2026-12-29 新增,ps1765)

- 規則:
  1. 編碼與解碼只有 `src/msgPayload.mjs` 一份(`encodeMsg`、`decodeMsg`),用戶端與伺服器端共用.本套件格式為 JSON 物件而有自有之 `__msg__` 鍵,`message` 為其值;內容恰為 `{}` 者(發布 `undefined` 所得)視為本套件格式,`message` 為 `''`.
  2. 其餘(非 JSON、非 UTF-8、空內容、JSON 而無自有之 `__msg__`)`message` 照舊為 `''`,另帶 `raw`:內容位元組之副本(`Uint8Array`).本套件格式者不帶 `raw` 鍵.用戶端之 `message` 事件與 `opt.handleMessage` 各得一份(R-HANDLE-01 第 3 點).
  3. 三處一致:用戶端 `message` 事件之 `{ topic, message, raw }`、`opt.handleMessage` 之同形引數、伺服器端 `publish` 事件之第 5 個引數(`raw` 本身;本套件格式者不給該引數,引數仍為 4 個).
  4. 不得於主控台輸出內容或解析錯誤之原文.
- why:他方用戶端發來之訊息原與「內容為空字串」無法區分,內容亦取不到;解析錯誤原以 `console.log` 輸出,其訊息帶有內容片段.
- 盤點:Grep `__msg__` 於 `src/`,程式只在 `msgPayload.mjs`;Grep `JSON\.parse\(` 於 `src/`(須 2:`decodeMsg`、`toWire`);Grep `decodeMsg\(` 於 `src/`(呼叫須 2:用戶端、伺服器端).
- 站點:`src/msgPayload.mjs`、`src/WPubsubClient.mjs`(`client.on('message')`)、`src/WPubsubServer.mjs`(broker 之 `publish`).
- 測試:`test/api-raw-payload.test.mjs` T-RAW-01(7 種他方內容,三處一致、主控台無輸出)、02(本套件發布者不帶 `raw`)、03(他方以本套件格式發布)、04、05、05b(副本:改寫鍵或就地改寫位元組皆不影響他處)、06(`message` 監聽器與處理函數並存時多複製一次,只有其一者不複製)、07(覆寫 `emit` 而沒有 `message` 監聽器者亦各為一份,還原後不再複製).
