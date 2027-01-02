# 規則帳本

本檔為套件設計與開發階段之規則帳本,為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.

現況(各功能做到哪裡、已知缺口)見 `sgud/state/state.md`;累積經驗見 `sgud/exp/experience.md`.

## 分冊索引

2026-12-26 起依類型分冊(只搬移,條號、節號、標題與內容不變).他處所引之「rulebook.md 之某條」依下表找到所在之檔.新增規則時編號續用、寫入所屬分冊,並更新本表.

| 檔 | 內容 | 條號或節 |
|---|---|---|
| `rulebook.md`(本檔) | 總說明、分冊索引、破壞性與非破壞性變更紀錄 | 〈三、破壞性變更紀錄〉、〈四、變更紀錄〉 |
| `rulebook_broker.md` | broker 之建立與關閉、收路徑之選項、連續發布、訂閱數與資料量上限、保留訊息、遺囑、大量待派發訊息、重疊過濾式之訂閱索引、待送之資料沒有進度之連線、未設驗證之提示 | R-ARCH-01～R-ARCH-06、R-BROKER-05～R-BROKER-15、R-AUTH-02 |
| `rulebook_comu.md` | 服務調用之登記、`funcs` 為空、逾時、必須參數與未知回應、topic 分離、提供服務端之等待、已了結者不再送出 | R-COMU-01、R-COMU-02、R-COMU-06～R-COMU-10 |
| `rulebook_comu_encode.md` | 服務調用之傳輸值:resolve／reject 值之傳回、編碼與憑證遮罩、不可序列化者之 reject | R-COMU-03～R-COMU-05 |
| `rulebook_session.md` | session 依 clientId 之有無而定、無 session 之重連使等待中之請求 reject;QoS 2 往返中斷後之處理次數;`opt.handleMessage` 成功後才向 broker 確認(測試項目 T-HM) | R-SESS-01、R-SESS-02、R-HANDLE-01 |
| `rulebook_client.md` | 等待上線、`clear()`、未獲接受即中斷之通知 | R-CLIENT-02、R-CLIENT-09、R-CLIENT-10、R-CLIENT-14 |
| `rulebook_client_args.md` | 用戶端之引數:`publish` 之 topic 須為可發布之主題、`unsubscribe` 與 `subscribe` 之引數型別、`publish` 之 `qos` | R-CLIENT-03、R-CLIENT-06～R-CLIENT-08 |
| `rulebook_client_message.md` | 用戶端送出之內容:topic 與 `opt.token` 至多 65535 位元組、送出者為呼叫當下之內容、訊息大小上限 `opt.maxMessageBytes`、寫入 MQTT 字串欄位者須為格式正確之字串、訊息內容之格式與 `raw` | R-CLIENT-04、R-CLIENT-05、R-CLIENT-11～R-CLIENT-13、R-MSG-01 |
| `rulebook_option.md` | opt 檢測、console 不含憑證、事件監聽器隔離、內部不依賴對外事件物件 | R-OPT-01、R-OPT-02、R-OPT-04、R-OPT-06、R-OPT-07、R-LOG-01、R-EVENT-01～R-EVENT-06 |
| `rulebook_test.md` | 測試項目(含 R-BROKER-01～R-BROKER-03、R-AUTH-01、R-PERSIST、R-RECONNECT、R-CLIENT-01)、埠與資料夾分配、改動範圍 → 測試檔、測試所依之行為 | 〈埠與資料夾分配〉、〈改動範圍 → 測試檔〉、〈測試所依之行為〉 |
| `rulebook_mutcheck.md` | 機械變異檢查(`mutcheck`)之作法、結果與存活者之處置 | 〈機械變異檢查〉 |

## 一、程式規則(broker 與持久化)

本節各條已分冊,所在之檔見〈分冊索引〉.

## 一之二、程式規則(opt 檢測、服務調用與 console;2026-12-04 新增,ps894)

本節各條已分冊,所在之檔見〈分冊索引〉.

## 三、破壞性變更紀錄

本節與〈四〉所引 README 之〈Breaking changes …〉〈Fixes …〉〈Earlier upgrade notes …〉各節,已於 2027-01-02 併為〈Upgrading〉之一張表,依版本查.

