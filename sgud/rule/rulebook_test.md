# 規則帳本:測試規則

本檔為 `rulebook.md` 之分冊(2026-12-26 起,只搬移),總說明與〈分冊索引〉見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依〈分冊索引〉找到所在之檔.

## 二、測試規則(由規格產出之測試項目)

測試皆為本機起 broker 與 client、不連外之整合測試;以事件同步,不以固定延時偵測(僅以逾時防懸置);臨時資料放 `test/_tmp/<案名>/`,由 `before`/`after` 清除;輔助放 `test/tools/pubsubTestHelper.mjs`(不帶 `.test.`).

| 規則 | 描述 | 測試檔(`it` 標題以規則編號開頭) |
|---|---|---|
| R-BROKER-01 | QoS 0/1/2 發布皆送達訂閱者,主題與內容(字串/數字/物件)一致,server 端 publish/subscribe/client-in 事件正確 | `test/api-roundtrip.test.mjs` |
| R-BROKER-02 | 未訂閱之主題(含子層級)不送達 | `test/api-roundtrip.test.mjs` |
| R-BROKER-03 | unsubscribe 後不再收到 | `test/api-roundtrip.test.mjs` |
| R-AUTH-01 | token 錯誤或空者被拒:`error`『Connection refused: Bad username or password』後 `close`,不 connect(mqtt 5.16 實測不自動重連),server 無 client-in | `test/api-roundtrip.test.mjs` |
| R-PERSIST-01 | client 離線期間之 QoS1/2 於同 clientId 重連後依序補收且不需 subscribe,QoS0 不補收 | `test/api-persistence.test.mjs` |
| R-PERSIST-02 | 資料寫入 storage;broker 關閉、同 storage 重啟後離線訊息與訂閱關係仍在 | `test/api-persistence.test.mjs` |
| R-PERSIST-03 | storage 被另一 server 占用時,後啟動者發 `broker-error`、連線被關、不崩潰,先啟動者不受影響,`clear()` 可結束 | `test/api-persistence.test.mjs` |
| R-RECONNECT-01 | broker 關閉後以同 storage 重啟,client 自動重連(connect)並可再收發、再訂閱 | `test/api-restart.test.mjs` |
| R-RECONNECT-02 | 以全新 storage 重啟(無舊 session),client 重連後自動重新訂閱,可再收發 | `test/api-restart.test.mjs` |
| R-BROKER-04a/b/c/d | 以 `__proto__`、`constructor`、`toString`、`hasOwnProperty`、`valueOf`、`prototype` 為 clientId、完整 topic、重複 clientId 取代連線,broker 不崩潰且一般連線仍可用,無 uncaughtException、無 broker-error(驗 GHSA-52qw-whmv-87c5 修補) | `test/api-proto-key.test.mjs` |
| R-CLIENT-01 | 見 R-ARCH-05;另有「持久化寫入變慢之模擬負載」變體(output 訊息之寫入延遲 150 ms,使較早發布者被超車) | `test/api-proto-key.test.mjs` |
| R-COMU-01a/b | 見 R-COMU-01 | `test/api-comu.test.mjs` |
| R-CLIENT-02a~i | 見 R-CLIENT-02(connect 前呼叫之完成不受輪詢量化、已 online 不等待、多等待者全喚醒、無洩漏、逾時語意不變、斷線重連期間、不依賴使用者之 connect 監聽器) | `test/api-client-online.test.mjs` |
| R-BROKER-05a/b/c/d/e | 見 R-BROKER-05(連續發布超車不遺失、重疊訂閱不重複、QoS0 降級、大量訊息) | `test/api-broker-order.test.mjs` |
| R-OPT-01a~f、02a~c、03a~d、04a~b、05a~f、R-COMU-02、R-COMU-03、R-LOG-01 | 見上列各條(opt 檢測與拒絕建構、無副作用、放行行為不變、`funcs` 空、reject 值傳遞、console 不含憑證) | `test/api-opt.test.mjs` |
| R-COMU-04a~o | 見 R-COMU-04(Error 轉一般物件、不含 stack、自定義 `toJSON` 不採用、其他自有屬性保留、憑證遮罩與不遮之範圍、JSON 語意、Error 之判定、含憑證之 `DOMException`) | `test/api-comu-rpc.test.mjs` |
| R-COMU-05a~l | 見 R-COMU-05(不可序列化之 input／resolve／reject 固定訊息、console 只含本地 func 名、退回基本欄位之 `code`、同一 Error 只轉換一次) | `test/api-comu-rpc.test.mjs` |
| R-COMU-06a~p | 見 R-COMU-06(逾時預設與覆蓋、事件序、假時鐘、清理、clear、建構值、`onTrace` 回調、QoS 2、`timeout` 為 `0`／`1`、各種了結方式無未處理之拒絕) | `test/api-comu-rpc.test.mjs` |
| R-COMU-07a~l | 見 R-COMU-07(參數與萬用字元位置、訂閱與發布失敗、未知回應、`func`／`state` 缺漏、無等待者與服務端之記錄、自己調用自己、收件 topic 上之 `mode:'input'`) | `test/api-comu-rpc.test.mjs` |
| R-CLIENT-03a~c | 見 R-CLIENT-03(publish 之 topic 檢測;有效邊界;萬用字元在頭尾與單獨) | `test/api-comu-rpc.test.mjs` |
| R-CLIENT-03d~f | 見 R-CLIENT-03(`chkTopicPub` 單元:萬用字元位置、非字串與空字串、位元組邊界) | `test/unit-chk-topic-pub.test.mjs` |
| T-TOPIC-01~08 | 見 R-CLIENT-04(超長 topic 於各入口拒絕、65535 邊界、陣列與物件形式、副本、子行程不崩潰) | `test/api-topic-limit.test.mjs` |
| T-CID-01~03 | 見 R-OPT-02、R-CLIENT-04(`chkClientId` 單元:無效值、有效值、65523／65524 邊界) | `test/unit-chk-client-id.test.mjs` |
| T-TOKEN-01~04 | 見 R-CLIENT-05(`opt.token` 逾 65535 位元組拒絕建構、65535 邊界、`WPubsubClientComu` 同規則、子行程於 Node 預設行為下不使行程結束) | `test/api-token-limit.test.mjs` |
| T-UNSUB-01~05 | 見 R-CLIENT-06(`unsubscribe` 引數型別:非字串非陣列、空字串、陣列之無效項、有效者照常、未上線即 reject、讀取即拋錯之引數;皆不中斷連線) | `test/api-unsub-arg.test.mjs` |
| T-SUB-01~08 | 見 R-CLIENT-07(`subscribe` 引數型別:非字串非陣列非一般物件、空字串與陣列之無效項、物件形式之空鍵與無效之值或 `qos`、第 2 引數 `qos`、有效者照常且確已生效與 `[]`／`{}` 維持 mqtt.js 之 Error、未上線即 reject 且不於其後上線時送出、未上線期間改寫選項不影響送出者、讀取即拋錯之引數;皆不中斷連線) | `test/api-sub-arg.test.mjs` |
| T-PUBQ-01~06 | 見 R-CLIENT-08(`publish` 之 `qos`:0、1、2、`-0`、省略、`undefined` 照常且 server 端收到之 `qos` 正確、33 種無效值各 reject 固定訊息且不送出、讀取即拋錯之值、topic 之檢查先於 `qos` 且 `qos` 先於 msg 之處理、未上線即 reject 且不於其後上線時送出、被拒後同一 client 之發布與訂閱照常;皆不中斷連線) | `test/api-pub-qos.test.mjs` |
| R-EVENT-01a~i、02a~g、03a~g、04a~c、05a~h | 見 R-EVENT-01~05(監聽器隔離與通報;01、02 以子行程在 Node 預設行為下驗) | `test/api-listener-isolation.test.mjs` |
| T-OPT-CID-01/02、T-HOST-01~04、T-COMU-SVC-01a | 見 R-OPT-02(`clientId` 嚴格讀取)、R-OPT-06(`opt.host`)、R-COMU-08(建構之保留前綴) | `test/api-opt.test.mjs` |
| T-COMU-ISO-01~03、T-COMU-REPLY-01、T-COMU-SVC-01b、T-COMU-INBOX-01 | 見 R-COMU-08(呼叫端互不可見、訂閱分離、信任邊界之記錄、`replyTo` 驗證、`reqServiceFunc` 之保留前綴、`clientId` 長度上限與收件 topic) | `test/api-comu-iso.test.mjs` |
| T-SESS-01~08 | 見 R-SESS-01(clean session、死 session 不排隊、持久 session 只留收件 topic、不補收、`'connection lost'`、有給 clientId 而 broker 遺失 session、未給 clientId 之提供者為 clean)、R-COMU-08(T-SESS-06:收件 topic 之訂閱被拒後重試) | `test/api-session.test.mjs` |
| T-HM-01~24 | 見 R-HANDLE-01(`opt.handleMessage`:讀取與型別、依序處理、成功才確認、失敗重連重送、`clear()`、`WPubsubClientComu` 拒收、舊呼叫之確認、確認後刪除紀錄) | `test/api-handle-msg.test.mjs` |
| T-CL-01~10 | 見 R-CLIENT-09(`clear()`:斷線後在途發布、等候期間斷線、已連線仍先送完、`offline`／`reconnect` 監聽器內呼叫不再重連、連線建立中、與 `handleMessage` 併用、等候訂閱確認期間斷線、中止清單不累積) | `test/api-clear.test.mjs` |
| T-SUBMAX-01~07、T-AUTHZ-01/02、T-VER-01 | 見 R-BROKER-06(訂閱上限與授權回呼)、R-BROKER-07(MQTT 版本) | `test/api-sub-limit.test.mjs` |
| R-PERSIST-04、05 | broker 重啟後離線之 QoS 2 依序各一次補收;已送達未確認之 QoS 1(`handleMessage` 處理中)重啟後重送,確認後自持久化移除 | `test/api-persistence.test.mjs` |
| T-RET-01~05 | 見 R-BROKER-08(`clear()` 時讀取未完、紀錄無法解碼、無監聽者亦不結束行程、兩種串流皆交出原錯誤、保留訊息照常送達) | `test/api-retained-error.test.mjs` |
| T-WILL-01~05 | 見 R-BROKER-09(`clear()` 時連線仍在建立、遺囑紀錄無法解碼、無監聽者亦不結束行程、回傳值、遺囑行為照舊) | `test/api-will-error.test.mjs` |
| T-SWEEP-01~10 | 見 R-BROKER-10(清理時發不出者移除後回報、授權過者〔含恰 100 層〕照常發布、本伺服端之紀錄不動、使用端自訂授權〔任意主題;client 引數與 `this` 同 aedes〕、發布失敗保留到下一輪且不影響他筆刪除、CONNECT 拒絕碼 5 且不留紀錄、行為保持;主題非合法主題名者之清理與 CONNECT、移除失敗只交原錯誤並逐輪重試、超過層數之 CONNECT) | `test/api-will-sweep.test.mjs` |
| (既有)事件序列 | server/client 事件之整體序列(`pubsub.test.mjs`)與服務調用(`pubsub_comu.test.mjs`);各含一個「broker 啟動延遲 3500 ms(持久化 setup 注入延遲)」之負載模擬變體,事件序列須不變 | `test/pubsub.test.mjs`、`test/pubsub_comu.test.mjs` |
| T-NOTICE-01~05 | 見 R-AUTH-02(未設 `tokens` 之啟動提示:次數、內容、出口、時點) | `test/api-server-limits.test.mjs` |
| T-KNOWN-01~04 | 見 R-OPT-07(未宣告之選項鍵之提示:四個入口、不重複) | `test/api-server-limits.test.mjs` |
| T-MAXMSG-01~05、T-PREAUTH-01~05 | 見 R-BROKER-11(單一封包上限、通過驗證前之收取量上限) | `test/api-server-limits.test.mjs` |
| T-PWAIT-01~07 | 見 R-COMU-09(提供服務端之等待終點) | `test/api-comu-wait.test.mjs` |
| T-CW-01~15 | 見 R-CLIENT-10(`clear()` 了結等待上線者與其後之呼叫;子行程自然結束) | `test/api-clear-waiters.test.mjs` |
| T-SET-01~10 | 見 R-COMU-10(已了結之請求不再送出;時序格 66)、R-SESS-01(監聽器內發出之請求、CONNACK 被拒) | `test/api-comu-settled.test.mjs` |
| T-PG-01~20 | 見 R-CLIENT-11(內容取呼叫當下)、R-CLIENT-10 第 6 點與 R-COMU-06(`clear()` 之後不論引數)、R-CLIENT-12(`opt.maxMessageBytes`)、R-CLIENT-13(字串格式) | `test/api-publish-guard.test.mjs` |
| T-RAW-01~06 | 見 R-MSG-01(非本套件格式者之 `raw`,三處一致;各收訊者一份) | `test/api-raw-payload.test.mjs` |
| T-WIRE-01~10 | 見 R-COMU-04、R-COMU-05(不呼叫 Error 之 `toJSON`、`__proto__` 鍵、循環、JSON 語意) | `test/api-comu-wire.test.mjs` |
| T-COPT-01~04 | 見 R-OPT-02、R-OPT-07(`WPubsubClientComu` 之 opt 快照) | `test/api-comu-opt.test.mjs` |
| T-IEV-01~06 | 見 R-EVENT-06(移除全部監聽器後功能照常;自行派發者不觸發內部處理) | `test/api-internal-events.test.mjs` |
| T-SCL-01~09 | 見 R-BROKER-12(伺服器端 `clear()`) | `test/api-server-clear.test.mjs` |

