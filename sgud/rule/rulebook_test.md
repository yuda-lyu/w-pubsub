# 規則帳本:測試規則

本檔為 `rulebook.md` 之分冊(2026-12-26 起,只搬移),總說明與〈分冊索引〉見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依〈分冊索引〉找到所在之檔.

本檔於 2026-12-30 續拆為 `rulebook_test.md`(本檔)、`rulebook_mutcheck.md`(只搬移,標題與內容不變);各條所在之檔見 `rulebook.md` 之索引,或以條號 Grep 本資料夾.

## 二、測試規則(由規格產出之測試項目)

本節之 〈機械變異檢查〉 已分冊,所在之檔見 `rulebook.md` 之索引.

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
| R-BROKER-05a/b/c/d/e/f/g、R-BROKER-14a/b/c/d | 見 R-BROKER-05(連續發布超車不遺失、重疊訂閱不重複、QoS0 降級、大量訊息、三個重疊過濾式 × QoS 之 27 種組合於在線與離線後重連各恰 1 次)、R-BROKER-14(取消較寬之過濾式、重新啟動後不重送、訂閱後不等回覆即發布、重新啟動後新增重疊之過濾式) | `test/api-broker-order.test.mjs` |
| T-GSUB-01~11 | 見 R-BROKER-14(訂閱索引:隨機變更與逐一比對、欄位、既有訂閱、大量用戶端、原方法失敗、索引不留用過者、同時變更、進行中之查詢、當下即生效與排隊之範圍、載入期間與載入失敗) | `test/unit-guard-subs.test.mjs` |
| T-DRAIN-01 | 見 R-BROKER-13(5000 則待派發訊息一次排空,行程不結束) | `test/api-broker-drain.test.mjs` |
| T-QOS2-01、02 | 見 R-SESS-02(QoS 2 往返於 PUBREC、PUBCOMP 前後中斷之處理次數、重連之 `sessionPresent`、其後之收發;36 格同時執行,逐格一案) | `test/api-qos2-resume.test.mjs` |
| T-STORAGE-01 | 見 R-ARCH-06(建構後切換工作目錄,資料庫仍建於建構當下之位置) | `test/api-server-storage.test.mjs` |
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
| T-STALL-01~06、11~13、15、16、T-STALL-U01~U14 | 見 R-BROKER-15(不讀取者於時限後中斷、有進度者不中斷、大量資料未送完時其他用戶端照常收發、重連後補收、離線／接手／半關閉後無殘留待辦、選項、計時器、提示;判定之各情形) | `test/api-stall.test.mjs`、`test/unit-stall-guard.test.mjs` |
| T-UNACC-01~05 | 見 R-CLIENT-14(未獲接受即中斷:每段一次、先於 `close`、上線後重新起算、已有其他錯誤者不另通知、服務調用之用戶端) | `test/api-client-unaccepted.test.mjs` |
| T-SUBMAX-01~07、T-AUTHZ-01/02、T-VER-01 | 見 R-BROKER-06(訂閱上限與授權回呼)、R-BROKER-07(MQTT 版本) | `test/api-sub-limit.test.mjs` |
| R-PERSIST-04、05 | broker 重啟後離線之 QoS 2 依序各一次補收;已送達未確認之 QoS 1(`handleMessage` 處理中)重啟後重送,確認後自持久化移除 | `test/api-persistence.test.mjs` |
| T-RET-01~06 | 見 R-BROKER-08(`clear()` 時讀取未完、紀錄無法解碼、無監聽者亦不結束行程、兩種串流皆交出原錯誤、保留訊息照常送達)、R-BROKER-14(06:每個相符之過濾式各送一次) | `test/api-retained-error.test.mjs` |
| T-WILL-01~05 | 見 R-BROKER-09(`clear()` 時連線仍在建立、遺囑紀錄無法解碼、無監聽者亦不結束行程、回傳值、遺囑行為照舊) | `test/api-will-error.test.mjs` |
| T-SWEEP-01~12 | 見 R-BROKER-10(判定順序〔token 錯誤先得 4、MQTT 5 先得 1〕與被拒絕者之訂閱、發布、遺囑皆不執行〔11、12〕、清理時發不出者移除後回報、授權過者〔含恰 100 層〕照常發布、本伺服端之紀錄不動、使用端自訂授權〔任意主題;client 引數與 `this` 同 aedes〕、發布失敗保留到下一輪且不影響他筆刪除、CONNECT 拒絕碼 5 且不留紀錄、行為保持;主題非合法主題名者之清理與 CONNECT、移除失敗只交原錯誤並逐輪重試、超過層數之 CONNECT) | `test/api-will-sweep.test.mjs` |
| (既有)事件序列 | server/client 事件之整體序列(`pubsub.test.mjs`)與服務調用(`pubsub_comu.test.mjs`);各含一個「broker 啟動延遲 3500 ms(持久化 setup 注入延遲)」之負載模擬變體,事件序列須不變 | `test/pubsub.test.mjs`、`test/pubsub_comu.test.mjs` |
| T-NOTICE-01~05 | 見 R-AUTH-02(未設 `tokens` 之啟動提示:次數、內容、出口、時點) | `test/api-server-limits.test.mjs` |
| T-KNOWN-01~04 | 見 R-OPT-07(未宣告之選項鍵之提示:四個入口、不重複) | `test/api-server-limits.test.mjs` |
| T-MAXMSG-01~05、T-PREAUTH-01~09 | 見 R-BROKER-11(單一封包上限、通過驗證前之收取量上限、CONNACK 之前之封包) | `test/api-server-limits.test.mjs` |
| T-PWAIT-01~07 | 見 R-COMU-09(提供服務端之等待終點) | `test/api-comu-wait.test.mjs` |
| T-CW-01~15 | 見 R-CLIENT-10(`clear()` 了結等待上線者與其後之呼叫;子行程自然結束) | `test/api-clear-waiters.test.mjs` |
| T-SET-01~12 | 見 R-COMU-10(已了結之請求不再送出;時序格 66)、R-SESS-01(監聽器內發出之請求、CONNACK 被拒、依是否已送出而定)、R-COMU-06(`settle` 事件之 `by`) | `test/api-comu-settled.test.mjs` |
| T-PG-01~21 | 見 R-CLIENT-11(內容取呼叫當下)、R-CLIENT-10 第 6 點與 R-COMU-06(`clear()` 之後不論引數)、R-CLIENT-12(`opt.maxMessageBytes`)、R-CLIENT-13(字串格式) | `test/api-publish-guard.test.mjs` |
| T-RAW-01~07 | 見 R-MSG-01(非本套件格式者之 `raw`,三處一致;各收訊者一份) | `test/api-raw-payload.test.mjs` |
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

