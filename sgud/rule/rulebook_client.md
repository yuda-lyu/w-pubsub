# 規則帳本:用戶端之訂閱與發布

本檔為 `rulebook.md` 之分冊(2026-12-26 起,只搬移),總說明與〈分冊索引〉見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依〈分冊索引〉找到所在之檔.

### R-CLIENT-02 `WPubsubClient` 之 `subscribe`/`unsubscribe`/`publish` 等待上線須事件驅動,不輪詢(2026-12-02 新增,ps814;承接 `sgud/feedback/feedback.md` 第 1 列)

- 規則:尚未 online 時呼叫上列三者,須於 `connect` 事件上線之當下即繼續,不得受輪詢週期量化;已 online 則立即繼續(不掛監聽、不建計時器).實作為 `waitOnline`:未上線者登記於套件內部之 `waiters`(`Set`,項為 `{ wake, abort }`;晚於 1.0.118 起,原為掛在對外事件物件上之 `__online__` 監聽,R-EVENT-06)並建一個逾時計時器;`client.on('connect')` 先逐一 `wake()` 全部等待者,再以本地 `emit('connect')`(R-EVENT-02)派發——不受對外監聽器之數量(含 `removeAllListeners()`)與其拋錯影響.喚醒與逾時皆移除登記並清除計時器.
- 逾時語意不變(原 wsemi `waitFun` 預設:最大嘗試次數 200、週期 1000 ms):持續未上線滿 201000 ms 才 reject **字串** `'exceeded attemptNum'`(不是 Error);200999 ms 時仍等待.斷線重連期間(`online` 已被 `close`/`offline`/`end` 事件設為 false)呼叫者與連線前呼叫者相同,於重連成功之 `connect` 事件繼續.`clear()` 當下仍在等待者與 `clear()` 之後才呼叫者,2026-12-17(ps1300)起改為立即 reject 同一字串(R-CLIENT-10;原為等到逾時才 reject,逾時計時器拖住行程至多 201 秒).
- why:修前以 `waitFun` 每秒輪詢,connect 前呼叫時首次完成被量化為 1 秒之倍數(實測 connect 72 ms、`subscribe` 1056 ms;`publish` 1007 ms、`unsubscribe` 1017 ms),使時序類測試之餘裕只剩數十毫秒.修後同探測 connect 後 1~5 ms 完成.
- 盤點:Grep `import waitFun`、`waitFun\(` 於 `src/WPubsubClient.mjs`(須 0);Grep `waitOnline\(\)` 於 `src/WPubsubClient.mjs`(須 3 處:`subscribe`、`unsubscribe`、`deliver`〔`publish` 與服務調用共用之送出〕,各在動作之前;服務調用之請求另經 `inner.waitOnline(job)`,R-COMU-10);Grep `waiter\.wake\(\)` 須恰 1 處且在 `emit\('connect'\)` 之前.
- 站點:`src/WPubsubClient.mjs` 之 `waiters`、`timeWaitOnline`、`waitOnline`、`client.on('connect')`(喚醒)與三個呼叫點.
- 測試:`test/api-client-online.test.mjs`——02a(connect 前呼叫三種操作,假時鐘凍結 `setInterval` 不 tick 仍於 connect 後完成;修前紅=逾時懸置)、02b(已 online 不掛監聽)、02c(三種操作各 2 個並行等待者全部喚醒且仍可收訊)、02d(完成後內部監聽歸零、使用者 `connect` 監聽數不變、逾時計時器皆已清除)、02e(逾時語意:200999 ms 仍等待、201000 ms reject `'exceeded attemptNum'`;**修前亦綠**,證語意不變)、02h(逾時前監聽仍在、逾時後移除,三種操作)、02f(斷線重連期間呼叫須待重連成功;修前亦綠)、02i(斷線期間每個呼叫一個監聽、重連後歸零)、02g(移除全部 `connect` 監聽器後等待者仍完成).白箱處為 `test/tools/pubsubTestHelper.mjs` 之 `countWaiters`(讀 `clientInner` 內之 `waiters`,晚於 1.0.118 起;下列變異之敘述為原以內部事件監聽實作時所記,「監聽」即今之登記).變異(`./tmp` 鏡像,M1~M11 皆轉紅,M12 為等價):刪除已 online 之立即返回→02b、02c 紅;只讓第一個等待者掛監聽或只喚醒第一個→02c、02d、02f、02h、02i 紅;喚醒後不移除監聽→02c、02d、02i 紅;喚醒後不清計時器→僅 02d 紅;逾時字串、上限 ±1 週期→02e、02h 紅;逾時不移除監聽→僅 02h 紅;等待者改掛對外 `connect`→02g 等紅;不發內部事件→02a 等紅;M12(喚醒後 `removeAllListeners`)等價(各監聽器已於喚醒時自行移除).

### R-CLIENT-03 `publish` 之 topic 須為可發布之主題(2026-12-05 新增,排程第 901 項)