### 埠與資料夾分配(固定,≥ 8000,各測試檔不同)

| 檔 | 埠 | storage |
|---|---|---|
| `pubsub.test.mjs`(既有) | 8080 | `./_db`(cwd) |
| `pubsub_comu.test.mjs`(既有) | 8081 | `./_db_comu`(cwd) |
| `api-roundtrip.test.mjs` | 8761 | `test/_tmp/api-roundtrip/db` |
| `api-persistence.test.mjs` | 8762、8765(R-PERSIST-03 之第二 server) | `test/_tmp/api-persistence/db` |
| `api-restart.test.mjs` | 8763 | `test/_tmp/api-restart/db1`、`db2` |
| `api-proto-key.test.mjs` | 8764 | `test/_tmp/api-proto-key/db` |
| `api-comu.test.mjs` | 8770 | `test/_tmp/api-comu/db` |
| `api-broker-order.test.mjs` | 8771 | `test/_tmp/api-broker-order/db` |
| `api-client-online.test.mjs` | 8772(另以 `listen(0)` 取一個無人監聽之埠供逾時案連不上) | `test/_tmp/api-client-online/db` |
| `api-opt.test.mjs` | 8773(無效案與超界 port 案攔截 `listen` 不實際監聽;client 連線目標案另攔截 `net.createConnection` 改連 `listen(0)` 取得之無人監聽埠) | `test/_tmp/api-opt/db<n>` |
| `api-comu-rpc.test.mjs` | 8774(另以 `listen(0)` 取一個無人監聽之埠供 06f;06f 之第二 server 於該埠啟動) | `test/_tmp/api-comu-rpc/db`、`db-06f` |
| `api-listener-isolation.test.mjs` | 8775(04a 之第二 server 與 `tools/childListenerThrow.mjs` 之各子行程用 `listen(0)` 取得之埠) | `test/_tmp/api-listener-isolation/` 下各情境一夾 |
| `api-comu-iso.test.mjs` | 8776 | `test/_tmp/api-comu-iso/db` |
| `api-session.test.mjs` | 8777 | `test/_tmp/api-session/db` |
| `api-topic-limit.test.mjs` | 8778(T-TOPIC-05 以 `listen(0)` 取得之埠稍後啟動;T-TOPIC-08 之 `tools/childLongTopic.mjs` 各子行程用 `listen(0)` 取得之埠、只綁 127.0.0.1) | `test/_tmp/api-topic-limit/` 下 `db`、`db-late`、各子行程一夾 |
| `api-token-limit.test.mjs` | 8779(T-TOKEN-04 之 `tools/childLongToken.mjs` 各子行程用 `listen(0)` 取得之埠、只綁 127.0.0.1) | `test/_tmp/api-token-limit/` 下 `db`、各子行程一夾 |
| `api-unsub-arg.test.mjs` | 8780(T-UNSUB-04 另以 `listen(0)` 取一個無人監聽之埠供離線案,其後於該埠起 broker) | `test/_tmp/api-unsub-arg/` 下 `db`、`db-late` |
| `api-sub-arg.test.mjs` | 8781(T-SUB-06、07 另以 `listen(0)` 取一個無人監聽之埠供離線案,其後於該埠起 broker) | `test/_tmp/api-sub-arg/` 下 `db`、`db-late`、`db-snap` |
| `api-pub-qos.test.mjs` | 8782(T-PUBQ-05 另以 `listen(0)` 取一個無人監聽之埠供離線案,其後於該埠起 broker) | `test/_tmp/api-pub-qos/` 下 `db`、`db-late` |
| `api-handle-msg.test.mjs` | 8783(各案依序起 server;T-HM-11 以同 storage 重啟) | `test/_tmp/api-handle-msg/` 下各案一夾 |
| `api-clear.test.mjs` | 8784(各案依序起 server) | `test/_tmp/api-clear/` 下各案一夾 |
| `api-sub-limit.test.mjs` | 8785(各案依序起 server) | `test/_tmp/api-sub-limit/` 下各案一夾 |
| `api-clear-waiters.test.mjs` | 8786(T-CW-10 依序起 server;其餘案以 `listen(0)` 取得之埠〔離線案為無人監聽、T-CW-03 與 T-CW-04 起 broker〕,`tools/childClearExit.mjs` 各子行程用 `listen(0)` 取得之埠、只綁 127.0.0.1) | `test/_tmp/api-clear-waiters/` 下各案一夾(`t03`、`t04`、`t10-1`、`t10-2`,各子行程一夾) |