`api-server-limits.test.mjs`、`api-comu-wait.test.mjs` 不占固定埠:各案先以 `listen(0)` 取得空埠、只綁 127.0.0.1;資料於 `test/_tmp/api-server-limits/`、`test/_tmp/api-comu-wait/` 下.`api-publish-guard`、`api-raw-payload`、`api-comu-wire`、`api-comu-opt`、`api-internal-events`、`api-server-clear`、`api-comu-settled`、`api-qos2-resume`、`api-broker-drain`(子行程 `tools/childDrain.mjs`)、`api-server-storage`(子行程 `tools/childStorageCwd.mjs`)、`unit-guard-subs`(不監聽)十一檔同此,資料於 `test/_tmp/` 下同名之夾.`api-broker-order` 之 14b 亦以 `listen(0)` 取得之埠另起伺服端.

8766-8769 為探測腳本(`./tmp/`)保留,不入測試.

`api-retained-error.test.mjs` 用 8787(T-RET-04~06;01~03 之子行程 `tools/childRetained.mjs` 用 `listen(0)` 取得之埠、只綁 127.0.0.1),資料於 `test/_tmp/api-retained-error/` 下各案一夾.

`api-will-error.test.mjs` 用 8788(T-WILL-04、05;01~03 之子行程 `tools/childWill.mjs` 用 `listen(0)` 取得之埠、只綁 127.0.0.1),資料於 `test/_tmp/api-will-error/` 下各案一夾.