- 規則:`src/chkTopicPub.mjs` 為單一判定:原始非空字串、不含 `+`／`#`、UTF-8 位元組長度 ≤ 65535(以 `src/chkByteLen.mjs` 量,R-CLIENT-04).`WPubsubClient.publish` 於等待上線前先判定,無效即 reject 固定字串 `'invalid topic: must be a non-empty string without + or # of at most 65535 bytes'`;不得先等上線、不得送封包.U+0000 實測 broker 接受,本輪不收嚴.`reqServiceFunc` 之組出 topic 共用同一判定.
- why:mqtt.js 不檢查發布 topic;含萬用字元或非字串之 topic 被 broker 拒收後 QoS2 無限重送,`clear()` 亦永不返回(修前實測)。在自有套件內擋下,不向上游通報。
- 盤點:Grep `^import chkTopicPub ` 於 `src/`(須 2:client、comu);Grep `if \(!chkTopicPub\(topic\)\)`(須 2);Grep `Promise\.reject\('invalid topic: `(須 2:client、comu).
- 站點:`src/chkTopicPub.mjs`;`src/WPubsubClient.mjs:13,376-377`;`src/WPubsubClientComu.mjs:17,547-548`.
- 測試:`test/api-comu-rpc.test.mjs` R-CLIENT-03a(萬用字元、非字串、空字串、70000／65536 位元組、多位元組超長皆 reject 且無封包、clear 完成)、03b(`__proto__`、含 U+0000、剛好 65535 位元組含多位元組成功)、03c(`+`／`#` 在最前面、最後與單獨亦 reject、無封包);`test/unit-chk-topic-pub.test.mjs` R-CLIENT-03d(萬用字元在頭、尾、中間、單獨、重複與多位元組字元旁)、03e(非字串與空字串無效,一般字串含 `__proto__`、U+0000 有效)、03f(65535／65536 位元組邊界,單與多位元組及混合).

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

### R-CLIENT-06 `unsubscribe` 之引數只收非空字串或非空字串之陣列(2026-12-12 新增,排程第 1091 項)

- 規則:`src/WPubsubClient.mjs` 之 `errTopicUnsub(tp)` 為單一判定(`tp` 為 `snapTopic` 之副本;字串與非空字串以 wsemi 之 `isstr`、`isestr` 判定,不用 `typeof`),`unsubscribe` 於 `waitOnline()` 前先 `errTopicUnsub(tp) || errTopicLong(tp)`,有訊息即 `Promise.reject(<固定訊息>)`、不送出、不等待上線、不中斷連線;訊息不含引數之值:

| 引數 | 處置(固定訊息) |
|---|---|
| 非字串且非陣列(物件〔含 `{ 主題: { qos } }`、空物件〕、數字、`NaN`、布林、bigint、symbol、函數、包裝字串 `new String`、類陣列物件、`Date`、`Map`、`Set`、`null`、`undefined`) | `invalid topic: must be a string or an array of strings` |
| 空字串 `''` | `invalid topic: must be a non-empty string` |
| 陣列之項非非空字串(數字、`null`、`undefined`、空洞、物件、巢狀陣列、包裝字串、symbol、bigint、`''`) | `invalid topic[i]: must be a non-empty string`(`i` 為首個無效項之索引) |
| 非空字串、非空字串之陣列 | 照常(先過本檢查,再過 R-CLIENT-04 之長度檢查;無效項在前、超長項在後亦報無效項之索引) |
| 空陣列 `[]` | 不屬本檢查:維持 mqtt.js 以 `Error('Invalid topic empty_topic_list')` reject(不送出、連線不中斷) |
| 讀取即拋錯之引數(已撤銷之 Proxy、取值拋錯之 Proxy 陣列) | 維持:`unsubscribe` 為 async,同步拋錯成 rejection(原生訊息),不中斷連線 |

  - 與 `subscribe` 不對稱:`subscribe` 收 `{ 主題: { qos } }` 物件(mqtt.js 之 `subscribe` 支援),`unsubscribe` 不收.
- why(實測,mqtt 5.17.0、mqtt-packet 9.0.2,修前):mqtt.js 之 `unsubscribe` 只取字串與陣列,其他型別之 `unsubscriptions` 為空;mqtt-packet 對空或無效之取消清單 `stream.destroy('Invalid unsubscriptions')`,連線被銷毀:該呼叫 reject `Connection closed`、client 觸發 `offline`、`close` 後重連;`''`(含陣列之 `''` 項)亦同(broker 端判協定錯誤).`null`、`undefined` 與陣列之非字串項以原生 `TypeError` reject(連線不中斷).
- 同類之 `subscribe`(`''`、包裝字串 `new String`、類陣列物件、陣列含 `''` 使連線被中斷,且因 session 重送訂閱而**反覆重連**,實測 1.2 秒內 `close` 6 次):本條首輪列為範圍外,2026-12-12 ps1091b 經主控裁示於同一版本修,見 R-CLIENT-07.
- 盤點:Grep `errTopicUnsub\(` 於 `src/`(須 2:定義、`unsubscribe` 之呼叫);Grep `client\.unsubscribe\(` 於 `src/`(須 1,引數為 `tp`);`unsubscribe` 之呼叫處以 `snapTopic` 副本檢查與送出(R-CLIENT-04).
- 站點(2026-12-12):`src/WPubsubClient.mjs:80-93`(`errTopicUnsub`)、`:429-455`(`unsubscribe`,檢查在 `:432-436`;ps1091b 當時之行號).
- 測試:`test/api-unsub-arg.test.mjs`(埠 8780)T-UNSUB-01(非字串非陣列之 16 種引數各 reject 固定訊息,其後 `connect`／`close`／`offline` 計數為 1／0／0、server 無 `client-out`、既有訂閱照常)、02(空字串、陣列之 11 種無效項帶索引;型別檢查先於長度;超長之既有訊息維持)、03(有效之字串與陣列照常取消且生效;空陣列維持被拒且連線不中斷)、04(尚未上線即 reject,不等待;其後於同一埠起 broker 使之上線,上線後無 `close`、server 無 `client-out`、訂閱與發布往返照常,證明無效引數不於上線時送出——「呼叫後仍排入上線後送出」之變異以 `Connection closed` 轉紅)、05(已撤銷之 Proxy〔原生 `TypeError`〕與取值拋錯之 Proxy 陣列〔該存取器之 `Error('boom')`〕:以原生拋出之錯誤 rejection、不同步拋出、連線不中斷);`test/api-topic-limit.test.mjs` T-TOPIC-02、04、05、08(超長之取消維持原訊息).