`api-server-limits.test.mjs`、`api-comu-wait.test.mjs` 不占固定埠:各案先以 `listen(0)` 取得空埠、只綁 127.0.0.1;資料於 `test/_tmp/api-server-limits/`、`test/_tmp/api-comu-wait/` 下.`api-publish-guard`、`api-raw-payload`、`api-comu-wire`、`api-comu-opt`、`api-internal-events`、`api-server-clear`、`api-comu-settled` 七檔同此,資料於 `test/_tmp/` 下同名之夾.

8766-8769 為探測腳本(`./tmp/`)保留,不入測試.

`api-retained-error.test.mjs` 用 8787(T-RET-04、05;01~03 之子行程 `tools/childRetained.mjs` 用 `listen(0)` 取得之埠、只綁 127.0.0.1),資料於 `test/_tmp/api-retained-error/` 下各案一夾.

`api-will-error.test.mjs` 用 8788(T-WILL-04、05;01~03 之子行程 `tools/childWill.mjs` 用 `listen(0)` 取得之埠、只綁 127.0.0.1),資料於 `test/_tmp/api-will-error/` 下各案一夾.

`api-will-sweep.test.mjs` 用 8789(T-SWEEP-04~06、09、10;01~03、07、08 之子行程 `tools/childSweep.mjs` 用 `listen(0)` 取得之埠、只綁 127.0.0.1),資料於 `test/_tmp/api-will-sweep/` 下各案一夾.

### 改動範圍 → 測試檔

| 改動 | 須跑 |
|---|---|
| `src/WPubsubServer.mjs`(broker、持久化、關閉、驗證) | 全部(`npm test`,約 35 秒) |
| `src/WPubsubClient.mjs`(連線、訂閱、發布) | 全部;另 `api-comu-rpc.test.mjs`(R-CLIENT-03)、`api-pub-qos.test.mjs`(R-CLIENT-08)、`api-sub-arg.test.mjs`(R-CLIENT-07)、`api-unsub-arg.test.mjs`(R-CLIENT-06)、`api-handle-msg.test.mjs`(R-HANDLE-01)、`api-clear.test.mjs`(R-CLIENT-09)、`api-clear-waiters.test.mjs`(R-CLIENT-10) |
| `src/WPubsubClientComu.mjs` | `pubsub_comu.test.mjs`、`api-proto-key.test.mjs`、`api-comu.test.mjs`、`api-opt.test.mjs`、`api-comu-rpc.test.mjs`、`api-listener-isolation.test.mjs`、`api-comu-iso.test.mjs`、`api-session.test.mjs`、`api-handle-msg.test.mjs`(T-HM-13)、`api-clear-waiters.test.mjs`(T-CW-07、14)、`api-comu-wait.test.mjs`(R-COMU-09)、`api-comu-settled.test.mjs`(R-COMU-10)、`api-publish-guard.test.mjs`、`api-server-limits.test.mjs`(T-KNOWN) |
| `test/tools/cutProxy.mjs`(使連線停在指定階段後中斷之轉送)、`test/tools/settledCell.mjs`(R-COMU-10 之時序格) | `api-comu-settled.test.mjs` |
| `test/tools/childClearExit.mjs` | `api-clear-waiters.test.mjs` |
| `test/tools/mqttRaw.mjs`(手組 MQTT 封包之原始連線) | `api-server-limits.test.mjs` |
| `test/tools/childRetained.mjs` | `api-retained-error.test.mjs` |
| `test/tools/childWill.mjs` | `api-will-error.test.mjs` |
| `test/tools/childSweep.mjs` | `api-will-sweep.test.mjs` |
| `src/chkClientId.mjs`、`src/clientInner.mjs`(2026-12-11 新)、`src/chkByteLen.mjs`(2026-12-12 新) | 全部(`WPubsubClient` 皆經之) |
| `test/tools/childLongTopic.mjs` | `api-topic-limit.test.mjs` |
| `test/tools/childLongToken.mjs` | `api-token-limit.test.mjs` |
| `test/tools/childCommon.mjs`(子行程之共用:回送位址綁定、取埠、了結、安全逾時、結果輸出;2026-12-12 ps1091 自 `childLongTopic.mjs` 抽出) | `api-topic-limit.test.mjs`、`api-token-limit.test.mjs` |
| `src/genReportListenerError.mjs`、`test/tools/childListenerThrow.mjs` | `api-listener-isolation.test.mjs` |
| `src/chkTopicPub.mjs`(新) | `api-comu-rpc.test.mjs`、`unit-chk-topic-pub.test.mjs` |
| `src/toWire.mjs`(2026-12-29 新) | `api-comu-wire.test.mjs`、`api-comu-rpc.test.mjs`、`api-opt.test.mjs`;另以新舊兩版對拍不含 Error 之值(做法見經驗檔) |
| `src/msgPayload.mjs`(2026-12-29 新) | `api-raw-payload.test.mjs`、`api-publish-guard.test.mjs`、`api-handle-msg.test.mjs`、`api-roundtrip.test.mjs`、`api-comu-rpc.test.mjs` |
| `src/chkWellFormed.mjs`(2026-12-29 新) | `api-publish-guard.test.mjs`、`api-topic-limit.test.mjs`、`api-token-limit.test.mjs` |
| 伺服器端 `clear()`、`listen` 之部分 | 另跑 `api-server-clear.test.mjs`、`api-clear-waiters.test.mjs`(T-CW-09、15)、`api-opt.test.mjs`(攔下 `listen` 之替身) |
| `test/tools/pubsubTestHelper.mjs`(含 `injectPersistenceDelay`、`captureBroker`、`capturePersistence`、`captureLog`、`spyMqttConnect`) | 全部 |
| 升級 aedes、aedes-persistence、aedes-persistence-level、mqtt | 全部,另驗 R-ARCH-04 |
| 升級 wsemi | 全部;`maskDiagErr` 之行為改變時另對照 R-COMU-04 之限制(含憑證之各型 Error 實際送一次);`evEmit` 之行為改變時對照 R-EVENT-01~05 |