`api-will-sweep.test.mjs` 用 8789(T-SWEEP-04~06、09~12;01~03、07、08 之子行程 `tools/childSweep.mjs` 用 `listen(0)` 取得之埠、只綁 127.0.0.1),資料於 `test/_tmp/api-will-sweep/` 下各案一夾.

`api-stall.test.mjs` 用 8790、`api-client-unaccepted.test.mjs` 用 8791(只綁 127.0.0.1;後者之對端為 `listen(0)` 取得之埠),資料於 `test/_tmp/` 下同名之夾;`unit-stall-guard.test.mjs` 不監聽固定埠、不寫檔.

### 改動範圍 → 測試檔

| 改動 | 須跑 |
|---|---|
| `src/WPubsubServer.mjs`(broker、持久化、關閉、驗證) | 全部(`npm test`,約 35 秒) |
| `src/WPubsubClient.mjs`(連線、訂閱、發布) | 全部;另 `api-comu-rpc.test.mjs`(R-CLIENT-03)、`api-pub-qos.test.mjs`(R-CLIENT-08)、`api-sub-arg.test.mjs`(R-CLIENT-07)、`api-unsub-arg.test.mjs`(R-CLIENT-06)、`api-handle-msg.test.mjs`(R-HANDLE-01)、`api-clear.test.mjs`(R-CLIENT-09)、`api-clear-waiters.test.mjs`(R-CLIENT-10)、`api-client-unaccepted.test.mjs`(R-CLIENT-14) |
| `src/WPubsubClientComu.mjs` | `pubsub_comu.test.mjs`、`api-proto-key.test.mjs`、`api-comu.test.mjs`、`api-opt.test.mjs`、`api-comu-rpc.test.mjs`、`api-listener-isolation.test.mjs`、`api-comu-iso.test.mjs`、`api-session.test.mjs`、`api-handle-msg.test.mjs`(T-HM-13)、`api-clear-waiters.test.mjs`(T-CW-07、14)、`api-comu-wait.test.mjs`(R-COMU-09)、`api-comu-settled.test.mjs`(R-COMU-10)、`api-publish-guard.test.mjs`、`api-server-limits.test.mjs`(T-KNOWN) |
| `test/tools/cutProxy.mjs`(使連線停在指定階段後中斷之轉送)、`test/tools/settledCell.mjs`(R-COMU-10 之時序格) | `api-comu-settled.test.mjs`、`api-qos2-resume.test.mjs`(`cutProxy.mjs` 之 `cutAt`) |
| `test/tools/childClearExit.mjs` | `api-clear-waiters.test.mjs` |
| `test/tools/mqttRaw.mjs`(手組 MQTT 封包之原始連線) | `api-server-limits.test.mjs`、`api-will-sweep.test.mjs`、`api-qos2-resume.test.mjs`、`api-comu-settled.test.mjs`(經 `cutProxy.mjs`)、`api-broker-drain.test.mjs` |
| `src/genStallGuard.mjs`(2027-01-02 新)、`opt.stallTimeoutMs`、`cutStalled` | `unit-stall-guard.test.mjs`、`api-stall.test.mjs`,另跑 `api-broker-drain.test.mjs`、`api-server-limits.test.mjs`;時限與計時者連跑 20 次.判定用之平台資料另於 Linux 跑同二檔 |
| `test/tools/stallClock.mjs`(假時鐘) | `unit-stall-guard.test.mjs`、`api-stall.test.mjs` |
| `src/guardSubs.mjs`(2027-01-01 新) | 全部;先跑 `unit-guard-subs.test.mjs`、`api-broker-order.test.mjs` |
| `test/tools/childDrain.mjs` | `api-broker-drain.test.mjs` |
| `test/tools/childStorageCwd.mjs` | `api-server-storage.test.mjs` |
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
| 升級 aedes、aedes-persistence、aedes-persistence-level、mqtt | 全部,另驗 R-ARCH-04;並以拿掉緩解之複本重驗 R-BROKER-05、R-BROKER-09、R-BROKER-10、R-BROKER-14 是否仍需要(作法見經驗檔 `experience_broker.md`〈aedes 2.1.0 → 2.2.1〉),以舊版寫入之 `storage` 由新版開啟 |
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