### R-CLIENT-07 `subscribe` 之引數只收非空字串、非空字串之陣列與 `{ 主題: { qos } }` 之一般物件,`qos` 須為 0、1、2(2026-12-12 新增,排程第 1091b 項)

- 規則:`src/WPubsubClient.mjs` 之 `errTopicSub(tp)`、`errSubQos(tp, qos)` 與 `isQos(v)`(`v === 0 || v === 1 || v === 2`)為單一判定(`tp` 為 `snapTopic` 之副本,R-CLIENT-04;字串、非空字串、一般物件以 wsemi 之 `isstr`、`isestr`、`isPlainObj` 判定,不用 `typeof`),`subscribe` 於 `waitOnline()` 前先 `errTopicSub(tp) || errTopicLong(tp) || errSubQos(tp, qos)`,有訊息即 `Promise.reject(<固定訊息>)`、整批不送出、不等待上線、不中斷連線;訊息不含引數之值:

| 引數 | 處置(固定訊息) |
|---|---|
| 非字串、非陣列、非一般物件(數字、`NaN`、布林、bigint、symbol、函數、包裝字串 `new String`、`Date`、`Map`、`Set`、類別實例、原型非 `Object.prototype`／`null` 之物件、`null`、`undefined`) | `invalid topic: must be a string, an array of strings or a { topic: { qos } } object` |
| 空字串 `''`、物件之空鍵 | `invalid topic: must be a non-empty string` |
| 陣列之項非非空字串(數字、`null`、`undefined`、空洞、物件、巢狀陣列、包裝字串、symbol、bigint、`''`) | `invalid topic[i]: must be a non-empty string`(`i` 為首個無效項之索引) |
| 物件之某項值非一般物件(`null`、`undefined`、數字〔含 `0`、`NaN`〕、`0n`、字串〔含 `''`〕、布林、陣列、函數、類別實例、原型非 `Object.prototype`／`null` 之物件),或其 `qos` 非 0、1、2 或非自有可列舉屬性(含未給、字串、`null`、包裝數字、布林、bigint、`3`、`-1`、`1.5`、`NaN`、不可列舉、於原型) | `invalid topic: must be an object whose values are objects with qos 0, 1 or 2`(首個無效項;類陣列物件 `{ length: 1, 0: 't' }` 亦屬此) |
| 第 2 引數 `qos` 非 0、1、2(`null`、字串、布林、物件、陣列、包裝數字、`3`、`-1`、`1.5`、`NaN`、`Infinity`、bigint、symbol、函數;**只於字串與陣列形式檢查**) | `invalid qos: must be one of 0, 1, 2`(未給〔`undefined`〕為預設 2) |
| 非空字串、非空字串之陣列、`{ 主題: { qos: 0\|1\|2 } }` | 照常(先過本檢查,再過 R-CLIENT-04 之長度檢查,最後才是 `qos` 引數;無效項在前、超長項在後亦報無效項) |
| 空陣列 `[]`、空物件 `{}` | 不屬本檢查:維持 mqtt.js 以 `Error('Invalid topic empty_topic_list')` reject(不送出、連線不中斷) |
| 讀取即拋錯之引數(已撤銷之 Proxy、取值拋錯之 Proxy 陣列或物件、取值拋錯之存取器) | 維持:`subscribe` 為 async,同步拋錯成 rejection(原生訊息),不中斷連線 |

  - 物件形式之鍵一律為主題名,`resubscribe` 亦同(主控裁定 2026-12-29;mqtt 5.18.1 起不再把它當成旗標,故執行期下限為 `^5.18.1`);各主題選項之其餘鍵(`nl`、`rap`、`rh` 等,協定版本 4 不使用)不檢查,只檢查 `qos`.
  - 第 2 引數於物件形式不檢查:mqtt.js 取各主題之選項為準(`subOptions = subOptions || opts`,值皆為非空物件時第 2 引數不被讀取),修前 `subscribe({ t: { qos: 1 } }, 3)` 即照常以 qos 1 訂閱,屬行為保持(T-SUB-04 之物件形式案).
  - **修前可用而改拒絕者**(嚴格化,列需裁示並載於 README):`qos` 為 `3`、`-1`、`1.5`、`NaN`(第 2 引數之字串與陣列形式,或某項之 `qos`;原靜默以 QoS 0 訂閱,broker 授予 0)、某項之值為 falsy(`null`、`undefined`、`0`、`false`、`''`、`NaN`、`0n`;原因 mqtt.js 之 `subOptions || opts` 改用第 2 引數為 `qos`)、類別實例或原型非 `Object.prototype`／`null` 之主題物件或某項之值(原如一般物件讀取)、某項之 `qos` 非自有可列舉屬性(原型提供或 `enumerable: false`;原可讀到,副本只取自有可列舉屬性).以上已逐一對修前版實測確認(皆 resolve),列需裁示①.
  - 與 `unsubscribe` 之差異(R-CLIENT-06):`unsubscribe` 不收物件形式,`subscribe` 收一般物件;兩者皆不收包裝字串、類陣列物件、`Date`、`Map`、`Set`、類別實例。