### 測試所依之行為(改動時須同步檢查)

- QoS1 為至少一次:client 收到訊息後立即關閉 broker,其 PUBACK 可能尚未被處理,重連後以 DUP 重送;故重啟類測試不斷言總筆數(`api-restart.test.mjs` R-RECONNECT-01).
- 離線補收之測試須等 server 端 `client-out` 後才發布,否則訊息屬即時送達而非離線期間.
- `WPubsubClient` 之 `subscribe`/`unsubscribe`/`publish` 於未上線時等待 `connect` 事件(R-CLIENT-02,事件驅動;2026-12-02 ps814 前為 `wsemi` `waitFun` 每秒輪詢,完成被量化為 1 秒之倍數);connect 前呼叫之完成時刻即 connect 事件之後,不再有 1 秒之餘裕假設.`pubsub.test.mjs`、`pubsub_comu.test.mjs` 刻意於 connect 前呼叫以涵蓋 README 範例之用法.**測試用 `node:test` 之 `mock.timers` 凍結計時器時**:連線(含 mqtt keepalive)須於凍結**之後**才建立,且 `clear()` 在假時鐘仍啟用時呼叫;凍結前已建立之連線,於凍結期間 mqtt 重設 keepalive 時被凍結之 `clearInterval` 清不掉真實計時器,行程於測試結束後被拖住約一個 keepalive 週期(02b 曾因此使單檔 mocha 不退出),見經驗檔.
- **不以固定延時或定時 `clear` 同步**(2026-12-02 ps776):舊 `pubsub*.test.mjs` 以 `setTimeout` 定時 clear(server 6000 ms、client 於 subscribe 完成後 5000 ms),兩者僅差數十毫秒;client 較晚達 2 秒以上時,mqtt 於 server 關閉後自動重連(`timeReconnect` 預設 2000 ms)失敗,每次失敗皆發 `close`(`mqtt/build/lib/client.js:380-384`),序列多一個 `close`.現行寫法:client 完成後才 clear 並等其 `close` 與 server 之 `client-out`,最後才 clear server.
- **事件序列中無保證之先後**(依 MQTT 與 aedes 行為,不得斷言其順序):①同一 client 之 QoS 2 `publish` 完成(PUBCOMP)與收到自己訂閱之訊息(broker 之 PUBREL 觸發);②同一連線連續兩個 SUBSCRIBE 之 server 端 `subscribe` 事件先後(各自經持久化寫入);③連續發布之 QoS1 訊息之送達先後(只保證不遺失,見 R-BROKER-05).有因果保證者(connect → subscribe 結果 → 發布;A 之訂閱經 server 確認後才建 B;請求之回應在發布之後)逐位斷言.
- **「已訂閱」須以 server 之 `subscribe` 事件為閘門**再發布請求(`pubsub_comu.test.mjs` 之 A 先於 B;`api-*` 之 `waitServerSubscribed`),否則請求可能先於訂閱而遺失(持久化 session 於首次訂閱前無離線佇列).
- **`server-listen` 不保證 broker 已建立**(2026-12-11 實測):`server.listen` 於建構時立即執行(R-ARCH-02),`Aedes.createBroker` 為 async 而較晚完成;要讀 broker 內部(`broker.clients`、持久化)之測試以 `captureBroker()` 之 `ready()` 等其建立,不以 `server-listen` 為準(`api-session.test.mjs` 之 `before` 曾因此偶發取不到 broker).
- **服務調用之訊息走向**(2026-12-11 起,R-COMU-08):請求在 `<serviceName>:<func>`(只有提供者訂閱),回應在呼叫端之 `wpubsub/res/<clientId>`(`replyTo`);以 raw 用戶端扮演服務端或呼叫端之測試須照此組訊息(回應發至請求之 `replyTo`,請求須帶有效 `replyTo`).呼叫端之收件 topic 於首次調用才訂閱,只提供服務者之訂閱仍只有請求 topic.
- **測試替身 `injectPersistenceDelay`**(`test/tools/pubsubTestHelper.mjs`):於 aedes-persistence-level 之 async 實作暫時替換 `setup`(broker 啟動變慢)、`outgoingEnqueueCombi`(QoS1/2 發布後之持久化寫入變慢,使較早者被超車)、`incomingDelPacket`(以 `incomingDelHook` 事件閘門扣住特定 client 之 PUBCOMP);回傳 `restore()`,須於 `afterEach`/`finally` 呼叫;aedes 持久化結構改變時明確拋錯而非靜默失效.閘門之屏障計時器(`setTimeout(…,1)`)依 Node 同時長計時器依建立順序觸發之保證,使 `WPubsubClientComu` 之 1 ms 脫勾處理必先執行.

- **攔下 `dns.lookup` 之替身**(2026-12-29):Node 26 之 `server.listen(port, host)` 以 `{ all: true }` 查詢,回呼須給 `[{ address, family }]` 之陣列;給單一位址者監聽位址成為 `undefined` 而改聽全部介面(`::`),測試仍可能通過.替身依 `options.all` 分別回傳,並斷言 `server-listen` 事件之 `address` 為 127.0.0.1.

### 機械變異檢查(2026-12-06,排程第 958 項;主控 `mutcheck` 試行)

- 規則:改碼後交件前,以主控之機械變異工具 `mutcheck` 對相對基準提交之改動行逐點產生變異、逐一跑全套:`mutcheck.mjs <套件根> --base <基準提交> --test-timeout 9000 --bail`(補案後先以 `--rerun <前次輸出夾> --status survived` 快驗,定稿後全範圍再跑一次);存活者只能是**逐列證明之等價**,`timeout` 須為 0,離開碼 4(還原或 git status 不一致)不合格.工具逐一改寫 `src` 再還原,跑時不得改動 `src`、測試與版控之檔案集合.
- 結果(`5bb3b9d` 相對 `e63882b`):前次 182 項、存活 36;本輪補案並移除冗餘碼後共 181 項(少了移除之 `pmm.catch`),**killed 176、survived 5、timeout 0、base-reds 0**,全套 123 passing.前次存活 36 筆:30 筆由補案殺死(含前次判為等價之 `seen.set(e, r)`、`seen.set(m, r)`〔R-COMU-05l〕與 `procInput` 之 `invalid mode`〔R-COMU-07j〕)、1 筆(`pmm.catch(() => {})`)為冗餘碼而移除(R-COMU-01)、5 筆為下列等價.
- **等價存活(5;皆可重現)**:哨兵法=把 `src` 之某處暫換成「該路徑被走到即寫固定字樣至 stderr」之版本,跑全套 123 案,數字樣命中數;對照=同機制放在必經之處,命中數須 > 0 以證記錄管道有效.