- 2027-01-02(晚於 1.0.122):①待送給用戶端之資料連續 `opt.stallTimeoutMs` 毫秒(預設 20000)沒有進度之連線即中斷,有進度者不論送多久皆不中斷(原為 aedes 之 `drainTimeout`:60 秒內未全部排空即中斷;R-BROKER-15).②`opt.storage` 含 NUL 字元者拒絕建構(原於開庫時以 `broker-error` 通知;R-ARCH-06).③用戶端之連線未獲接受即中斷者,每一段連不上之期間另以 `error` 事件通知一次(原只有 `close`;R-CLIENT-14).④`opt.url` 之主機為 `[IPv6]` 者可用於 `ws`、`wss`(原無法連線),`ssl`、`tls` 不再由本套件改寫(連線方式不變;R-OPT-04).
- 2027-01-01(晚於 1.0.121,ps1583):①改用 aedes 2.2.1(原 2.1.0).對外 API、選項、事件與訊息文字不變;使用端可觀察之差異:QoS 2 之 PUBLISH 後不等 PUBREC 即斷線者可能不送達(他方用戶端);固定 `clientId` 之未完成 QoS 2 往返跨連線累計,至 1000 即拒絕(R-SESS-02);只有未完成往返而無訂閱者重連之 `sessionPresent` 為 `true`;重疊過濾式之在線送達取相符者中最高之 QoS;屬性重複之 MQTT 5 CONNECT 得 0x82(R-BROKER-07).②`opt.storage` 之相對路徑於建構當下定為絕對路徑(原依開庫當下之工作目錄;R-ARCH-06).③持久 session 以重疊過濾式訂閱者不再漏送、重送或被中斷連線(R-BROKER-14).`README.md`〈Breaking changes (aedes 2.2 and the storage path, versions after 1.0.121)〉.
- 2026-12-31(晚於 1.0.120,fi1952):①重連而 broker 未保留 session 時,只有已送出之請求 reject `'connection lost'`,尚未送出者續等並於上線時送出一次(原以斷線時是否在等待為準;R-SESS-01、R-COMU-10).②讀取引數或序列化期間呼叫 `clear()` 者一律 reject `'client cleared'`(`publish`、`subscribe`、`unsubscribe`;原依是否上線、大小、是否有效而異;R-CLIENT-10 第 6 點).③請求逾時者 `optReq.onTrace` 之 `settle` 事件 `by` 為 `'timeout'`(1.0.120 為 `'pm'`;R-COMU-06).④覆寫 `emit` 而沒有 `message` 監聽器者,事件與 `opt.handleMessage` 之 `raw` 亦各為一份(R-HANDLE-01 第 3 點).詳見 `README.md`〈Breaking changes (requests not sent yet, `clear()` while an argument is read, versions after 1.0.120)〉.
- 2026-12-29(晚於 1.0.119,ps1925):①服務調用之請求一經拒絕即不再送出:等待上線者與(broker 未保留 session 時)已送出而未獲確認者皆同,並立即釋放其計時器(原只涵蓋等待上線中逾時者;R-COMU-10).broker 保留 session 者仍可能於重連後送達一次.一般 `publish` 之重送不變.②服務調用之請求與回應不再經回傳物件之 `publish` 方法送出(覆寫該方法者觀察不到;R-CLIENT-12),線上內容不變.③`message` 事件與 `opt.handleMessage` 之 `raw` 各為一份位元組(R-HANDLE-01 第 3 點).詳見 `README.md`〈Breaking changes (rejected service requests and `raw`, versions after 1.0.119)〉.
- 2026-12-29(晚於 1.0.118,ps1765):①因 `clear()` 而起之 reject 值一律為字串 `'client cleared'`(原為 `Error('client disconnecting')`、`Error('Connection closed')`;連線中斷所致者不變),`clear()` 之後之呼叫先於引數檢查即 reject(R-CLIENT-09、R-CLIENT-10、R-COMU-06).②兩個用戶端新增 `opt.maxMessageBytes`,預設 104857600(原不限),超過者該次發布 reject、不送出(R-CLIENT-12).③`publish` 送出呼叫當下之內容,不可序列化者立即 reject(原皆待上線;R-CLIENT-11).④非本套件格式之訊息另帶 `raw`,解析錯誤不再輸出於主控台(R-MSG-01).⑤寫入 MQTT 字串欄位者含未配對之代理碼元即拒絕(R-CLIENT-13).⑥`WPubsubServer.clear()` 只收尾一次、一步失敗仍做完其後各步、先等監聽有結果,其後不派發 `server-listen`(R-BROKER-12).⑦服務調用:Error 之 `toJSON` 不再被呼叫、`__proto__` 鍵照送、逾時而尚未送出之請求不再送出(R-COMU-04、R-COMU-06);移除事件監聽器或自行派發事件不影響內部運作(R-EVENT-06).詳見 `README.md`〈Breaking changes (fixed reject values, client message size, foreign payloads and server `clear()`, versions after 1.0.118)〉.
- 2026-12-24(晚於 1.0.115):①`WPubsubServer` 未設 `tokens` 者啟動時固定輸出一次警告(原無;放行不變).②用戶端送來之單一封包上限 `opt.maxMessageBytes`,預設 104857600(原不限),超過即中斷連線;通過驗證前另有固定上限 524288 位元組與 4096 次讀取(只計 CONNECT 本身).③`WPubsubClientComu` 之提供端:無 `procFun` 監聽器立即回覆 `'no procFun listener'`、逾本端 `opt.timeout` 未了結之 `pm` 回覆 `'procFun timeout'`(原皆不回覆);執行逾 5 分鐘之服務須加大提供端之 `opt.timeout` 或設 `0`.④`opt.debug` 為 `true` 時提示未宣告之選項鍵.詳見 `README.md`〈Breaking changes (startup notice, message size limits and service replies, versions after 1.0.115)〉與 R-AUTH-02、R-OPT-07、R-BROKER-11、R-COMU-09.
- 2026-12-20(晚於 1.0.113,排程第 1423 項 pb1423):遺囑主題為空字串或含 `#`、`+`(非合法主題名),或超過 100 層之 CONNECT,改以 CONNACK returnCode 5 拒絕並以 `broker-error` 通知(原接受;前者異常斷線時照發、`#` 訂閱者收到字面主題,後者異常斷線時靜默丟棄);storage 內此類舊遺囑於清理時移除並回報(原主題非法者照發).帶此類遺囑之用戶端須改其遺囑主題.`README.md`〈Breaking changes (will messages, versions after 1.0.113)〉與 R-BROKER-10.
- 2026-12-17(1.0.106 之後,ps1280):改用 aedes 2.1.0(原 1.2.0;修 GHSA-7rcr-g932-x8pv、GHSA-mc7q-4fqm-xcc7、GHSA-c2x5-2w4r-hm72、GHSA-pxv9-wgpm-p888),`mqtt-packet` 10;**須 Node.js ≥ 22.19**(`package.json` 之 `engines`);`WPubsubServer` 新增 `opt.maxSubscriptions`,**預設 1000**(原不限;超過者 SUBACK 128),給了而無效即拒絕建構;MQTT 5 之連線拒絕(與 1.x 之可觀察行為相同);`clear()` 於斷線中不再永不返回、`offline`／`reconnect` 監聽器內呼叫不再重連,未了結之 `publish` 以 `Error('Connection closed')` reject(原懸置);儲存格式相容(1.2.0 寫入之 LevelDB 由 2.1.0 讀出,離線之 QoS 1/2 實測送達).詳見 `README.md`〈Breaking changes (aedes 2.x and subscription limit, versions after 1.0.106)〉與 R-BROKER-06、R-BROKER-07、R-CLIENT-09.
- 2026-11-09:改用 aedes 1.2.0(原 0.51.3;0.x 無安全公告回補,見 `sgud/exp/experience.md`).對外 API 無簽名變更;須 Node.js ≥ 20(UMD 載入 ESM-only 之 aedes 另須 ≥ 20.19 / 22.12);`clear()` 現在亦關閉資料庫;broker 啟動失敗改發 `broker-error`.詳見 `README.md`〈Earlier upgrade notes (server moved from aedes 0.51 to 1.2)〉.
- 2026-12-04(1.0.87 之後):`WPubsubServer` 之 `tokens`、`storage` 與 `WPubsubClient`/`WPubsubClientComu` 之 `url`、`token` 給了而無效,以及非一般物件之 `opt`,建構即同步拋錯(原靜默改用預設;`tokens` 原型別不對即全部放行).是否驗證與白名單於建構時定案(原清空陣列即全部放行);兩建構子之 `port` 給了而無效即拒絕(原 `0`／非整數取 8080、`'0x10'` 為 16、`70000` 拋 `ERR_SOCKET_BAD_PORT`);client `url` 須恰為 `<協定>://<主機>` 且協定限 7 種、不得帶帳密/埠/路徑/查詢(R-OPT-04);`timeReconnect` 超過 2147483647 改用預設(原退化為 1 ms 重連);`funcs` 為空不再呼叫 `subscribe([])`.詳見 `README.md`〈Breaking changes〉與 R-OPT-01、R-OPT-02、R-OPT-04.
- 2026-12-05(1.0.89 之後,排程第 901 項):`WPubsubClientComu.reqServiceFunc` 之輸入、成功值與拒絕值改以 JSON 編碼傳輸(線上格式不變,新舊版互通)——任何深度之 Error 變一般物件(不含 stack,自定義 `toJSON` 不採用),拒絕值整份與任何深度之 Error 之憑證遮成 `***`;不可序列化者以固定字串 reject(原懸置或原生 TypeError);請求預設 300000 ms 逾時(`opt.timeout`,每次呼叫 `optReq.timeout` 覆蓋,`0` 不逾時;原無逾時);`clear()` 使等待者 reject `'client cleared'`、其後呼叫立即 reject;`serviceName`／`func`／組出之 topic 與 `publish` 之 topic 無效即固定訊息 reject(原無限重連且 `clear()` 永不返回);訂閱失敗即 reject 不發布;有等待者之未知回應 reject `'invalid response'`;`invalid mode` 不再帶值;`publish` 之二進位 payload 不保留(經 JSON)。詳見 `README.md`〈Breaking changes (service calls)〉與 R-COMU-03~07、R-CLIENT-03.
- 2026-12-09(1.0.97 之後,排程第 1024 項第 1 批):事件監聽器彼此隔離,監聽器拋錯或其 Promise 被 reject 不再成 uncaughtException／unhandledRejection、不再中止其後之監聽器(`procFun` 之同步拋錯仍中止其後者);用戶端以 `error` 事件交出原值、伺服端以 `evEmit` 預設通報,皆無監聽者時只印安全摘要;`procFun` 之 async 拒絕改回覆錯誤、已回覆後再拋錯以先前回覆為準、拋出值另於服務端通報.詳見 `README.md`〈Breaking changes (event listeners)〉與 R-EVENT-01~05.
- 2026-12-11(1.0.100 之後,排程第 927 項 ps927b):服務調用之協定改變且**無相容層**(提供者與呼叫端須同版):呼叫端不再訂閱請求 topic,改訂閱 `wpubsub/res/<clientId>`,請求帶 `replyTo`,提供者只回覆至有效之 `replyTo`(無效者不執行、記錄 `invalid replyTo`);`serviceName` 不得以 `wpubsub/` 開頭(建構拋錯、`reqServiceFunc` reject);`opt.clientId` 改嚴格(給了而非非空字串或含 `+`／`#`／`/` 即拒絕建構;原改用自動產生);未給 clientId 者改 clean session(短暫斷線不補收;原持久 session 而結束後成死 session);無 session 之重連使斷線前之等待者 reject `'connection lost'`(原等至逾時);舊 storage 內之 session 不清理(建議升版時清空 storage).另新增 server `opt.host`(給了而無效即拒絕建構),`server-listen` 事件另帶 `address`.詳見 `README.md`〈Breaking changes (service call isolation and sessions)〉與 R-COMU-08、R-SESS-01、R-OPT-02、R-OPT-06.
- 2026-12-12(1.0.101 之後,排程第 1082 項 ps1082):`subscribe`、`unsubscribe` 任一主題逾 65535 位元組即 reject 固定字串(原回原生 `TypeError`、連線卡死、行程於斷線時結束),引數改取呼叫當下之副本;`opt.clientId` 逾 65523 位元組即拒絕建構(原 `WPubsubClient` 接受 65524~65535 者可用於一般發布訂閱);`funcs` 組出之超長請求 topic 不訂閱並記錄(原使行程結束).詳見 `README.md`〈Breaking changes (length limits, versions after 1.0.101)〉與 R-CLIENT-04、R-OPT-02.
- 2026-12-12(1.0.102 之後,排程第 1091 項 ps1091):`opt.token` 之 UTF-8 逾 65535 位元組即拒絕建構(同步拋 `invalid opt.token: must be a string of at most 65535 bytes`,不含值;原建構拋原生 `TypeError`、其後約 30 秒因重連計時器再編碼 CONNECT 而使行程結束),非字串之 `token` 之拒絕訊息同步改為此新訊息(原 `invalid opt.token: must be a string`);`unsubscribe` 引數改只收非空字串或非空字串之陣列,其他型別(含 `{ 主題: { qos } }` 物件)、空字串、陣列之無效項即 reject 固定訊息、不送出(原物件形式使連線中斷:該呼叫 reject `Connection closed` 且隨後重連、訂閱未取消).詳見 `README.md`〈Breaking changes (token length, subscribe, unsubscribe and publish arguments, versions after 1.0.102)〉(2026-12-12 ps1091c 由 `token length, subscribe and unsubscribe arguments` 改名,加入 `publish` 之 `qos`)與 R-CLIENT-05、R-CLIENT-06、R-OPT-02.
- 2026-12-12(1.0.102 之後,排程第 1091b 項 ps1091b,與上一項同版本):`subscribe` 之引數改只收非空字串、非空字串之陣列與 `{ 主題: { qos } }` 之一般物件(各主題之值須為一般物件且其 `qos` 為 0、1、2),第 2 引數 `qos` 於字串與陣列形式須為 0、1、2;其他(空字串、包裝字串、類陣列物件、陣列之無效項、物件之空鍵或無效之值、`null`、`undefined`、`Date`、`Map`、`Set`、類別實例等)於等待上線前 reject 固定訊息、不送出、連線不中斷(原 `''`、包裝字串、類陣列物件、含 `''` 之陣列、物件之空鍵或無效之值使連線被中斷且因 session 重送訂閱而反覆重連,`null` 與陣列之非字串項為原生 `TypeError`,其餘為 `Invalid topic empty_topic_list`).**修前可用而改拒絕者**:`qos` 為 `3`、`-1`、`1.5`、`NaN`(原靜默以 QoS 0 訂閱)、物件形式某項之值為 `null` 或 `undefined`(原改用第 2 引數為 `qos`)、類別實例形式之主題物件;`[]`、`{}`、僅有 `resubscribe` 之物件維持 mqtt.js 之 `Error('Invalid topic empty_topic_list')`.`subscribe` 之引數亦取呼叫當下之副本,各主題之選項物件亦複製一層.有效輸入之行為與協定不變.詳見 `README.md` 同節與 R-CLIENT-07.
- 2026-12-12(1.0.102 之後,排程第 1091c 項 ps1091c,與上兩項同版本):`publish` 之第 3 引數 `qos` 改只收 0、1、2(未給或 `undefined` 為 2),其餘於等待上線前 reject `invalid qos: must be one of 0, 1, 2`、不送出、連線不中斷(原 `3`、`-1`、`1.5`、`true`、`{}`、函數、`'x'`、`'3'` 等為原生 `TypeError`;`null`、`''`、`NaN`、`false`、`0n`、`'1'`、`'2'`、`[1]`、`[2]`、`new Number(1)`、`new Number(2)`、`1n`、`2n` 靜默 resolve 並照常送出;`'0'`、`[0]`、`new Number(0)` 靜默 resolve 但封包畸形而未送達).**修前可用而改拒絕者**:後二類.有效輸入之行為與協定不變.詳見 `README.md` 同節與 R-CLIENT-08.
- 2026-12-15(1.0.104 之後,排程第 1221 項):`WPubsubServer` 之 `opt.tokens` 含存取器元素者拒絕建構(`invalid opt.tokens[i]: must be a readable value`,不呼叫該存取器;原會呼叫並收其回傳值,拋錯者之訊息原為 `must be a readable array`).