- why(實測,mqtt 5.17.0、mqtt-packet 9.0.2,修前;探測腳本與逐項結果見該輪證據):`''`、包裝字串、陣列之 `''` 或包裝字串項、物件之空鍵、值為 `{}`／數字／字串／布林／陣列／函數或其 `qos` 為字串／`null`／`undefined`／布林／包裝數字、類陣列物件、第 2 引數為 `null`／字串／布林／物件／包裝數字,皆使 mqtt.js 產生無效之訂閱清單,mqtt-packet 對其 `stream.destroy`:該呼叫 reject `Connection closed`,client 觸發 `offline`、`close` 後重連;**mqtt.js 於送出前已把該清單記入其重訂清單(`_resubscribeTopics`),每次重連都再送出而再被銷毀,反覆重連**(實測 1.2 秒內 `close` 6 次,其後之訂閱亦 reject 或懸置).`null` 之 topic 與陣列之非字串項(數字、`null`、`undefined`、空洞、物件、巢狀陣列、symbol、bigint)以原生 `TypeError` reject;數字、布林、bigint、symbol、函數、`undefined`、`Date`、`Map`、`Set`、`[]`、`{}` 以 `Error('Invalid topic empty_topic_list')` reject(後兩類連線不中斷);`qos` 為 `3`、`-1`、`1.5`、`NaN` 者 mqtt.js 照常送出,broker 授予 qos 0(靜默降級).屬第三方套件內部行為,於本套件擋下,不向上游通報.
- 盤點:Grep `errTopicSub\(` 於 `src/`(須 2:定義、`subscribe` 之呼叫);Grep `errSubQos\(` 於 `src/`(須 2);Grep `isQos\(` 於 `src/`(須 3:定義、`errTopicSub` 內 1、`errSubQos` 內 1);Grep `client\.subscribe\(` 於 `src/`(須 1,引數為 `tp`);Grep `\.subscribe\(` 於 `src/WPubsubClientComu.mjs`(須 2:`ensureInbox` 之 `wpc.subscribe(inboxTopic, 2)`、`procSubscribe` 之 `wpc.subscribe(topic, 2)`;前者為 `wpubsub/res/<clientId>` 之字串、後者為 `${serviceName}:${func}` 之組出字串〔R-COMU-07 已驗 `serviceName`、`func` 為非空字串〕,`qos` 皆字面量 2,故無須改動);`subscribe` 之呼叫處以 `snapTopic` 副本檢查與送出.
- 站點(2026-12-12):`src/WPubsubClient.mjs:51-59`(`snapTopic`)、`:97-99`(`isQos`)、`:107-134`(`errTopicSub`)、`:139-144`(`errSubQos`)、`:394-428`(`subscribe`,檢查在 `:401-405`,送出在 `:414`;ps1091c 於類別 JSDoc 加 2 行,原 `:392-426`、`:399-403`、`:412` 後移 2).
- 測試:`test/api-sub-arg.test.mjs`(埠 8781)T-SUB-01(非字串、非陣列、非一般物件之 15 種引數各 reject 固定訊息,其後 `connect`／`close`／`offline` 計數為 1／0／0、server 無 `client-out`、無新增之 SUBSCRIBE、既有訂閱照常)、02(空字串、陣列之 11 種無效項帶索引、整批不送出;型別檢查先於長度)、03(物件之空鍵與各種無效之值或 `qos`,含其前有有效主題者整批不送出、類陣列物件)、04(第 2 引數之 16 種無效值於字串與陣列形式 reject、物件形式不檢查而照常訂閱、主題無效者先報主題、未給為 2)、05(有效之字串、字串陣列、物件〔各主題 `qos`、其他選項、無原型、名為 `resubscribe` 之主題〕照常訂閱且發布往返確已生效;`[]`、`{}` 維持 mqtt.js 之 Error 且連線不中斷)、06(尚未上線即 reject 不等待;其後於同一埠起 broker 使之上線,上線後無 `close`、server 無 `client-out`、server 只收到上線後之有效訂閱)、07(尚未上線時改寫物件之鍵與某項之 `qos`,送出者仍為呼叫當下之內容)、08(已撤銷之 Proxy、取值拋錯之 Proxy 陣列與物件、取值拋錯之存取器:以原生拋出之錯誤 rejection、不同步拋出、連線不中斷);`test/api-topic-limit.test.mjs` T-TOPIC-01、04、05、08(超長之訂閱維持原訊息,T-TOPIC-05 之物件形式副本語意).
- 殘餘(未修,列需裁示):mqtt.js 對 `[]`、`{}`、不合萬用字元規則之主題(如 `a#b`)仍以 `Error('Invalid topic <值>')` reject 且訊息回顯該值(與 R-CLIENT-04 之「不含主題」略有出入,連線不中斷;ps1091 時已列需裁示、決議不處理);第 2 引數於物件形式不檢查(上述).