| 位置 | 變異 | 為何等價 | 證據 |
|---|---|---|---|
| `src/WPubsubClientComu.mjs:123` | `rd('token', '', isstr, 'a string', '\'\'')` 之預設值描述 `'\'\''` → `''` | 預設值描述只用於 `getOptReader` 之 debug 警告(給了而無效,或讀取拋錯);`token` 給了而非字串者於 `:118` 之 `new WPubsubClient(opt)`(`rd.strict('token', '', isstr, …)`,`src/WPubsubClient.mjs:175`)即拒絕建構,到不了 `:123` | 探針:數字、陣列、物件、空陣列、`true` 為 token 且 `debug:true`,皆建構即拋 `invalid opt.token: must be a string`、無 `using default` 警告;未給、空字串、有效字串之 token 亦無該警告 |
| `src/WPubsubClientComu.mjs:320` | `funcLocal = get(kpTopic, topic, '')` 之預設 `''` → `'x'` | `get` 之預設只在值為 `undefined` 時用;`kpTopic[topic]` 為 `funcs` 之項(字串),且 `:268` 已先以 `topics` 守門(R-ARCH-05)。僅 `funcs` 內含 `undefined` 項且與其他項並列(單獨 `[undefined]` 經 `isearr` 視為空)之誤用可達,其輸出為 `func[]`(變異為 `func[x]`);規格未定義該輸入,不釘住 | 哨兵(預設被用到時寫固定字樣)於全套 0 命中;探針:`funcs` 為 `['f']` 時記錄 `func[f]`,為 `['f', undefined]` 時 `func[]` |
| `src/WPubsubClientComu.mjs:381` | `state` 之預設 `''` → `'x'` | `state` 只與 `'success'`、`'error'` 比較,任何其他字串之結果相同(皆 reject `invalid response`) | R-COMU-07h 之 `nostate`、`nulloutput`、`nooutput` 三案於變異碼全綠;對照:預設改 `'success'` 時 R-COMU-07h 轉紅(測試對預設有鑑別力) |
| `src/WPubsubClientComu.mjs:506` | `timeout > 0` → `timeout >= 0` | `timeout` 為 `0` 時 `trace` 被建立但不被呼叫:`:515` 以 `timeout > 0` 才把 `trace` 交給 `pmTimeout`,`0` 時直接用 `pmm` | 哨兵(`timeout === 0` 時 `trace` 被呼叫即寫固定字樣)於全套 0 命中;對照:`timeout > 0` 時同機制 242 命中 |
| `src/WPubsubClientComu.mjs:506` | `timeout > 0` → `timeout > (-1)` | 同上 | 同上(0 命中) |

- 此節之等價判定依賴 `reqServiceFunc` 現行結構;改動 `:506-515` 之 `trace`／`pmTimeout` 接線、`:118-123` 之建構順序、`:268` 之 topic 守門時須重驗並重跑變異.上表之行號為 2026-12-06 當時者.

#### 2026-12-09(事件監聽器隔離輪,相對提交 `5219065` 之改動行)

- 結果:137 項,killed 135(其中 3 項於補案後重判:R-EVENT-01c、01i、05f)、等價 2、timeout 0、base-reds 0.以 `--test-files` 限 4 檔(`api-listener-isolation`、`api-comu-rpc`、`pubsub`、`pubsub_comu`)分批跑.其後外審修正只改測試與文件(`src` 未改),未重跑變異.
- **等價(2)**:`src/WPubsubServer.mjs:353-355` 之 `pmStart.then` 拒絕分支(整支改為 `undefined`;或只刪其中之 `socket.destroy()`).`pmStart` 之 `.catch` 只呼叫 `emit`(`evEmit` 不外拋),故 `pmStart` 不會 reject,分支現行不可達.證據:①哨兵(兩分支各寫固定字樣)跑全套:成功分支 309 次、拒絕分支 0 次;②只把啟動失敗之派發改回 `ev.emit`(分支仍在):socket 被關閉;③再拿掉分支:socket 停在 open.故分支是「啟動失敗路徑之派發日後若再外拋」之防線;改動 `pmStart` 之組成時須重驗.

#### 2026-12-11(ps927b,服務調用之收件 topic 與 session,相對提交 `9668a84` 之改動行)

- 結果(定稿):`WPubsubClientComu` 82 項 killed 76、等價 6(補收件 topic 之長度檢查〔`:548-551`〕後全範圍重跑;新行 4 項皆被殺,其中 2 項由 T-COMU-INBOX-01 所殺;先前為 78 項 killed 72);`WPubsubClient`＋`chkClientId`＋`clientInner` 36 項 killed 32、等價 4;`WPubsubServer` 17 項 killed 16(其中 4 項初跑逾時,以 `--rerun … --status timeout --timeout-min 300` 重跑轉為被殺:刪 `server-listen` 之派發或刪 `listen` 時,各測試檔之 `before all` 等到案逾時才現形)、等價 1;另以 `--custom` 寫外審指出之 3 個缺口(重連無 session 之判定改依「是否自動 id」、刪收件 topic 上 `mode:'input'` 之忽略分支、自動 id 之提供者改持久 session),皆被新案殺.timeout 0、base-reds 0.以 `--test-files` 分三組(comu 7 檔、client 8 檔、server 4 檔),`--test-timeout 9000 --bail`.
- 補案與移除:收件 topic 之訂閱失敗後之清除(`src/WPubsubClientComu.mjs:155-156`)初跑存活 3 項 → 補 T-SESS-06;`WPubsubClient` 內部物件之 `bAutoId` 欄無讀取處(初跑存活)→ 移除;自查發現收件 topic 超長使行程結束 → 加 `:548-551` 並補 T-COMU-INBOX-01(先紅後綠).
- **等價(11)**:

| 位置 | 變異 | 為何等價 |
|---|---|---|
| `src/WPubsubClientComu.mjs:153`、`:431` | `subscribe`/`publish` 之 qos `2` → `undefined` | `WPubsubClient` 之 `subscribe(topic, qos = 2)`、`publish(topic, msg, qos = 2)` 以預設參數取 2 |
| `src/WPubsubClientComu.mjs:370` | `get(message, 'replyTo', '')` 之預設 → `undefined`/`'x'` | 預設只於缺 `replyTo` 時用,三值於 `:371` 皆拋同一 `invalid replyTo` |
| `src/WPubsubClientComu.mjs:431` | 去掉回覆發布之 `await` | 為 `procInput` 之末句且自帶 `.catch`;`procInput` 唯一呼叫處只 `.catch` 記錄,不依其完成時點 |
| `src/WPubsubClientComu.mjs:507` | `procOutput` 之第 1 引數 → `undefined` | `procOutput` 不讀 `topic`(只在參數列與註解) |
| `src/WPubsubClient.mjs:212` | 刪內部物件之 `onConnect: null`、`onClose: null` | 讀取全集只 `:258`、`:406` 之真值判斷,`undefined` 與 `null` 同為假;`WPubsubClientComu` 建構時即覆寫 |
| `src/WPubsubClient.mjs:259` | `get(connack, 'sessionPresent', false)` 之預設 → `undefined`/`true` | mqtt-packet 解析 CONNACK 時無條件設 `sessionPresent` 為布林,mqtt.js 以該封包發 `connect`,預設永不被用 |
| `src/WPubsubServer.mjs:143` | `rd.strict('host', '', …)` 之預設 → `undefined` | `host` 只於 `:374` 以真值判斷讀取 |