## 四、變更紀錄(非破壞性)

- 2026-12-20(晚於 1.0.113,pb1423,R-BROKER-10):清理端移除發不出之遺囑失敗時,只以 `broker-error` 交出原錯誤,不再同時回報 `will message dropped: …`(原紀錄仍在卻回報已移除),移除成功該輪才回報.事件名稱與引數不變.`README.md`〈Breaking changes (will messages, versions after 1.0.113)〉.

- 2026-12-20(晚於 1.0.111,ps1290,R-BROKER-08):`WPubsubServer` 之保留訊息讀取失敗改以 `broker-error` 交出(拋出值為原錯誤),該次訂閱之保留訊息中止送達,訂閱照常;原為 `uncaughtException` 使行程結束.事件名稱、引數與公開介面不變;`broker-error` 之既有來源新增一種.`README.md`〈Fixes (server, versions after 1.0.111)〉.
- 2026-12-20(晚於 1.0.111,ps1290c,R-BROKER-10):遺囑主題以 `$SYS/` 開頭(授權必拒)之連線改以 CONNACK returnCode 5 拒絕(原接受);storage 內發不出之遺囑於清理時移除並以 `broker-error` 通知;清理中之發布失敗改以 `broker-error` 交出、紀錄保留到下一輪(原兩者皆使行程結束).事件名稱與公開介面不變.`README.md`〈Fixes (server, versions after 1.0.111)〉.
- 2026-12-20(晚於 1.0.111,ps1290b,R-BROKER-09):`delWill` 之拒絕改以 `broker-error` 交出(拋出值為原錯誤)並視為無舊遺囑,連線與斷線照常;原於 CONNECT 時為 `unhandledRejection` 使行程結束,正常斷線時靜默,`_clearWills` 中任一失敗中止該批(經 aedes `emit('error')`).同一事件名稱與引數.