### R-CLIENT-08 `publish` 之 `qos` 引數只收 0、1、2(2026-12-12 新增,排程第 1091c 項)

- 規則:`src/WPubsubClient.mjs` 之 `publish(topic, msg, qos = 2)` 於 topic 檢查(`chkTopicPub`,R-CLIENT-03)之後、`waitOnline()` 與 msg 之處理(`JSON.stringify`)之前,以與 `subscribe` 同一之 `isQos(qos)`(R-CLIENT-07;`v === 0 || v === 1 || v === 2`,嚴格相等,不轉型、不讀屬性)判定,不合即 `Promise.reject('invalid qos: must be one of 0, 1, 2')`(與 `subscribe` 第 2 引數同一固定訊息,不含引數之值)、不送出、不等待上線、不中斷連線.檢查依序為 topic、`qos`、msg 之處理.主控裁示(ps1091b 複審,③A):`publish` 之 `qos` 與 `subscribe` 一致,位置引數之 `qos` 無效即拒絕(dspec K3 草案之「無效即改用預設」不適用於位置引數)。

| 第 3 引數 `qos` | 處置 |
|---|---|
| `0`、`1`、`2`(含 `-0`,`-0 === 0`) | 照常(行為保持) |
| 省略、`undefined` | 預設 2(行為保持;預設值只對 `undefined` 生效,`null` 不是未給) |
| `null`、字串(含 `'1'`、`'0'`、`''`、`'x'`)、`NaN`、`Infinity`、`-Infinity`、`3`、`-1`、`1.5`、布林、物件、陣列(含 `[1]`)、包裝數字、bigint、symbol、函數、含 `valueOf` 之物件 | `invalid qos: must be one of 0, 1, 2` |
| 讀取即拋錯之值(已撤銷之 Proxy、各陷阱拋錯之 Proxy、`valueOf`／`toString`／`Symbol.toPrimitive` 拋錯之物件) | 同上(嚴格相等不轉型、不觸發陷阱;修前為原生 `TypeError`) |

  - **內部呼叫站點全集**(新增 `publish` 呼叫時併入並確認 `qos` 為字面量 0／1／2 或已驗證之值):

| 站點 | `qos` | 判定 |
|---|---|---|
| `src/WPubsubClientComu.mjs`:`wpc.publish(replyTo, stmg, 2)`(回應)、`wpc.publish(topic, stmg, 2)`(請求) | 字面量 `2` | 有效,無須改動 |
| `src/WPubsubClient.mjs`:`client.publish(topic, payload, { qos }, …)` | 已過本檢查之值 | 唯一之真實送出點 |
| README、JSDoc 範例、`scl.mjs` | 字面量 `2` | 有效 |

  - 修前可用而改拒絕者(嚴格化,載於 README):`qos` 為 `null`、`''`、`NaN`、`false`、`0n`(修前 resolve `done`,以 QoS 0 送出)、`'1'`、`'2'`、`[1]`、`[2]`、`new Number(1)`、`new Number(2)`、`1n`、`2n`(修前 resolve `done`,以該 QoS 送出),以及 `'0'`、`[0]`、`new Number(0)`(修前 resolve `done`,但封包畸形而未送達:server 端 4 秒內 0 筆,其後同一連線之下一個封包使 broker 斷線,見下 why 與經驗檔該節).`qos` 為其餘無效值(含 `'x'`、`'3'`、`'00'`、`3`、`3n`、`new Number(3)`、`[3]`、`[1,2]` 等)者修前即以原生 `TypeError` reject,改為固定訊息.上列各值之修前結果皆由修前鏡像根逐值實測(含 6 種有效值共 42 種形式,不憑推論;`'0'`、`[0]`、`new Number(0)` 另以「其後再發有效封包」實測連線之下場).