- 上表之行號為 2026-12-11 當時者;改動 `ensureInbox`、`procInput` 之回覆、`WPubsubClient` 之 `connect`/`close` 掛鉤或 `host` 之讀法時須重驗並重跑變異.

#### 2026-12-12(ps1082,topic 與 clientId 之長度上限,相對提交 `cbcb7f8` 之改動行)

- 結果:93 項全殺(survived 0、timeout 0、invalid 0、base-reds 0);其後超長 `funcs` 之記錄不帶主題之修正,以 `--files src/WPubsubClientComu.mjs` 重跑該檔 18 項全殺.以 `--test-files` 限 7 檔(`api-topic-limit`、`unit-chk-client-id`、`unit-chk-topic-pub`、`api-opt`、`api-comu-iso`、`api-comu-rpc`、`api-client-online`),`--test-timeout 20000 --bail`.無等價存活.

#### 2026-12-12(ps1091,`opt.token` 長度上限與 `unsubscribe` 引數型別,相對提交 `508dd31` 之改動行)

- 結果(最終版,32 項):killed 31、存活 1、timeout 0、invalid 0、base-reds 0.其中 4 項(`token` 讀取行之 `''`→`undefined`、`&&`→`||`、`chkByteLen(v)` 取反、`chkByteLen` 之引數 `v`→`undefined`)首跑逾時:超長 token 未被拒時,測試已因 T-TOKEN-01／04 失敗,但被測行程留有半個 CONNECT 之用戶端,約 30 秒後重連計時器拋未捕捉例外才使行程結束,恰在 `mutcheck` 預設之單一變異逾時下限 30 秒之前;以 `--rerun <前次輸出夾> --status timeout --timeout-min 150` 重跑 4/4 轉為被殺(30.8～30.9 秒).以 `--test-files` 限 6 檔(`api-token-limit`、`api-unsub-arg`、`api-opt`、`api-topic-limit`、`api-client-online`、`api-roundtrip`),`--test-timeout 20000 --bail`;基準 73 案全綠.
- 存活 1 項為等價:`errTopicUnsub` 末行 `return ''` → `undefined`(變異編號依每次執行之位移而異,本輪為 M017;改用 wsemi `isstr`／`isestr` 前之版本為 M021,同形).依據:`errTopicUnsub` 於 `src/` 只有一個呼叫點 `let msgBad = errTopicUnsub(tp) || errTopicLong(tp)`,其後 `if (msgBad)`;`'' || x` 與 `undefined || x` 對任何 `x` 同值.可重跑:Grep `errTopicUnsub\(` 於 `src/` 須恰 2 處(定義、該呼叫);新增第二個呼叫點(例如把回傳值當字串用)時須重驗並重跑變異.
- 經過:初版(`typeof` 判定)36 項 killed 35、等價 1(M021);外審後將 `errTopicUnsub` 改為 wsemi `isstr`／`isestr`(語意相同,變異由 36 減為 32 項),並補 T-UNSUB-04 之上線後斷言、T-UNSUB-05 之斷言收窄,依「每次改碼後重跑全部變異」重跑上列最終版.
- 另以鏡像根植入「無效引數 reject 後仍於上線時送出」之變異(`unsubscribe` 之 `if (msgBad)` 內加 `waitOnline().then(() => client.unsubscribe(tp, () => {}))`,非 `mutcheck` 之運算子所產生):T-UNSUB-04 之上線後斷言轉紅(`Connection closed`),證明該段有鑑別力.

#### 2026-12-12(ps1091b,`subscribe` 引數型別與 `qos`,相對提交 `508dd31` 之改動行,含同一工作樹內 ps1091 之改動行)

- 結果(最終版,109 項):`[mutcheck] killed 105/109 survived 4 timeout 0 invalid 0 base-reds 0 time 5m13s crash-only 0 lingered 0`(外審後補測試案、改 JSDoc 註解而重跑;改前一次為 `time 4m27s`,被殺數與存活者相同).以 `--base HEAD --test-files` 限 8 檔(`api-sub-arg`、`api-unsub-arg`、`api-token-limit`、`api-opt`、`api-topic-limit`、`api-client-online`、`api-roundtrip`、`api-proto-key`),`--test-timeout 20000 --bail --timeout-min 150`;變異前後之 `src` 與該 8 檔(另含 `WPubsubClientComu.mjs`、`pubsubTestHelper.mjs`)之內容雜湊相同.
- 存活 4 項皆為等價之 `return ''` → `undefined`:`errTopicUnsub` 之末行、`errTopicSub` 之陣列分支與物件分支之合格回傳、`errSubQos` 之合格回傳.依據:四函數於 `src/` 各只有一個呼叫點(`let msgBad = errTopicUnsub(tp) || errTopicLong(tp)`、`let msgBad = errTopicSub(tp) || errTopicLong(tp) || errSubQos(tp, qos)`),其後 `if (msgBad)`,回傳值只做真假判斷,`''` 與 `undefined` 同為假值.可重跑:Grep `errTopicUnsub\(`、`errTopicSub\(`、`errSubQos\(` 於 `src/` 各須恰 2 處(定義、呼叫);新增第二個呼叫點(例如把回傳值當字串用)時須重驗並重跑變異.變異編號依每次執行之位移而異,不引編號.
- 另以鏡像根植入「尚未上線時 reject 之外仍排入上線後送出」之變異(`subscribe` 之 `if (msgBad)` 內加 `if (!online) { waitOnline().then(() => client.subscribe(tp, { qos: 2 }, () => {})) }`,非 `mutcheck` 之運算子所產生):T-SUB-06 轉紅(上線後之訂閱 reject `Connection closed`),其餘 7 案維持綠,證明該段有鑑別力(同 T-UNSUB-04 之作法).

#### 2026-12-12(ps1091c,`publish` 之 `qos` 引數,相對提交 `508dd31` 之改動行,含同一工作樹內 ps1091、ps1091b 之改動行)

- 結果(最終版,113 項):`[mutcheck] killed 109/113 survived 4 timeout 0 invalid 0 base-reds 0 time 5m55s crash-only 0 lingered 0`.以 `--base HEAD --test-files` 限 9 檔(`api-pub-qos`、`api-sub-arg`、`api-unsub-arg`、`api-token-limit`、`api-opt`、`api-topic-limit`、`api-client-online`、`api-roundtrip`、`api-proto-key`),`--test-timeout 20000 --bail --timeout-min 150`;變異前後之 `src` 8 檔與該 9 檔測試及 `test/tools/pubsubTestHelper.mjs` 之 sha256 逐檔相同.
- `publish` 新增行(`src/WPubsubClient.mjs:472-473`)4 項全被殺:`!isQos(qos)` 取反與引數 `qos` → `undefined` 由 T-PUBQ-01 殺,`Promise.reject(…)` → `undefined` 與其訊息 → `undefined` 由 T-PUBQ-02 殺.
- 存活 4 項同 ps1091b,皆為等價之 `return ''` → `undefined`(`errTopicUnsub` 末行、`errTopicSub` 之陣列與物件分支、`errSubQos`),依據相同(各函數於 `src/` 只有一個呼叫點、回傳值只做 `if (msgBad)` 之真假判斷);本輪新增之 `publish` 不呼叫 `errSubQos`,而直接用 `isQos`,不增加呼叫點.可重跑:Grep `errTopicUnsub\(`、`errTopicSub\(`、`errSubQos\(` 於 `src/` 各須恰 2 處.
- 另以鏡像根植入 4 種非 `mutcheck` 運算子所產生之變異(`tmp` 下複本,不動套件根;產生腳本逐字改寫 `publish` 之 `isQos` 區塊):A 檢查移到 `await waitOnline()` 之後 → T-PUBQ-05 轉紅(37 passing / 1 failing,最終版 38 案);B 檢查移到 `JSON.stringify` 之後 → T-PUBQ-04、05 轉紅(36 / 2);C 無效時 reject 之外以 qos 2 多送一筆 → 37 案轉紅(僅 T-PUBQ-01 綠);D 無效時先以給定之 `qos` 呼叫 `client.publish` 再 reject → 18 案轉紅(20 passing),存活者皆為 mqtt.js 本就以原生 `TypeError` 拒絕而不送出之形式(`'x'`、`'3'`、`3`、`{}` 等,與正確實作無法區分,等價);補 QoS 2 收尾前之 36 案版 D 為 14 案轉紅、`'2'`／`[2]`(以 QoS 2 送出者)存活,補後轉紅(缺口之原因:aedes 對 QoS 2 先 `incomingStorePacket` 持久化、完成後才 `broker.publish`〔`node_modules/aedes/lib/handlers/publish.js:79-84`〕,其 `publish` 事件可晚於其後之 QoS 1 往返〔aedes 並行處理同一段 socket 資料內之封包〕;`reject()` 因此於 `intact` 後再發一筆 QoS 2 之有效發布並等其完成才數筆數).

#### 2026-12-17(ps1282,`opt.handleMessage`,相對提交 `12dd0da` 之改動行)

- 首輪(首版測試):223 項 killed 178、存活 45.存活者帶出 2 個斷線時機缺陷(下一次呼叫處理中即斷線;回呼後同步 `destroy()` 丟掉確認),修正後補 T-HM-15～23;定稿之 `src` 以 `--at` 限改過之行與首輪存活者所在行重跑(`killed 110/117 survived 7 timeout 0 invalid 0 base-reds 0`,7 筆皆下表之等價),另對 `wmMsg.delete`、`wmIds.get` 兩行(`killed 3/3`)與 `WPubsubClientComu` 之讀取器行(測試檔 `api-comu-rpc.test.mjs`,`killed 2/2`)補跑.
- **等價**(皆可重現):

| 位置 | 變異 | 為何等價 |
|---|---|---|
| `src/WPubsubClient.mjs` 之 `errSkip` | 訊息字串 → `undefined` | 只以同一參照比較,訊息無讀取處 |
| `runDrop` | 刪 `cancelDrop()` | 其下 `destroy()` 必發 `close`,`close` 監聽器呼叫 `cancelDrop()` |
| `planDrop` 之 `drop` 初值 | 刪 `due: false`、`ending: false`、`tQuiet: null`、`tMax: null` | `undefined` 與 `false` 之真假判斷同;`clearTimeout(undefined)` 與 `null` 同 |
| `customHandleAcks` 覆寫 | `ackOrigin` 之前 3 引數 → `undefined` | mqtt 5.17.0、5.18.0 之預設只用第 4 引數,本套件不開放該選項 |
| `wmIds` 之記錄、確認判定 | `qos > 0` → `>= 0`、`> -1` | QoS 0 無 `messageId`,`wmIds` 只於 `qos > 0` 時讀取;QoS 0 之回呼忽略引數 |
| `finish(false)` | → `finish(undefined)` | `bAck` 只用於真假判斷 |
| `finish` 內重排靜止計時前之 `clearTimeout(drop.tQuiet)` | 刪除、引數 → `undefined` | 到達該行時計時器必未在走:本呼叫開始時已以同一條件撤銷,或待斷為本呼叫之失敗分支剛排定(`tQuiet` 為 `null`);同一連線上依序處理,無他呼叫可於其間重排 |

- 升級 mqtt 時須重驗上表第 4、5 列(依其 `client.js` 之預設 `customHandleAcks` 與 `nextTickWork`).

#### 2026-12-17(ps1300,`clear()` 與等待上線計時器,相對提交 `f16b9b2` 之改動行)

- 指令:`mutcheck.mjs <套件根> --files src/WPubsubClient.mjs,src/WPubsubClientComu.mjs --test-files <13 個測試檔> --test-timeout 20000 --bail`(測試檔:`api-clear-waiters`、`api-client-online`、`api-clear`、`api-comu`、`api-comu-rpc`、`api-comu-iso`、`api-session`、`api-sub-arg`、`api-unsub-arg`、`api-pub-qos`、`api-handle-msg`、`pubsub`、`pubsub_comu`;基準 221 passing、0 failing).
- 首輪:`killed 21/23 survived 2 timeout 0 invalid 0 base-reds 0 time 6m02s crash-only 0 lingered 6`.存活 2 項皆為 `release` 內之 `sWaiter.delete(abort)`(刪除、引數 → `undefined`):已了結之等待者若留在中止清單,`clear()` 會對其再呼叫一次 `clearTimeout`(其餘動作皆為已了結之空操作,外部不可見),故補案於 T-CW-04 以攔截之 `clearTimeout` 次數斷言(喚醒時 1 次、其後 `clear()` 仍 1 次);`--rerun <前次輸出夾> --ids M006-M007`:`killed 2/2 survived 0 timeout 0`.無等價存活.
- `lingered 6`(M009、M014~M018):這些變異使 `abort` 不清計時器或不登記中止清單,即重現本輪所修之缺陷,測試報告已寫出而 mocha 行程被殘留之計時器拖住不結束;各由 T-CW-01 等案先殺.
- 定稿後(外審後補 T-CW-11~13、`src` 只改 JSDoc 與註解,可變異之行數與種類不變:乾跑仍為 23 項)全範圍再跑:`killed 23/23 survived 0 timeout 0 invalid 0 base-reds 0 time 4m17s crash-only 0 lingered 6`.
- 可重跑:`--base` 為 `f16b9b2`(本輪未提交,基準取 `HEAD` 即同);全範圍 23 項.

#### 2026-12-20(ps1290,保留訊息串流之錯誤處理,相對提交 `6a8369f` 之改動行)

- 指令:`mutcheck.mjs <套件根> --test-files test/api-retained-error.test.mjs --test-timeout 60000`(基準 5 passing);`killed 8/8 survived 0 timeout 0 invalid 0 base-reds 0`.

#### 2026-12-20(ps1290c,遺囑清理端與 CONNECT 端之守門,相對提交 `6a8369f` 之改動行,含前兩輪)

- 指令:`mutcheck.mjs <套件根> --files src/WPubsubServer.mjs --test-files test/api-will-sweep.test.mjs,test/api-will-error.test.mjs,test/api-retained-error.test.mjs --test-timeout 90000 --bail`(基準 16 passing);首輪 `killed 113/130 survived 17 timeout 0 invalid 0 base-reds 0`.
- 存活 17 項:11 項屬鑑別力缺口(`kpKeep` 鍵、恰 100 層之界線、授權所得之 `client` 引數與 `this`、移除與回報之先後、清理只讀已死 broker 之紀錄、回報物件之 `returnCode`),補入 T-SWEEP-01～04 後 `--rerun` 11/11 轉被殺.
- 等價 6 項:`resolve(false)` → `undefined`(結果只以 `!await` 取用);`delWill` 引數之 `brokerId` 移除(持久化只讀 `client.id`);授權回呼 `null` → `undefined`(`promisify` 以真偽判);`acceptConnect` 之回呼引數三項(aedes `connect.js` 以 `!err && successful` 判放行、`err` 只出現於本套件未訂閱之 aedes `clientError`).

#### 2026-12-20(pb1423,遺囑主題判定與移除失敗之回報,相對提交 `38130ba` 之改動行)