- why(實測,mqtt 5.17.0、mqtt-packet 9.0.2,修前):`publish` 不檢查 `qos`,直接以 `{ qos }` 交 mqtt.js;mqtt.js 對 `3`、`-1`、`1.5`、`Infinity`、`true`、`{}`、`[]`、`'x'`、`'3'`、`'00'`、`3n`、`new Number(3)`、`[3]`、`[1,2]`、symbol、函數、含 `valueOf` 之物件以原生 `TypeError('Cannot read properties of undefined (reading \'0\')')` reject(已撤銷之 Proxy 為 `Cannot perform 'get' on a proxy that has been revoked`;因 mqtt-packet `writeToStream.js:356` 以 `qos` 之屬性鍵索引 `PUBLISH_HEADER`,鍵為 `'0'`、`'1'`、`'2'` 者命中,其餘得 `undefined`,故數字字串、`[1]`、包裝數字、bigint 僅 0、1、2 之值通過),對 `null`、`''`、`NaN`、`false`、`0n`(`qos || 0` 為 0)以 QoS 0 送出、對 `'1'`、`'2'`、`[1]`、`[2]`、`new Number(1)`、`new Number(2)`、`1n`、`2n` 以該 QoS 送出(皆靜默 resolve `done`);呼叫當下連線皆不中斷(與 `subscribe` 之 `qos` 無效使連線立即中斷者不同),**唯 `'0'`、`[0]`、`new Number(0)` 例外**(三者為真值而 `> 0` 為假):mqtt-packet 為其產生之封包畸形(`generate({ qos: '0' })` 得 `30 06 00 01 61 62`,剩餘長度 6 而其後只有 4 位元組),broker 多等 2 位元組而把同一連線上下一個封包之開頭併入,該筆被誤解為 payload 殘缺之 PUBLISH(server 端收到一筆空 payload),其後之解析錯亂使 broker 切斷連線、用戶端重連(`client-out` 1、`connect` 2、`close` 1;`'0'` 於修前鏡像 4 次皆重現,`[0]`、`new Number(0)` 各 1 次同,修後 0 次).尚未上線時,修前 `publish` 先等待上線才得上述結果.屬第三方套件內部行為,於本套件擋下,不向上游通報.
- 盤點:Grep `isQos\(` 於 `src/`(須 4:定義、`errTopicSub` 內 1、`errSubQos` 內 1、`publish` 內 1;R-CLIENT-07 之「須 3」為 ps1091b 當時);Grep `invalid qos: must be one of 0, 1, 2` 於 `src/`(須 4:程式 2〔`errSubQos`、`publish`〕、類別 JSDoc 2〔`publish` 段、`subscribe` 段〕);Grep `\.publish\(` 於 `src/`(須 3 處呼叫:`WPubsubClientComu.mjs` 2 + `WPubsubClient.mjs` 之 `client.publish` 1,另 JSDoc 範例 1,對照上表);`client.publish(` 之 `qos` 須為已過 `isQos` 之變數.
- 站點(2026-12-12):`src/WPubsubClient.mjs:97-99`(`isQos`)、`:460-499`(`publish`;topic 檢查在 `:467-469`,`qos` 檢查在 `:471-474`,`waitOnline()` 在 `:477`,送出在 `:489`)、JSDoc 在類別說明之 `publish` 段(`:153-156`).
- 測試:`test/api-pub-qos.test.mjs`(埠 8782)T-PUBQ-01(`qos` 為 0、1、2、`-0`、省略、`undefined` 照常發布,server 端收到之 `qos` 依序為 0、1、2、0、2、2,訂閱者收到,每則只一筆)、T-PUBQ-02[形式](33 種無效值各一案:reject 固定訊息、不同步拋出、其後 `connect`／`close`／`offline` 計數為 1／0／0、server 無 `client-out`、server 端自此 client 新增之 PUBLISH 只有其後之兩筆有效發布〔一筆 QoS 1 確認連線完好、一筆 QoS 2 為收尾——aedes 並行處理同一段 socket 資料內之封包,QoS 2 須先持久化,其 `publish` 事件可晚於其後之 QoS 1,收尾之 QoS 2 發布完成〔PUBCOMP〕後才數筆數,使以 QoS 2 誤送出之錯誤實作〔`'2'`、`[2]`、`new Number(2)`、`2n`〕亦被抓到〕)、03(讀取即拋錯之值同 reject)、04(topic 之檢查先於 `qos`:7 種無效 topic × `qos` 為 3 與 `null` 皆報 topic;`qos` 之檢查先於 msg 之處理:循環參考之 msg 配無效 `qos` 報 `qos`、配有效 `qos` 維持原生 `TypeError`)、05(尚未上線即 reject 不等待,topic 與 `qos` 皆無效報 topic;其後於同一埠起 broker 使之上線,server 只收到上線後之有效發布)、06(被拒後同一 client 之有效發布 0、1、2、省略各 3 輪與訂閱照常且順序不變).
- 殘餘(未修):循環參考、`BigInt` 等 `JSON.stringify` 拋錯者於 `qos` 有效時以原生 `TypeError` reject(晚於 1.0.118 起於呼叫當下即 reject,不等待上線,R-CLIENT-11),連線不中斷,不送出;`msg` 為 `undefined` 時 payload 為 `{}`(`msg` 欄位被 JSON 略去,接收端得 `''`,R-MSG-01).

### R-CLIENT-09 `clear()` 之完成不依賴連線存活,且其後不再重連(2026-12-17 新增,ps1280;承接 ps1282a 外審所指之兩個既有缺陷)

- 規則:
  1. 已連線者先送完在途之 QoS 1/2 發布才結束(`end(false)`);未連線(斷線中、連線建立中)或等候期間斷線者直接結束,不得永不返回.
  2. 尚未了結之本端 `publish` 由 `clear()` 以固定字串 `'client cleared'` reject(mqtt.js 強制結束後不再回呼其 callback;1.0.118 以前為 `Error('Connection closed')`).因連線中斷而由 mqtt.js reject 者不變.
  3. 於 `offline`、`reconnect` 監聽器內呼叫 `clear()` 亦不得再重連:mqtt.js 於該兩事件派發**之後**才建重連計時器／呼叫 `connect()`,監聽器內同步 `end()` 清不到,故延後至派發結束(microtask)才結束.
  4. 重複呼叫:`client.disconnecting` 為真者直接 `end()` 回呼,在途發布由先前者了結.
  5. 與 `opt.handleMessage` 之併用見 R-HANDLE-01 第 8 點.
  6. 供第 2 點用之中止清單:`publish` 了結時移出、`clear()` 放棄後清空,長時間執行不累積.