- 指令:`mutcheck.mjs <套件根> --files src/WPubsubServer.mjs --test-files test/api-will-sweep.test.mjs,test/api-will-error.test.mjs --test-timeout 40000 --bail`;首輪 `killed 56/60 survived 4 timeout 0 invalid 0 base-reds 0`,未補案.
- 存活 4 項皆等價:`errWillTopic` 末行 `''` → `undefined`(兩端只作真假判斷);清理端 `delWill` 引數之 `brokerId` 移除(持久化只讀 `client.id`);`acceptConnect` 拒絕時回呼之兩個引數(aedes `connect.js` 以 `!err && successful` 判放行,`err` 缺省時 CONNACK 同為 5,只差傳給本套件未訂閱之 aedes `clientError` 之訊息).

#### 2026-12-24(啟動提示、未宣告鍵、大小上限與提供服務端之等待)

- 作法:逐項把一條規則改回或改錯,以載入時改讀 `src` 之修改複本執行對應之測試檔(版控內之檔不動);基準全綠.43 項皆轉紅且失敗者為預期之案,無存活.
- 涵蓋:啟動提示(拿掉、只在 `debug` 時、有 `tokens` 亦提示、延到監聽後、不經 `funLog`、等級、只認未給、早於 opt 檢測)8 項;未宣告鍵(四個入口各不傳 `known`、重複提示、登記未移除、清單漏鍵)10 項;大小上限(不傳入 broker、寬鬆讀取、預設與上下界、包裝拿掉、界線、固定值過小、未還原)11 項;等待終點(無監聽器不回覆、拋錯或覆寫 `emit` 誤判、不設上限、非固定訊息、`0` 亦計時、上限寫死、`clear()` 不中止或仍等待、未處理之拒絕、`clear()` 後仍發布、清單未移除、訊息被遮罩)14 項.

#### 2026-12-29(ps1765,外審發現之修正,相對提交 `7f0ad86` 之改動行)

- 指令:`mutcheck.mjs <套件根> --test-files <20 個測試檔> --test-timeout 20000 --bail`(測試檔:`api-comu-opt`、`api-raw-payload`、`api-server-clear`、`api-comu-wire`、`api-publish-guard`、`api-internal-events`、`api-sub-arg`、`api-unsub-arg`、`api-pub-qos`、`api-client-online`、`api-comu-rpc`、`api-comu-iso`、`api-token-limit`、`api-server-limits`、`api-topic-limit`、`api-comu-wait`、`api-opt`、`api-clear`、`api-clear-waiters`、`api-handle-msg`;基準 409 passing、0 failing).
- 首輪:`killed 187/200 survived 12 timeout 1 invalid 0 base-reds 0 sampled 200/518 crash-only 0 lingered 22 timeout-sync 1 lines 189/189`.
- 存活 12 項中 4 項屬鑑別力缺口,補案後重跑 4/4 轉被殺:伺服器端 `opt.tokens` 只測過第 1 項(補第 0 項,T-PG-12);`JSON.rawJSON()` 所得者未測(2 項,T-WIRE-07);離開一層時未移除副本者,同一物件於後處沿用前處所讀之值(T-WIRE-08).
- 逾時 1 項為同步無窮迴圈(`while` 內之 `path.pop()` 移除),T-WIRE-07 走到即懸置.
- 不等價而未補案 1 項:`isWhole` 之 `toString.call(o)` → `undefined`,使提早判定失效而改由其後逐型別確認.首輪時與原碼有兩處不同,皆錯在原碼:包裝值自訂標籤為 `Object`、`Array` 者(已修,T-WIRE-07);BigInt 包裝值而沒有字串型別標籤者(未修,見 R-COMU-04 之限制;補案只能釘住錯誤之輸出,故不補).
- 等價 7 項:

| 項 | 變異 | 等價之理由 |
|---|---|---|
| `inner` 之初值 `onMessage: null` | 移除 | 只以真假判斷讀取 |
| `errCleared`、`errMsgSize` 之 `return ''`(2 項) | → `undefined` | 只以真假判斷使用 |
| `snapOptClient` 之 `enumerable: true` | 移除 | `getOptReader` 之取值含不可列舉者;可列舉與否只影響未宣告鍵之提示,而快照只含已宣告之鍵 |
| 請求之 `errMsgSize(…, 2, …)` | `2` → `3` | `getPubSize` 只以 `qos > 0` 判斷 |
| `isWhole` 之 `catch` 內 `return false` | 清空 | `some` 之回呼回傳 `undefined`,同為假 |
| `conv` 之 `x === null \|\| typeof x !== 'object'` | `\|\|` → `&&` | 為省去 `isRealError` 之捷徑,其對 `null` 與原始值皆回 `false` |

- 修正 `isWhole` 後之改動行(`src/toWire.mjs:59-60`,測試檔 `api-comu-wire`、`api-comu-rpc`):`killed 9/11 survived 2`,存活 2 項皆使提早判定失效,同上列不等價之 1 項;改回修正前者(`--custom`)由 T-WIRE-07 轉紅.
- 單一行程依序執行(`--bail` 即 `--no-parallel`)時,同一選項警告只輸出一次,斷言警告之案須先 `resetWarned()`,否則基準即紅(見經驗檔).

#### 2026-12-29(ps1925,請求之了結、`raw` 各一份、只編碼一次,相對提交 `875b47e` 之改動行)

- 指令:`mutcheck.mjs <套件根> --max 400 --bail --test-timeout 20000 --test-files <11 個測試檔>`(測試檔:`api-publish-guard`、`api-raw-payload`、`api-comu`、`api-session`、`api-comu-rpc`、`api-comu-iso`、`api-client-online`、`api-clear-waiters`、`api-handle-msg`、`api-internal-events`、`api-comu-settled`;基準 307 passing、0 failing;未抽樣).下次另須加入 `api-clear`:在途發布之中止由該檔判殺.
- 首輪:`killed 182/220 survived 34 timeout 4 invalid 0 base-reds 0 crash-only 1 lingered 22 timeout-sync 4`.
- 存活 34 項中 14 項重跑後全部轉被殺:5 項由 `api-clear` 之 T-CL-01、10 判殺;9 項屬鑑別力缺口,補 T-SET-10(已獲確認之請求自 `sHeld` 移除)、T-PG-20(`close` 監聽器內之呼叫)、T-PG-19(服務調用三處大小判定之界線).
- 逾時 4 項皆為 `waitOnlineJob` 之迴圈變成不結束之迴圈(`!online` 取反、`&&` → `||`、迴圈條件取反、拿掉等待);同一變異加迴圈次數上限者皆轉紅並印出固定字樣,原條件加同一上限者不達上限.
- 逐項改回(`--custom`,15 項):15/15 轉紅.
- 等價 20 項:

| 項 | 變異 | 等價之理由 |
|---|---|---|
| `inner` 之初值 `waitOnline`、`errMsgSize`、`deliver`(3 項) | 移除 | 建構函數內同步賦值,賦值前沒有讀取 |
| `inner` 之初值 `onOffline`、`onSessionNone`、`onMessage`(3 項) | 移除 | 只以真假判斷讀取 |
| `errMsgSize(…, 2, …)` 三處(6 項) | `2` → `3`、`1` | `getPubSize` 只以 `qos > 0` 判斷 |
| `settle(false, …)` 之第一個引數(5 項) | → `undefined` | 只以真假判斷使用 |
| `job` 之初值 `done: false`、`mid: null`(2 項) | 移除 | 前者只以真假判斷;後者為「不在暫存內」之鍵,`removeOutgoingMessage` 對其無動作 |
| `procInput` 末句之 `await` | 移除 | 其後無步驟,該 promise 已接 `.catch`,呼叫端不等待 |