- why(依賴 mqtt `end(force, opts, cb)`;5.18.1 另改為未上線而連線尚未關閉時先銷毀該連線、待其關閉才呼叫回呼,下述之懸置情形不變):`force` 為否而 `outgoing` 非空時只等 `outgoingEmpty`,該事件僅於收到確認時派發(`handlers/ack.js`),斷線即永不派發;斷線中呼叫 `end(false)` 即懸置;`offline` 之後才建重連計時器,監聽器內 `end()` 清不到.升級 mqtt 時須跑本規則之測試.
- 盤點:Grep `client\.end\(` 於 `src/WPubsubClient.mjs`(僅 `endClient` 內);Grep `emitBeforeReconnect\(` 於該檔(須 2:`reconnect`、`offline`);Grep `sInflight\.add\(` 與 `sInflight\.delete\(` 各須 1(`publish`).
- 站點:`src/WPubsubClient.mjs`(`bBeforeReconnect`、`emitBeforeReconnect`、`sInflight`、`publish`、`endClient`、`clear`).
- 測試:`test/api-clear.test.mjs`(埠 8784)T-CL-01~10;T-CL-01~09(10 個 `it`,T-CL-01 分 qos 1、2)之修前紅為 9 failing、1 passing(T-CL-03 為既有之正常行為);T-CL-10(中止清單不累積,修前無此清單)以白箱取得清單(建構期間替換全域 `Set`).
- 原「刻意未改」(`clear()` 時仍在等待上線之 `subscribe`／`unsubscribe`／`publish` 等到逾時 201 s 才 reject)已於 2026-12-17(ps1300)改為立即 reject,見 R-CLIENT-10.

### R-CLIENT-10 `clear()` 須了結等待上線者並清除其計時器與監聽,其後之呼叫立即 reject;`clear()` 後行程自然結束(2026-12-17 新增,ps1300)

- 規則:
  1. `waitOnline` 為未上線者建立之等待(登記＋約 201 秒逾時計時器)存於 `waiters`(項為 `{ wake, abort }`;晚於 1.0.118 起合併原 `sWaiter` 與內部事件 `__online__`);了結(喚醒、逾時、`clear()` 中止,以及服務調用之請求了結時之 `job.release`〔即 `wake`,R-COMU-10〕)一律經同一個 `release`:`clearTimeout`、自 `waiters` 移除.
  2. `clear()`(含於 `offline`／`reconnect` 監聽器內呼叫而延後結束者,中止在 `clear()` 當下同步執行,不待延後之 `run`)逐一 `abort()` 全部等待者:`reject` 固定字串 `'exceeded attemptNum'`(`errWaitOnline`,與逾時同一值、非 Error)——不以 `unref` 代替清除,亦不使其永不了結.
  3. `clear()` 之後才呼叫(`bCleared` 為真)者,`waitOnline` 立即 `Promise.reject(errWaitOnline)`,不掛監聽、不建計時器(用戶端不再上線;否則再次拖住行程至多 201 秒).`bCleared` 宣告於 `online` 旁(原在處理函數區段)供兩處共用.
  4. `WPubsubClientComu` 之 `procSubscribe` 於 `bCleared` 為真時不記錄訂閱失敗(`clear()` 使尚未訂閱完之 func 之等待者 reject,其後各 func 亦立即 reject;非訂閱失敗,不得印 `subscribe topic[...] catch`).
  5. 已上線喚醒之等待者不受 `clear()` 影響(已自 `waiters` 移除).
  6. `clear()` 之後才呼叫者,於入口(引數檢查與序列化之前)以 `errCleared()` 判定:連線尚未關閉(`online` 仍為真,至 `close` 為止)者 reject 固定字串 `'client cleared'`,已關閉或未曾上線者 reject `'exceeded attemptNum'`,不論引數是否有效.於 `connect` 監聽器內同步 `clear()` 時已被喚醒之等待者,以及序列化 msg 時(`toJSON` 內)呼叫 `clear()` 者,於 `await waitOnline()` 之後再判一次 `bCleared`,同以 `'client cleared'` reject、不送出.1.0.118 以前由 mqtt.js 以 `Error('client disconnecting')` reject.
  7. 固定拒絕值一律為字串;因 `clear()` 而起者只有上列兩個字串,不得外漏 mqtt.js 之 Error.`WPubsubClientComu.reqServiceFunc` 於 `clear()` 之後一律 `'client cleared'`(R-COMU-06).
- why:ps1300 實測(修前 HEAD):離線用戶端 `subscribe` 後 `clear()` 於 394 ms 返回,該 `subscribe` 於 201087 ms 才 reject `'exceeded attemptNum'`,行程於 201088 ms 結束;`WPubsubClientComu` 離線者 2 個計時器(收件 topic 之訂閱與第一個 func 之訂閱),曾上線後離線之 `publish` 1 個;序列執行之整套測試(使用端之 mocha)於最後一案後多活約 200 秒.其餘關閉流程之計時器(`drop` 之 `tQuiet`／`tMax`、`pmTimeout`、`client.once('close')`)與伺服端 `clear()` 實測皆於 `clear()` 後清乾淨(`process.getActiveResourcesInfo()` 無殘留 `Timeout`).
- 行為變更(列需裁示,主控派工書明示「`clear()` 中止等待者」):修前 `clear()` 後仍在等待者等到逾時才 reject(R-CLIENT-02、R-CLIENT-09 原「刻意未改」);現改為 `clear()` 即 reject 同字串,reject 值不變、時點提前.無 `catch` 之呼叫端於 `clear()` 時得未處理之拒絕(與 R-CLIENT-09 第 2 點未了結之發布同).
- 盤點(2026-12-29 重核):Grep `waiters\.(add|delete)\(` 於 `src/WPubsubClient.mjs` 須各 1,Grep `\[\.\.\.waiters\]` 須 2(`connect` 之喚醒、`clear()` 之中止);Grep `errCleared\(\)` 須 3(`subscribe`、`unsubscribe`、`publish` 之入口第一步);Grep `Promise\.reject\(errClear\)` 須 3(`subscribe`、`unsubscribe`、`deliver` 於等待上線之後);Grep `setTimeout\(` 於 `src/` 須 7 命中,其中程式 5 處(`waitOnline` 之逾時、`endDrop` 與 `finish` 之 `tQuiet`、`planDrop` 之 `tMax`,與 `WPubsubClientComu` 之 1 ms 脫勾)、JSDoc 範例 2 處(`WPubsubClient.mjs`、`WPubsubServer.mjs`);`WPubsubClient.mjs` 之 4 處計時器各有對應之 `clearTimeout`(`release`、`cancelDrop`、`endDrop`、`handleMessage` 內之重設),新增計時器須同時有清除之路徑;**例外**:`WPubsubClientComu` 之 1 ms 脫勾計時器(`inner.onMessage` 內,不保存 handle、無清除路徑)——只 1 ms、不拖住行程,非本規則所指之成因;`clear()` 前 1 ms 內到達之訊息,仍會於 `clear()` 後執行其 `procFun` 與回覆(回覆之 `publish` reject,於 console 記一行),為既有行為、本輪不改(列〈已知缺口〉);Grep `reject\(errWaitOnline\)` 須 2(`waitOnline` 內 `Promise.reject` 1、`abort` 內 1),`errCleared` 另回傳它 1.
- 站點:`src/WPubsubClient.mjs`(`bCleared`、`errWaitOnline`、`errClear`、`errCleared`、`waiters`、`waitOnline`、`clear`)、`src/WPubsubClientComu.mjs`(`procSubscribe` 之 `catch`).
- 測試:`test/api-clear-waiters.test.mjs`(埠 8786)T-CW-01~13(14 個 `it`,T-CW-10 分 qos 1、2)與 `test/tools/childClearExit.mjs`:T-CW-01(`clear()` 當下三種等待者立即 reject、監聽歸零、長計時器皆被清)、02(`clear()` 後之呼叫立即 reject、無新計時器)、03(曾上線後離線之等待者)、04(已喚醒者不受影響;其計時器被 `clearTimeout` 之次數於喚醒時為 1、其後 `clear()` 仍為 1,證已了結者自 `sWaiter` 移除,殺 mutcheck 之 `sWaiter.delete(abort)` 兩項存活)、05~08(子行程不呼叫 `process.exit`,自 RESULT 行起 5000 ms 內自然結束;離線用戶端、broker 關閉後、離線之服務調用、已連線之服務調用)、09(埠被占用之伺服端 `clear()` 即返回、自然結束)、10(首次訂閱前發布之訊息不送達之設計事實,qos 1、2)、11(已連線時 `clear()` 之後、`close` 之前才呼叫者:不懸置,立即 reject `'client cleared'`〔1.0.118 以前為 mqtt.js 之 `Error('client disconnecting')`〕,不掛計時器)、12(離線之等待者存在時於 `offline` 監聽器內呼叫 `clear()`:等待者皆立即 reject、計時器與監聽皆清、不再重連;釘住第 2 點)、13(離線之等待者於 `connect` 監聽器內同步 `clear()`:已被喚醒者 reject `'client cleared'`、不懸置)、14(見 R-COMU-09)、15(位址解析未完成之伺服端 `clear()` 後行程自然結束,R-BROKER-12);第 6 點之「不論引數是否有效」另見 `test/api-publish-guard.test.mjs` T-PG-03~06、20(`close` 監聽器內呼叫者屬連線已關閉).修前(HEAD 鏡像根)7 failing(T-CW-01、02、03、05、06、07、12)、7 passing(T-CW-04、08、09、10×2、11、13 為行為保持);修後 14 passing(新檔單獨於全機 CPU 滿載〔低於標準優先權之燃燒行程 8 個〕下連跑 6 次亦皆 14 passing,期間 `msExit` 之 5000 ms 與 `clearMs` 之 3000 ms 門檻未觸發).

### R-CLIENT-11 `publish` 送出者為呼叫當下之內容(2026-12-29 新增,ps1765)

- 規則:`publish` 之檢查與編碼一律先於 `await waitOnline()`,次序為:已 `clear()` → `topic`(R-CLIENT-03、R-CLIENT-13) → `qos`(R-CLIENT-08) → `encodeMsg(msg)` → 封包大小(R-CLIENT-12) → 等上線 → 再判 `bCleared` → 送出.等待期間改寫 `msg` 不影響送出者;不可序列化者(循環、BigInt、`toJSON` 拋錯)立即以 `JSON.stringify` 之原錯誤 reject,不待上線.`subscribe`、`unsubscribe` 之引數以 `snapTopic` 取副本(R-CLIENT-04),遺囑非本套件之選項(用戶端不提供),無同形站點.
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
- 測試:`test/api-raw-payload.test.mjs` T-RAW-01(7 種他方內容,三處一致、主控台無輸出)、02(本套件發布者不帶 `raw`)、03(他方以本套件格式發布)、04、05、05b(副本:改寫鍵或就地改寫位元組皆不影響他處)、06(只在 `message` 監聽器與處理函數並存時多複製一次).
