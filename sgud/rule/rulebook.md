# 規則帳本

本檔為套件設計與開發階段之規則帳本,為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.

現況(各功能做到哪裡、已知缺口)見 `sgud/state/state.md`;累積經驗見 `sgud/exp/experience.md`.

## 一、程式規則(broker 與持久化)

### R-ARCH-01 建立 broker 一律 `await Aedes.createBroker(opts)`,具名匯入

- 規則:aedes 自 1.x 起移除預設匯出(2.x 同),`aedes(opts)` 會丟錯;持久化 setup 為 async,須 await 啟動完成才可處理連線(遷移指南 `node_modules/aedes/docs/MIGRATION.md`).
- 盤點:Grep `from 'aedes'` 於 `src/`.
- 站點全集:`src/WPubsubServer.mjs:1`(`import { Aedes } from 'aedes'`)、`:285` `start()` 內 `await Aedes.createBroker(...)`——已套.
- 判準:`src/` 內無 `import Aedes from 'aedes'`、無 `Aedes(`(不含 `Aedes.createBroker(`)之呼叫.

### R-ARCH-02 對外維持同步建構;監聽即時、連線延後交給 broker

- 規則:`new WPubsubServer(opt)` 仍同步回傳事件物件;`server.listen` 於建構時立即執行(與 0.x 相同),`net.createServer({ pauseOnConnect: true })` 之連線先暫停,待 broker 就緒(`pmStart`)才 `broker.handle(socket)`;broker 啟動失敗時 socket 即被銷毀並發 `broker-error`,不得成為未處理之拒絕.
- why:先 `createBroker` 完再 `listen` 時,同行程中先啟動之 client 首次連線被拒,多一次 close 與 2 秒重連,既有 2 案(`pubsub.test.mjs`、`pubsub_comu.test.mjs`)之事件序列即不符.
- 站點:`src/WPubsubServer.mjs` `pmStart`、`server`(同檔唯一站點).
- 測試:`test/pubsub.test.mjs`、`test/pubsub_comu.test.mjs`(事件序列);`test/api-persistence.test.mjs` R-PERSIST-03(啟動失敗之錯誤路徑).

### R-ARCH-03 `clear()` 之關閉順序:等啟動結束 → broker → server → 資料庫

- 規則:`clear()` 須先 `await pmStart`,再依序 `broker.close`、`server.close`、`db.close()`.aedes(1.x、2.x)之 `broker.close()` 不關閉持久化資料庫,不自行關閉則同行程無法以同 `storage` 重啟(LevelDB 鎖;舊版實測會以未處理 error 事件使行程崩潰).`server` 未在監聽(如 listen 失敗)時 `closeServer` 直接完成.
- 站點:`src/WPubsubServer.mjs` `clear`、`closeBroker`、`closeServer`、`closeDb`.
- 測試:`test/api-persistence.test.mjs` R-PERSIST-02;`test/api-restart.test.mjs` R-RECONNECT-01.

### R-ARCH-04 aedes、aedes-persistence、aedes-persistence-level 須同升

- 規則:aedes 1.x 起之持久化介面為 async,須搭配 aedes-persistence ≥ 11、aedes-persistence-level ≥ 9.1.2(本套件取 9.2.0,含 `cleanIncoming`);三者之 `package.json` 宣告為 `^2.1.0`、`^11.0.0`、`^9.2.0`(2026-12-17 ps1280 升 aedes 2.1.0;`aedes-persistence` 11.0.0 與 `-level` 9.2.0 為當時之最新版,各自帶 `aedes-packet` 4.0.1、3.0.0,`-level` 不保存 MQTT 5 之 properties,見 R-BROKER-07).aedes 2.x 另要求 Node.js ≥ 22.19(`package.json` 之 `engines.node` 同).`aedes-persistence-level` 之預設匯出為 `CallBackPersistence` 雙介面(無 callback 時回傳 Promise,`setup` 為 async),可直接用於 aedes 1.x,不需 deep import `asyncPersistence.js`.
- 盤點:Grep `"aedes` 於 `package.json`.
- 判準:三者主版號符合上列;`npm ls aedes aedes-persistence aedes-persistence-level` 無 invalid.

### R-ARCH-05 以線上輸入為鍵之物件查表須有守門

- 規則:clientId、topic、訊息 `id` 皆由對方決定,若以普通物件(`{}`)為鍵查表,`__proto__`、`constructor` 等會取到原型上之值(GHSA-52qw-whmv-87c5 之同類).須用 `Object.create(null)`、`Map`、`Object.hasOwn`,或查表前有型別/成員守門.
- 盤點:Grep `kpPm|kpTopic` 於 `src/`;Grep `hasOwnProperty` 於 `src/`(應為 0).
- 站點全集與判準(2026-12-05;行號 2026-12-12 重核):
  - `src/WPubsubClientComu.mjs:455` `get(kpPm, id, null)`,`id` 為線上輸入——**刻意不套**:查得值後以 `ispm(pm)`(`:456`)守門,原型上之值非 Promise 即返回,另 `kpPm[id]`(`:585`)與 `delete kpPm[id]`(`:629`)之 `id` 為本地 `genID()`;`:182`(`onConnect` 內)之 `id` 取自 `Object.keys(kpPm)`(本地登記之鍵),皆非線上輸入.
  - `src/WPubsubClientComu.mjs:381`、`:407` `get(kpTopic, topic, '')`——**刻意不套**:`:343` 已以 `topics.indexOf(topic)` 守門,`kpTopic` 之寫入鍵為本地 funcs.
  - `src/WPubsubClientComu.mjs:372` `get(message, 'replyTo', '')`(2026-12-11 新增)——線上輸入,只作字串判定(`isstr`、前綴、`chkClientId`),不作鍵查表;`__proto__` 等為 `replyTo` 者因不以收件前綴開頭而記錄 `invalid replyTo`.
  - 測試:`test/api-proto-key.test.mjs` R-CLIENT-01(以 6 個原型名稱為 id 發布 input/output 訊息,服務端照常回應、未誤判、未污染原型).

### R-COMU-01 `reqServiceFunc` 須於發布前登記等待者(2026-12-02 新增)

- 規則:服務端之回應可能先於請求之 `publish` 確認(QoS 2 之 PUBCOMP)到達(負載下 LevelDB 寫入變慢,或被調用之服務即為自己),`procOutput` 以 `kpPm[id]` 找等待者;若等 `publish` 完成後才登記,該回應被視為無等待者而丟棄,請求永不返回.故 `kpPm[id] = pmm` 須在 `wpc.publish` 呼叫**之前**;`publish` 失敗仍以 `pmm.reject(err)` 傳遞.**不另掛空 `catch`**(2026-12-06 移除原 `pmm.catch(() => {})`,其註解所稱之 `await pmm` 已不存在):`pmm` 之處理者(`pmTimeout` 內之 `Promise.race`,或 `timeout=0` 時之 `p.catch`)皆於 `reqServiceFunc` 同一次同步執行內掛上(函式內無 `await`),而 `pmm` 最早之 reject 來自 `send()` 之 `catch` 或 message 事件,皆晚於此;證據:移除後全套 123 passing,`R-COMU-06p`(含 `timeout` 為 `0` 與 `8000`、自己提供之服務立即 reject)無未處理之拒絕,且植入 `pmm.then(() => {})`(派生 Promise 無處理)之對照變異使 `R-COMU-06p` 轉紅(測試有鑑別力).
- why:修前於 `.then` 內才登記,實測(PUBCOMP 延後 500 ms)5 秒內 `reqServiceFunc` 無結果,為高負載下之偶發懸置.
- 盤點:Grep `kpPm\[id\] =` 於 `src/`,須恰 1 處且位於 `wpc.publish(` 之前.
- 站點(行號 2026-12-12):`src/WPubsubClientComu.mjs:571-585`(id、pmm、登記)、`:593`(先 `await ensureInbox()`,R-COMU-08)、`:597`(`publish`)、`:629`(settle 後刪除).登記仍在 `ensureInbox` 與 `publish` 之前.
- 測試:`test/api-comu.test.mjs` R-COMU-01a(成功回應)、R-COMU-01b(失敗回應且無未處理之拒絕);以事件閘門扣住請求端之 PUBCOMP 直到回應已送達並被處理,修前紅(10 秒防懸置逾時)、修後綠.

### R-CLIENT-02 `WPubsubClient` 之 `subscribe`/`unsubscribe`/`publish` 等待上線須事件驅動,不輪詢(2026-12-02 新增,ps814;承接 `sgud/feedback/feedback.md` 第 1 列)

- 規則:尚未 online 時呼叫上列三者,須於 `connect` 事件上線之當下即繼續,不得受輪詢週期量化;已 online 則立即繼續(不掛監聽、不建計時器).實作為 `waitOnline`:未上線者掛一次性之**內部**事件監聽(事件名 `__online__`,不屬對外事件;worker 版僅轉發 `evNames` 所列者,故不外洩)並建一個逾時計時器;`client.on('connect')` 先 `ev.emit('__online__')` 喚醒全部等待者,再以本地 `emit('connect')`(R-EVENT-02)派發——不受對外 `connect` 監聽器之數量(含 `removeAllListeners('connect')`)與其拋錯影響.喚醒時移除監聽並清除計時器;逾時時移除監聽.
- 逾時語意不變(原 wsemi `waitFun` 預設:最大嘗試次數 200、週期 1000 ms):持續未上線滿 201000 ms 才 reject **字串** `'exceeded attemptNum'`(不是 Error);200999 ms 時仍等待.斷線重連期間(`online` 已被 `close`/`offline`/`end` 事件設為 false)呼叫者與連線前呼叫者相同,於重連成功之 `connect` 事件繼續.`clear()` 當下仍在等待者與 `clear()` 之後才呼叫者,2026-12-17(ps1300)起改為立即 reject 同一字串(R-CLIENT-10;原為等到逾時才 reject,逾時計時器拖住行程至多 201 秒).
- why:修前以 `waitFun` 每秒輪詢,connect 前呼叫時首次完成被量化為 1 秒之倍數(實測 connect 72 ms、`subscribe` 1056 ms;`publish` 1007 ms、`unsubscribe` 1017 ms),使時序類測試之餘裕只剩數十毫秒.修後同探測 connect 後 1~5 ms 完成.
- 盤點:Grep `import waitFun`、`waitFun\(` 於 `src/WPubsubClient.mjs`(須 0);Grep `await waitOnline\(\)`(須 3 處:`subscribe`、`unsubscribe`、`publish`,各在動作之前);Grep `ev.emit\(keyOnline\)` 須恰 1 處且在 `emit\('connect'\)` 之前.
- 站點:`src/WPubsubClient.mjs:214-240`(`keyOnline`、`timeWaitOnline`、`waitOnline`)、`:246`(喚醒)、`:267,293,321`(三個呼叫點).
- 測試:`test/api-client-online.test.mjs`——02a(connect 前呼叫三種操作,假時鐘凍結 `setInterval` 不 tick 仍於 connect 後完成;修前紅=逾時懸置)、02b(已 online 不掛監聽)、02c(三種操作各 2 個並行等待者全部喚醒且仍可收訊)、02d(完成後內部監聽歸零、使用者 `connect` 監聽數不變、逾時計時器皆已清除)、02e(逾時語意:200999 ms 仍等待、201000 ms reject `'exceeded attemptNum'`;**修前亦綠**,證語意不變)、02h(逾時前監聽仍在、逾時後移除,三種操作)、02f(斷線重連期間呼叫須待重連成功;修前亦綠)、02i(斷線期間每個呼叫一個監聽、重連後歸零)、02g(移除全部 `connect` 監聽器後等待者仍完成).白箱處(`listenerCount('__online__')`)為本測試所依之內部事件名,改名須同改.變異(`./tmp` 鏡像,M1~M11 皆轉紅,M12 為等價):刪除已 online 之立即返回→02b、02c 紅;只讓第一個等待者掛監聽或只喚醒第一個→02c、02d、02f、02h、02i 紅;喚醒後不移除監聽→02c、02d、02i 紅;喚醒後不清計時器→僅 02d 紅;逾時字串、上限 ±1 週期→02e、02h 紅;逾時不移除監聽→僅 02h 紅;等待者改掛對外 `connect`→02g 等紅;不發內部事件→02a 等紅;M12(喚醒後 `removeAllListeners`)等價(各監聽器已於喚醒時自行移除).

### R-BROKER-05 連續發布之 QoS1/2 訊息不得因持久化寫入較慢而遺失;真正重複者仍須去重(2026-12-02 新增,依賴 aedes 之缺陷以套件內緩解處理;1.2.0、2.1.0 皆有)

- 規則:同一發布者連續發布之 QoS1/2 訊息,即使前一則之持久化寫入較慢(負載下)而被後一則超車,持久化訂閱者(`clean:false`)仍須全數收到;同一訊息經重疊訂閱(wildcard)多次派發給同一 client 時只送達 1 次.**順序不保證**(超車後較晚發布者先到;MQTT 要求之同主題同 QoS 依序,aedes 於持久化寫入較慢時不維持,本套件不序列化發布流程,見下).
- 根因(第三方,aedes;1.2.0 發現,2.1.0 仍在):QoS1 先回 PUBACK 才發布(2.1.0 之 `aedes/lib/handlers/publish.js:130-134`);`brokerCounter` 於 `broker.publish` 起點指派(`aedes/aedes.js:285`、`aedes-packet/packet.js:9`),其後經持久化寫入(`outgoingEnqueueCombi`,`aedes/aedes.js:600`)才派發;派發時 `dedupe` 以「已派發之最高計數」去重(`aedes/lib/client.js:562-574`,於 `:142` 呼叫),計數較小者被視為重複而靜默丟棄.前一則之寫入較慢被後一則超車時,前一則遺失(1.2.0 注入 300 ms 實測:送 `DELAY-first`、`second`,只收到 `second`).QoS2 不受影響(PUBREC 在 `broker.publish` 之後,同一發布者無法超車).
- 2.1.0 之重驗(2026-12-17 ps1280):移除 `protectDedupe`(只改 `./tmp/` 之複本)跑 `test/api-broker-order.test.mjs`——4 passing、2 failing(05a 之 QoS1 遺失 `DELAY-first`;05b 遺失多則),故緩解保留.
- 處置(依主控原則 15,套件內處理):`src/WPubsubServer.mjs` `protectDedupe`/`preConnect`——以 aedes 公開之 `preConnect` 選項於連線最前(aedes 於 `registerClient` 之前即還原持久化訂閱,其派發函數於訂閱建立時即被取用)對每個 client 包裝 `deliverQoS`、`deliver0`,改以「已派發之計數集合」精確去重:未見過之計數調整 aedes 內建水位使其放行,真正重複者調整水位使其丟棄(其餘處置仍由 aedes 執行);集合視窗 4096(超過 8192 筆時修剪),視窗外者不記錄(寧可重複不遺失);無 `brokerId` 者(保留訊息)與 `deliverQoS` 降級為 QoS0 時之內部再呼叫不重複判定.依賴 aedes 內部欄位 `client.deliverQoS`/`deliver0`/`duplicates`(不存在時不包裝,由下列測試轉紅).
- 未採用:①整個停用去重(重疊訂閱會多送);②序列化 broker 發布流程以維持順序(慢訂閱者之背壓會阻塞全 broker 達 `drainTimeout`;retained 之 `storeRetained` 亦在計數指派之後,僅序列化持久化寫入仍不完整).
- 盤點:Grep `preConnect` 於 `src/`(須 `createBroker` 傳入);Grep `duplicates` 於 `src/`(僅 `protectDedupe` 內).
- 測試:`test/api-broker-order.test.mjs`(測試替身令持久化寫入變慢,以柵欄訊息判定有無遺失,不等時間):05a(QoS1、QoS2 各一:第 1 則延遲 300 ms,兩則皆收到)、05b(QoS1 連發 30 則,延遲依計數 0~160 ms 循環使相互超車,30 則各收到 1 次)、05c(重疊訂閱只送達 1 次)、05d(QoS0 降級給 QoS1 與 QoS0 訂閱者各 1 次)、05e(9000 則經重疊訂閱各 1 次,觸發集合修剪).變異:移除緩解(等同修前)05a-QoS1、05b 紅;停用去重或讓重複放行 05c 紅;拿掉再呼叫保護 05d 紅;修剪條件錯誤 05e 紅.
- 因此 `test/api-proto-key.test.mjs` R-CLIENT-01 等不以「收到之總筆數」或「自己發布之回送」為同步點,逐項等待所斷言之訊息.

### R-BROKER-06 每一連線之訂閱數有上限:`opt.maxSubscriptions`(2026-12-17 新增,ps1280)

- 規則:`WPubsubServer` 建 broker 時必傳 `maxSubscriptions`(aedes 之同名選項).aedes 之預設 `0` 為不限,一次 SUBSCRIBE 可帶任意多個 filter(GHSA-7rcr-g932-x8pv),不得沿用其預設.讀法見 R-OPT-02:非負整數(可為數字字串)、`0` 不限、未給／`undefined`／`null` 取 1000、給了而無效即拒絕建構.
- 預設 1000 之由:`WPubsubClientComu` 之每一連線訂閱數為 `funcs` 之數目加 1(收件 topic,R-COMU-08),`WPubsubClient` 之訂閱數由使用端決定;1000 遠高於一般使用而仍界定單一連線可佔用之持久化與記憶體.超過之使用端須自行加大或設 0.
- 超過上限之行為(aedes 2.1.0 `lib/handlers/subscribe.js`:`refusedOverCap` :118、套用 :157-161、計數 `client._subscriptionCount` :328、`lib/handlers/unsubscribe.js:82` 扣回;本套件以測試釘住,不重做):超出之 filter 之 SUBACK 回 128、不持久化;同一封包內其餘照常生效;以相異 filter 計,重複之同名不重算;`WPubsubClient.subscribe` 以 `Subscribe error: Unspecified error` reject(mqtt.js 之錯誤,`packet.granted` 含 128,該錯誤無 `code`);`subscribe` 事件仍列出被拒者(`qos` 128);`clean:false` 之 session 於重連時還原之既有訂閱不受上限限制(上限只限制新訂閱).
- 授權函數之每一路徑皆回呼(aedes 自 1.3.0 起每一連線之 SUBSCRIBE／UNSUBSCRIBE 依序處理,任一路徑不回呼即堵住該連線其後之訂閱):

| 函數 | 路徑 | 回呼 |
|---|---|---|
| 本套件 `authenticate` | 缺 `token`／`token` 不符／符合或未設 `tokens` | 皆 `callback(err 或 null, 布林)` |
| 本套件 `preConnect` | `protectDedupe`、改寫 MQTT 5 之版本號(R-BROKER-07)後 | `callback(null, true)` |
| aedes 預設 `authorizeSubscribe` | 一律 | `callback(null, sub)` |
| aedes 預設 `authorizePublish` | `$SYS/` 開頭／其他 | `callback(err)`／`callback(null)` |
| aedes 預設 `authorizeForward` | 一律 | 同步回傳封包(非回呼式) |

  本套件不覆寫 `authorizeSubscribe`;拒絕與錯誤兩路徑之行為以測試替換該函數驗(T-AUTHZ-01、02:拒絕後下一個 SUBSCRIBE 照常;錯誤回呼者 aedes 關閉該連線,重連後照常).
- 盤點:Grep `maxSubscriptions` 於 `src/WPubsubServer.mjs`(讀取與傳入 `createBroker` 各須有);Grep `createBroker\(` 於 `src/`(須 1).
- 測試:`test/api-sub-limit.test.mjs`(埠 8785)T-SUBMAX-01~07、T-AUTHZ-01~02.

### R-BROKER-07 只接受 MQTT 3.1.1 與 3.1(2026-12-17 新增,ps1280)

- 規則:MQTT 5 之 CONNECT 以 CONNACK returnCode 1(Unacceptable protocol version,v3 格式)拒絕,與 aedes 1.x 對 v5 之回應相同,不派發 `client-in`、不呼叫 `authenticate`.實作:`preConnect` 把 `packet.protocolVersion` 之 5 改為 6,使 aedes 2.x 之 `connect.js` 走「不支援之版本」分支(`protocolVersion > 5`);不用 `preConnect` 之拒絕(不回 CONNACK 即斷線)、不用 `authenticate` 之拒絕(只得 135 Not authorized,用戶端會誤判為憑證錯誤而不降版重試).依賴 aedes 於 `preConnect` 之後才讀版本號,升級 aedes 時由 T-VER-01 把關.
- why:aedes 2.1.0 起接受 protocolVersion 5(1.x 不接受),而本套件之行為、測試與持久化(`aedes-persistence-level` 9.2.0 以 `aedes-packet` 3.0.0 存檔,丟 v5 properties)皆以 3.1.1 為準;開放 MQTT 5 須另行裁示並補測,不得隨升版自行開放.
- 盤點:Grep `packet\.protocolVersion` 於 `src/WPubsubServer.mjs`(僅 `preConnect` 內:判定與改寫).
- 測試:`test/api-sub-limit.test.mjs` T-VER-01(v5 回 code 1、v4 與 v3〔MQIsdp〕照常).

### R-BROKER-08 保留訊息之讀取失敗須於本套件內接手(2026-12-20 新增,ps1290)

- 規則:aedes 以 `stream.pipe()` 取用 `persistence.createRetainedStreamCombi(topics)`(`aedes/lib/handlers/subscribe.js`),不監聽來源之 `error`;故建立 broker 前包裝持久化實例之 `createRetainedStream`、`createRetainedStreamCombi`,回傳之串流掛 `error` 監聽,以 `broker-error` 交出原錯誤.該次訂閱之保留訊息中止送達,訂閱本身(SUBACK、其後之即時訊息)照常.
- why:修前任一讀取失敗即 `uncaughtException` 使行程結束:①`clear()` 關閉資料庫時保留訊息仍在讀(`LEVEL_DATABASE_NOT_OPEN`;`broker.close()` 不等待此讀取);②持久化內有無法解碼之保留紀錄,或主題超過匹配器層數上限之紀錄,任一通過驗證之用戶端一訂閱即觸發.②之紀錄無法由遠端用戶端單獨造出(見經驗檔之實測).
- 取捨:不採「關閉前等待進行中之讀取」或「`clear()` 時銷毀串流」——非關閉期之讀取失敗仍須錯誤監聽;等待會使 `clear()` 受全庫掃描時間左右,送達回呼永不返回時須另設逾時.代價:關閉期之讀取失敗多一則 `broker-error`.
- 範圍:只涵蓋保留訊息串流;`delWill` 之拒絕見 R-BROKER-09.
- 盤點:Grep `createRetainedStream` 於 `src/`(`WPubsubServer.mjs` 一處包裝迴圈);升級 aedes 時 Grep `\.pipe\(`、`createRetainedStream` 於 `node_modules/aedes/`(2.1.0:僅 `subscribe.js` 一處取用).
- 站點:`src/WPubsubServer.mjs`,`persistenceInstance` 建立處.
- 測試:`test/api-retained-error.test.mjs` T-RET-01~05(01~03 於子行程 `test/tools/childRetained.mjs` 執行;修前紅為子行程離開碼 1).

### R-BROKER-09 刪除舊遺囑之拒絕須於本套件內接手(2026-12-20 新增,ps1290b)

- 規則:aedes 2.1.0 於每個 CONNECT 以 `persistence.delWill(client).finally(...)` 刪舊遺囑(`aedes/lib/handlers/connect.js` `storeWill`)而無 `catch`;故建立 broker 前包裝持久化實例之 `delWill`,接住後以 `broker-error` 交出原錯誤並回傳 `undefined`,連線照常.成功時回傳值照原(被刪之遺囑紀錄).
- why:修前任一 `delWill` 之拒絕即 `unhandledRejection` 使行程結束:①`clear()` 關閉資料庫時連線仍在建立(`LEVEL_DATABASE_NOT_OPEN`);②該 `clientId` 之遺囑紀錄無法解碼(`Invalid type: 0xc1`),該 id 每次連線即觸發.
- 回傳 `undefined` 之依據:aedes 各呼叫處皆不取用 `delWill` 之回傳值(Grep `delWill\(` 於 `node_modules/aedes/`:`aedes.js` 之 `_clearWills`、`_wipeSession`、`publishWill`,`lib/client.js` 之正常斷線,`lib/handlers/connect.js` 之 `storeWill`),`undefined` 與「無舊遺囑」同.
- 例外:清理端(`sweepWills`,R-BROKER-10)須分辨移除成敗,改用包裝前之 `delWill` 並自行接拒絕,不經此包裝.
- 盤點:升級 aedes 時 Grep `persistence\.` 與 `\.finally\(` 於 `node_modules/aedes/aedes.js`、`node_modules/aedes/lib/`,逐一確認回傳之 promise 是否接 reject(2.1.0 僅 `connect.js` `storeWill` 之 `delWill` 一處未接);Grep `delWill` 於 `src/`(`WPubsubServer.mjs` 一處包裝).
- 行為:CONNECT 時刪除失敗,該次未刪之舊遺囑紀錄留在 storage(本次帶遺囑者由 `putWill` 覆寫);正常斷線時刪除失敗多一則 `broker-error`(原靜默).
- 站點:`src/WPubsubServer.mjs`,`persistenceInstance` 建立處(R-BROKER-08 包裝之後).
- 測試:`test/api-will-error.test.mjs` T-WILL-01~05(01~03 於子行程 `test/tools/childWill.mjs` 執行;修前紅為子行程離開碼 1,04 為 `delWill` 直接拒絕).

### R-BROKER-10 本伺服端發不出之遺囑不得交給 aedes 之清理,清理路徑上不得有未接住之拒絕(2026-12-20 新增,ps1290c;同日 pb1423 擴充主題判定與移除失敗之回報)

- 規則:
  0. **主題判定**(`errWillTopic`,兩端共用):非字串或空字串、含 `#`、含 `+` → `topic is not a valid topic name`;超過 `broker.maxTopicLevels` 層 → `topic has too many levels`.判準同 aedes 對一般 PUBLISH 之檢查(`lib/handlers/publish.js`,aedes 不匯出該判定);主題判定先於授權判定.
  1. **清理端**:建立 broker 後包裝持久化實例之 `streamWill`(只由 aedes `_clearWills` 以 `for await` 取用)與 broker 之 `authorizePublish`、`publish`.清理讀到之遺囑,主題判定不過或以與 aedes 相同之輸入(該遺囑、`broker.clients[clientId] || null`)授權不通過(回呼給 err 或拋錯)者,移除紀錄、以 `broker-error` 回報固定訊息(`will message dropped: <原因>`,不帶主題與內容),不交給 aedes;**移除失敗**(`delWill` 拒絕)者只以 `broker-error` 交出原錯誤、不回報已移除,紀錄保留,下一輪清理重讀、重判、再移除;故清理端須以**未包裝**之 `delWill` 移除(R-BROKER-09 之包裝吞錯,分不出成敗).通過者才交出,且 aedes 第二次授權直接放行(每筆只授權一次);其發布失敗(同步拋錯或回呼給 err)以 `broker-error` 交出原錯誤,紀錄保留到下一輪.
  2. **CONNECT 端**:token 通過後,帶遺囑者先做主題判定、再以遺囑之副本做同一授權,任一不過即以 CONNACK returnCode 5 拒絕(`connection refused: will topic is not a valid topic name`／`connection refused: will topic has too many levels`／`connection refused: publish of the will message is not authorized`),紀錄不寫入.
- why:①aedes `_clearWills` 把清理中之 promise 收齊一批後才 `Promise.all`,批次內早到之拒絕無人接,即 `unhandledRejection` 使行程結束且紀錄不刪,每次啟動後再發作;拒絕可來自授權、發布之參數檢查與保留訊息寫入三處,故三者皆須在本套件內接住.②`mqtt-packet` 只解析遺囑主題不驗,aedes 之 `publishWill` 直接走 `broker.publish`、不經 `handlePublish` 之主題檢查,故空字串或含 `#`、`+` 之遺囑原會照發(`#` 訂閱者收到字面為 `#` 之主題,帶 retain 者另寫入保留訊息);超過層數者則於 `broker.publish` 被拒而由 `publishWill` 靜默丟棄,與清理端之回報不一致.
- 掛點與依據(aedes 2.1.0):清理 `aedes.js` `_clearWills`／`checkAndPublish`;批次 `lib/utils.js` `batch`;CONNECT 流程 `lib/handlers/connect.js` `init`(`client._will` 於 `runSeries` 前設定)→ `authenticate`(CONNACK 碼取 `err.returnCode` 2~5,MQTT 3.1.1 之 5 為 Not authorized;MQTT 5 之對應為 `connackReasonCodes` 之 0x87,但本套件於 `preConnect` 即拒絕 MQTT 5〔R-BROKER-07〕,走不到此)→ `storeWill`.不用 `preConnect` 拒絕:該處拒絕不回 CONNACK 即斷線,且早於 token 驗證與 `client.id` 之設定.
- CONNECT 端拒絕後,該 `clientId` 既有之舊遺囑紀錄不動(未走到 `storeWill`).
- w-pubsub 無公開之 `authorizePublish` 選項,現行授權即 aedes 預設(拒絕 `$SYS/` 開頭);站點以 `broker.authorizePublish` 取授權函數,日後開放自訂授權時兩端自動跟隨.
- 盤點:Grep `guardWillSweep|sweepWills|passWill|acceptConnect|wsSwept|kpKeep|errWillTopic` 於 `src/`(26 處命中,皆在 `WPubsubServer.mjs`);升級 aedes 時 Grep `topic\.length === 0|indexOf\('#'\)|indexOf\('\+'\)|topicLevelCount` 於 `node_modules/aedes/lib/handlers/publish.js`(2.1.0:空字串、含 `#`、含 `+`、層數四道檢查各一處,另 `responseTopic` 一處屬 MQTT 5),確認 `errWillTopic` 之判準仍與之一致;另 Grep `authorizePublish\(|streamWill\(|\.publish\(|checkAndPublish|_clearWills` 於 `node_modules/aedes/aedes.js`(2.1.0:`_clearWills` 之定義、`checkAndPublish` 之定義、`streamWill` 一處、`publishWill` 內之 `authorizePublish` 與 `publish`、`setInterval` 內之呼叫、心跳與連線事件之 `publish`),確認 `checkAndPublish` 呼叫之 `authorizePublish`、`publish`、`delWill` 三者仍經 broker／持久化實例之屬性取得;Grep `_will` 於 `lib/handlers/connect.js`,確認仍於 `authenticate` 前設定.
- 站點:`src/WPubsubServer.mjs`(`sweepWills`、`guardWillSweep` 之呼叫於 `createBroker` 之後、`acceptConnect` 於 `authenticate` 兩個放行出口).
- 測試:`test/api-will-sweep.test.mjs` T-SWEEP-01~10(01~03、07、08 於子行程 `test/tools/childSweep.mjs` 執行,01~03 修前紅為子行程離開碼 1;04、05、09、10 修前紅為連線成功;06 為行為保持;07 修前紅為字面主題被發布,08 修前紅為移除失敗後仍回報已移除).

### R-BROKER-11 用戶端送來之資料量有上限:`opt.maxMessageBytes` 與通過驗證前之固定上限(2026-12-24 新增)

- 規則:
  1. **單一封包**:建 broker 時必傳 `maximumPacketSize: maxMessageBytes`(aedes 之同名選項,其預設 `0` 為不限,不得沿用).`opt.maxMessageBytes` 以 `rd.strictInt` 讀:整數 1～2147483647(可為數字字串),未給／`undefined`／`null` 取 104857600,給了而無效(含 `0`)即拒絕建構.不提供「不限」.
  2. **通過驗證前**:每一連線至多收取 `maxPreAuthBytes`(524288 位元組,固定,不設選項);交給 broker 前以 `guardPreAuth` 包裝該 socket 之 `read`,累計收取量(`socket.bytesRead`)超過即 `destroy`,不回覆、不驗證;`acceptConnect` 放行前以 `releasePreAuth` 還原,通過後不再受此限.未設 `tokens` 者亦經同一出口放行.取得資料之次數另以 `maxPreAuthReads`(4096,固定)為限,超過同樣中斷:每次取得者各為一個 Buffer,以 1 位元組小段送出時每位元組占約 540 位元組記憶體,只限位元組數時單一連線仍可占用約 250 MB.
  3. **上限只計 CONNECT 本身**:`preConnect`(CONNECT 已收齊)一開始即 `client.pause()`,驗證完成前不再讀取,由 aedes 於放行後續讀.MQTT 3.1.1 允許用戶端不等 CONNACK 即接著送訊息;aedes 自身於開始驗證時才停讀,其間仍會讀入而把後續訊息計入,使合法連線被誤斷(實測 600 KB 以上約七成).
- 計法(依 aedes 2.1.0 與實測):第 1 點以線上大小(固定標頭加其後全部)計,恰等於上限者照收,多 1 位元組即中斷連線;於解出宣告長度時即判定,不待收完,故不占用該訊息之記憶體.適用於每一種封包,含 CONNECT.已登入者另以 `client-error` 通知(`packet too large`);CONNECT 因尚無 clientId 只中斷.
- 固定值之由:合法 CONNECT 之五個欄位(clientId、遺囑主題、遺囑內容、username、password)各以兩位元組記長度,全部達上限者共 327,699 位元組,524288 不會誤拒;該封包以 536 位元組分段約 612 次,4096 次不會誤拒.
- 不得把第 2 點改成只靠第 1 點:第 1 點之預設遠大於 CONNECT 所需,未通過驗證者亦可佔用該量.
- **已知限制(未滿足,不得寫成已滿足)**:
  - 單一訊息內 JSON 之元素數與巢狀深度不限制;大小在上限內者仍會整份解析(`publish` 事件與用戶端之收訊).
  - 每一來源之連線數不限制,由部署端(防火牆、反向代理)限制.
  - 伺服端送出者不受限,用戶端之收訊無對應之上限.
  - 用戶端不預先檢查大小:超過上限之 QoS 1、2 訊息於每次重連後由 mqtt.js 重送而使連線反覆中斷,該 `publish` 至 `clear()` 才以 `Error('Connection closed')` reject;QoS 0 者遺失而 `publish` 仍 resolve(README 已載).
- 盤點:Grep `maxMessageBytes` 於 `src/WPubsubServer.mjs`(讀取與傳入 `createBroker` 各須有);Grep `guardPreAuth\(|releasePreAuth\(` 於該檔(定義外之呼叫各 1:前者緊接 `broker.handle(socket)` 之前,後者於 `acceptConnect` 之放行出口之前);Grep `broker\.handle\(` 於該檔(須 1).升級 aedes 時確認其收訊仍以 `conn.read(` 取資料,且 `maximumPacketSize` 於 MQTT 3.x 仍生效.
- 測試:`test/api-server-limits.test.mjs` T-MAXMSG-01~05(預設與有效值、無效值拒絕建構、恰等於上限照收而多 1 位元組即中斷且不派發、解出宣告長度時即判定、CONNECT 亦受限)、T-PREAUTH-01~03(未通過驗證者超過固定上限即中斷〔有、無 `tokens`〕、最大之合法 CONNECT 可登入且通過後不受此限、錯誤 token 之回應不變).

### R-AUTH-02 未設驗證時,啟動須提示一次(2026-12-24 新增)

- 規則:白名單為空(`stTokens.size === 0`:`opt.tokens` 未給、`undefined`、`null`、`[]`)者,於全部 opt 檢測通過之後、`server.listen` 之前輸出一次固定訊息:`[w-pubsub WPubsubServer] no verification is set, anyone who can connect can use this service; set opt.tokens to require it`,附 `{ fn: 'w-pubsub WPubsubServer', reason: 'noAuthenticate' }`.不受 `opt.debug` 控制;出口為 wsemi `getDiag`:`opt.funLog` 為函數者交給它,否則 `console.warn`;`funLog` 拋錯不影響啟動.每次建構各提示一次.有 `tokens` 者 0 次.
- 只提示,不改變放行(R-OPT-01 之維持行為).訊息不含任何選項之值.
- 盤點:Grep `noAuthenticate` 於 `src/`(程式 1 處,在 `server.listen` 之前;另 JSDoc 1 處).
- 測試:`test/api-server-limits.test.mjs` T-NOTICE-01~05(四種未設者各恰一次且先於開始監聽、`console.warn` 之內容、有 `tokens` 者 0 次、`funLog` 拋錯或拒絕、opt 無效而拒絕建構者不提示).

## 一之二、程式規則(opt 檢測、服務調用與 console;2026-12-04 新增,ps894)

### R-OPT-01 `WPubsubServer` 之安全相關與寫入目標 opt 給了而無效即拒絕建構

- 規則:opt 一律經 wsemi `getOptReader` 讀(須一般物件、只讀自有屬性、每鍵一次),全部檢測先於任何副作用(`new Level`、`listen`).`port`(監聽埠,`rd.strictInt` `{ use: 'port' }`)、`tokens`(安全:空陣列＝不驗證)、`storage`(持久化寫入目標)、`host`(R-OPT-06)、`maxSubscriptions`(R-BROKER-06)與 `maxMessageBytes`(R-BROKER-11)用嚴格讀取,給了而無效即同步 `throw`(非一般物件之 opt 亦拒).`tokens` 之元素由 `copyTokens`(wsemi `chkValues` 種類 `S1`)逐一驗(非空原始字串;稀疏位置不合;存取器元素不呼叫而拒),集合 `stTokens` 取檢測當下之副本,`authenticate` 之「是否驗證」(`stTokens.size === 0`)與查詢皆只用此副本,不得讀呼叫端之陣列.**不得**改回「讀不到／型別不對即當成未給」——預設 `[]` 代表全部放行(修前 `tokens: 'abc'`、`['']`、`[undefined]`、`123` 皆全部放行,實測).
- 維持之行為(不得改變):`tokens` 未給、`undefined`、`null`、`[]` 皆允許所有連線(2026-12-24 起啟動時另提示一次,R-AUTH-02);建構時白名單為空者其後呼叫端改寫該陣列亦不影響.
- 2026-12-04 收嚴:建構時非空者其後清空該陣列仍須驗證(修前 `tokens.length = 0` 即全部放行;外審指出,實測屬實).
- 訊息(固定詞彙、不帶值):`invalid opt: must be a readable object`、`invalid opt.tokens: must be an array of non-empty strings`、`invalid opt.tokens[i]: must be a non-empty string`、`invalid opt.tokens[i]: must be a readable value`(存取器元素)、`invalid opt.tokens: must be a readable array`(`length` 不可信)、`invalid opt.storage: must be a non-empty string`.
- 盤點:Grep `get\(opt` 於 `src/`(須 0);Grep `rd\.strict\(` 於 `src/`(server 3 處:`host`、`storage`、`tokens`;client 4 處:`url`、`token`、`clientId`、`handleMessage`〔2026-12-16 起〕;2026-12-11 起);Grep `rd\.strictInt\(` 於 `src/`(須 4:兩處 `port`、server `maxSubscriptions`、`maxMessageBytes`;2026-12-24);Grep `getOptReader\(` 於 `src/`(須 4:server 1、client 1、`WPubsubClientComu` 2(建構與每次呼叫)).
- 站點:`src/WPubsubServer.mjs` `copyTokens`、`getOptReader`/`rd.strict` 段、`authenticate`.
- 測試:`test/api-opt.test.mjs` R-OPT-01a(21 種無效 `tokens`,含不拋錯之存取器元素〔斷言呼叫 0 次〕)、01b(opt 非一般物件、`tokens` 存取器拋錯)、01c(未給/`undefined`/`null`/`[]` 放行)、01d(白名單)、01e(建構時 `[]` 其後改寫)、01f(建構時非空、其後清空)、02a(`storage`);無效案另斷言不開啟資料庫(攔 `Level.prototype.open`)、不監聽.

### R-OPT-02 全部 opt 鍵之讀法(全集與判定)

| 入口 | 鍵 | 讀法 | 無效時 | 判定 |
|---|---|---|---|---|
| server | `tokens` | `rd.strict`＋`copyTokens` | 拒絕建構 | 安全相關(已套) |
| server | `storage` | `rd.strict`,非空字串 | 拒絕建構 | 寫入目標(已套) |
| server | `port` | `rd.strictInt` `use:'port'` | 拒絕建構 | 決定服務開在何處(主控 2026-12-04 裁示,K3 例外;已套) |
| server | `maxSubscriptions` | `rd.strictInt`,`min: 0`,預設 1000(可為數字字串) | 拒絕建構(`invalid opt.maxSubscriptions: must be a non-negative integer`);未給／`undefined`／`null` 取 1000,`0` 不限 | 已套(2026-12-17 ps1280,R-BROKER-06):安全相關(GHSA-7rcr-g932-x8pv),改預設或靜默改不限即失去防護 |
| server | `maxMessageBytes` | `rd.strictInt`,`min: 1`、`max: 2147483647`,預設 104857600(可為數字字串) | 拒絕建構(`invalid opt.maxMessageBytes: must be an integer from 1 to 2147483647`);未給／`undefined`／`null` 取預設,無「不限」 | 已套(2026-12-24,R-BROKER-11):安全相關,靜默改預設會使使用端以為較小之上限已生效 |
| client | `url` | `rd.strict`＋`chkUrl`(R-OPT-04) | 拒絕建構 | 安全相關:憑證與訊息送往處;改預設會靜默改連 localhost(已套) |
| client | `token` | `rd.strict`,字串且 UTF-8 ≤ 65535 位元組(`''` 有效;`isstr`＋`chkByteLen`) | 拒絕建構(`invalid opt.token: must be a string of at most 65535 bytes`,非字串與超長同一訊息、不含值) | 安全相關:憑證(已套);長度上限 2026-12-12 ps1091(R-CLIENT-05):`token` 進 CONNECT 封包之 username 欄,超長者無法編碼 |
| client | `port` | `rd.strictInt` `use:'port'` | 拒絕建構 | 決定憑證送往何處(主控裁示;已套) |
| client | `clientId` | `rd.strict`＋`chkClientId`(非空字串、不含 `+`／`#`／`/`、UTF-8 ≤ 65523 位元組) | 拒絕建構(`invalid opt.clientId: must be a non-empty string without +, # or / of at most 65523 bytes`);未給／`undefined`／`null` 自動產生 `cl-<id>` | 已套(2026-12-11 ps927b,主控裁示 R5a;長度上限 2026-12-12 ps1082,理由見 R-CLIENT-04):clientId 決定收件 topic `wpubsub/res/<clientId>`(R-COMU-08)與持久 session(R-SESS-01),寬鬆讀取會靜默改用隨機 id 而失去離線補收;修前為 `rd` 寬鬆讀取、無效者自動產生 |
| server | `host` | `rd.strict`,非空字串 | 拒絕建構(`invalid opt.host: must be a non-empty string`) | 已套(R-OPT-06):決定服務開在何處;未給／`undefined`／`null` 監聽全部介面 |
| client | `handleMessage` | `rd.strict`,函數(`isfun`;次於 `url`、`port`、`token`、`clientId`) | 拒絕建構(`invalid opt.handleMessage: must be a function`;給了而未給 `clientId` 者 `invalid opt.handleMessage: must be used with opt.clientId`) | 已套(2026-12-16,R-HANDLE-01):決定確認時點,寬鬆讀取(無效改「收到即確認」)使訊息於處理中靜默遺失 |
| `WPubsubClientComu` | `handleMessage` | `rd.status(...) !== 'absent'`(先於建立 `WPubsubClient`) | 給了即拒絕建構(`invalid opt.handleMessage: must not be given to WPubsubClientComu`;含函數與讀取拋錯) | 已套(2026-12-16,R-HANDLE-01) |
| client | `timeReconnect` | `rd.int` 1~2147483647 | 改 2000 | 刻意不套:只影響重連間隔(超過上限者 Node 以 1 ms 重連,故設上限) |
| server、client | `debug`、`funLog` | `getOptReader` 內建 | 視為未給 | 警告出口,固定詞彙不帶值;server 無寬鬆鍵,`debug` 只供未宣告鍵之提示(R-OPT-07),`funLog` 另為啟動提示之出口(R-AUTH-02) |
| `WPubsubClientComu` | `opt` 整份原樣交給 `WPubsubClient`,另以 `getOptReader` 讀 `timeout`、`token` | `rd.int`(timeout,預設 300000)、`rd`(token,字串) | timeout 無效改預設;token 已由 `WPubsubClient` 嚴格讀取 | `timeout` 為執行參數(K3);`token` 供拒絕值遮罩 |
| `WPubsubClientComu` | `optReq`(第 4 參數) | `getOptReader` 讀 `timeout`、`onTrace` | timeout 無效改用建構值;onTrace 非函數視為未給 | 每次呼叫覆蓋建構 `opt.timeout` |
| `WPubsubClientComu` | 建構 `serviceName`、`funcs`(位置參數,非 opt) | `isestr`/`isearr` | `'[empty]'`/`[]` | 刻意不套:設計為「允許只當 client 調用」,與驗證無關;唯 `serviceName` 以 `wpubsub/` 開頭者同步拋 `invalid serviceName: must be a string not starting with wpubsub/`(R-COMU-08,2026-12-11) |
| `WPubsubClientComu` | `reqServiceFunc` 之 `serviceName`、`func`(必須參數,非 opt) | `isestr`＋不含 `+`／`#`;`serviceName` 另不得以 `wpubsub/` 開頭 | reject 固定訊息 | 已套(R-COMU-07、R-COMU-08):無效會使 topic 被 broker 拒收並無限重連;保留前綴者可組出他人之收件 topic |

- 非一般物件之 `opt`(類別實例、原型帶設定、`Map` 等)自 2026-12-04 起於兩建構子一律拒絕(因各有 strict 鍵);修前以 `lodash get` 讀(含繼承屬性).
- worker 版:引數經結構化複製傳入 worker(類別實例變一般物件而被接受、函數如 `funLog` 於主執行緒拋 `DataCloneError`);建構於 worker 內拋出時,主執行緒收 `error` 事件(訊息同上),其後呼叫以同一訊息 reject(實測,試建之 `w-pubsub-client.wk.umd.js`).
- 測試:`test/api-opt.test.mjs` R-OPT-02b(server port 有效值與未給/null)、02c(client 寬鬆鍵之 `opt.debug` 警告、不帶值;2026-12-11 起寬鬆鍵只剩 `timeReconnect`)、T-OPT-CID-01(`clientId` 給了而無效之 13 種值、存取器拋錯、`WPubsubClientComu` 提供者與僅調用者各 1,皆同步拋 V19 訊息且不連線)、T-OPT-CID-02(未給／`undefined`／`null` 自動產生 `cl-` 開頭,有效者含 `:`、`-` 原樣使用)、T-OPT-CID-03(兩建構子:65523 位元組之 `clientId` 以原值連線、65524 位元組同步拋 V19 訊息且不連線)、`test/unit-chk-client-id.test.mjs` T-CID-01~03(`chkClientId` 單元:無效值、有效值、65523／65524 邊界之單與多位元組)、03a(client `url`/`token`;`token` 之拒絕訊息 2026-12-12 ps1091 起為 `invalid opt.token: must be a string of at most 65535 bytes`,長度上限之案見 `test/api-token-limit.test.mjs` T-TOKEN-01~04)、03b(client opt 非一般物件)、03c(client 有效值與 port 未給/null,以實際 TCP 連線目標驗)、03d(`timeReconnect` 上限)、04a/04b(兩建構子之無效 `port`,15 種)、05a~f(R-OPT-04).
- 變異(30 項皆殺):`tokens`/`storage`/`url`/`token`/兩處 `port` 改寬鬆讀取、拿掉元素檢測或索引、拿掉埠範圍或 `timeReconnect` 上限、改 `timeReconnect` 預設、opt 先展開再讀、白名單判定恆真、是否驗證改讀呼叫端原陣列、檢測前開啟資料庫、`chkUrl` 各檢查逐項拿掉、不改寫 `ssl`/`tls`.

### R-OPT-04 client 之 `opt.url` 須恰為 `<協定>://<主機>`(2026-12-04,ps894b)

- 規則:協定限 `mqtt`、`mqtts`、`tcp`、`ssl`、`tls`、`ws`、`wss`(不分大小寫);主機為名稱(含 Unicode 字母、數字、`.`、`-`、`_`)、IPv4 或 `[IPv6]`;不得帶帳密、埠、路徑(含尾端 `/`)、查詢、錨點、空白.檢查先於任何連線,訊息固定詞彙不回顯 url:`… must use one of the protocols …`、`… must not contain user info (use opt.token)`、`… must be <protocol>://<host> without port, path, query or hash (use opt.port)`.連線字串中 `ssl`/`tls` 改寫為 `mqtts`.
- why(實測,mqtt 5.16.1,本套件以 `${url}:${port}` 組字串):不認得之協定(`ftp`、`http`、`wx`)靜默改明文 `mqtt`;`user:pass@` 覆蓋 `opt.token`;只夾帶埠者被忽略或變形(`ws://h:9001` 路徑成 `/:9001`);尾端 `/`、路徑、`?`、`#` 使 `opt.port` 失效,改連 url 內之埠、無者連 1883(ws 連 80);`?clientId=` 覆蓋 clientId;無 `//` 之 `'localhost'` 連往主機 `"<port>"`.瀏覽器版 mqtt.js 只認 `mqtts`、`wss` 為加密,`ssl://`、`tls://` 退回明文 `ws`(以其 `dist/mqtt.esm.js` 加 `manualConnect` 實測).
- 協定清單依據:mqtt.js 於 Node 註冊 `ws`、`wss`、`mqtt`、`tcp`、`ssl`、`tls`、`mqtts`(`mqtt/build/lib/connect/index.js` `protocols`);小程式用之 `wx`、`ali` 系不收;`+unix` 與 `host:port` 組法不相容,不收.升 mqtt 時須重核此清單與瀏覽器版之安全協定清單.
- 盤點:Grep `protocolsUrl|chkUrl\(url\)` 於 `src/WPubsubClient.mjs`(清單 1 處、呼叫 1 處且在 `rd.strict('url'` 之後、`mqtt.connect` 之前);Grep `urlBroker` 須含 `ssl|tls` 改寫.
- 測試:R-OPT-05a(協定)、05b(帳密;訊息不含帳密)、05c(形式 18 種)、05d(有效寫法連往其主機與 `opt.port`)、05e(7 種協定各以其傳輸方式抵達本機收訊端:`mqtt`/`tcp` 送含 token 之 CONNECT、`mqtts`/`ssl`/`tls`/`wss` 送 TLS 交握、`ws` 送升級請求)、05f(`ssl`/`tls` 交給 mqtt 為 `mqtts`).
- 範圍外:`ws` 路徑(如 `ws://host/mqtt`)不支援(修前路徑會被併上 `:port` 而變形);需要時另以新鍵設計.

### R-OPT-06 server 之 `opt.host`(監聽位址;2026-12-11 新增,ps927b,主控裁示 H1a)

- 規則:`WPubsubServer` 之 `opt.host` 為選配,以 `rd.strict('host', '', isestr, 'a non-empty string')` 讀取,與其他鍵同於任何副作用(`new Level`、`listen`)前檢測;給了而非非空字串(含讀取拋錯)即同步拋 `invalid opt.host: must be a non-empty string`.未給、`undefined`、`null` 時 `server.listen(port, cb)`(監聽全部介面,與修前相同);有給時 `server.listen(port, host, cb)`.位址不存在於本機者由 `net` 之 `error` 事件以既有之 `server-error` 通知、不發 `server-listen`,`clear()` 正常返回.`server-listen` 事件之引數另帶 `address: server.address()`(實際之監聽位址與埠),`port` 照舊.
- 不做:不檢查位址格式(交給 `net`;非位址字串者以 `server-error` 呈現);不提供多位址監聽.
- 盤點:Grep `rd\.strict\('host'` 於 `src/WPubsubServer.mjs`(須 1,在 `rd.strict('storage'` 之前);Grep `server\.listen\(` 於該檔(須 2:有無 `host` 兩分支);Grep `address: server\.address\(\)`(須 1).
- 站點:`src/WPubsubServer.mjs:142-143`(讀取)、`:369-379`(`listen` 與 `server-listen`).
- 測試:`test/api-opt.test.mjs` T-HOST-01(未給、`undefined`、`null`:監聽全部介面、事件帶 `address`)、T-HOST-02(`127.0.0.1`:只在該位址監聽、可連線)、T-HOST-03(無效值與存取器拋錯:拒絕建構、不開資料庫、不監聽)、T-HOST-04(本機不存在之位址 `192.0.2.1`:`server-error`、無 `server-listen`、`clear()` 返回).`pubsub.test.mjs`、`pubsub_comu.test.mjs` 之事件序列只取 `server-listen` 之 `port`(`address` 隨機器之 IPv4／IPv6 而異).

### R-OPT-07 未宣告之選項鍵須可提示:`getOptReader` 傳入 `known`(2026-12-24 新增)

- 規則:每一處 `getOptReader` 皆傳入 `known`(該入口宣告之全部鍵);`opt.debug` 為 `true` 時,其餘之鍵以固定訊息 `[<標籤>] invalid opt.<鍵>: unknown option, ignored` 提示(每行程每鍵一次,只列鍵名、不讀其值).未給 `debug` 者不提示;未宣告之鍵照舊忽略,不拒絕.
- 鍵名清單(新增、移除選項時須同步):

| 入口 | 清單 | 位置 |
|---|---|---|
| `WPubsubServer` | `keysOpt` | `src/WPubsubServer.mjs` |
| `WPubsubClient` | `keysOptClient` | `src/clientInner.mjs` |
| `WPubsubClientComu` 建構 | `keysOptComu`(`keysOptClient` 加 `timeout`) | `src/WPubsubClientComu.mjs` |
| `reqServiceFunc` 之 `optReq` | `keysOptReq` | `src/WPubsubClientComu.mjs` |

- 轉交時不重複提示:`WPubsubClientComu` 把 `opt` 原樣交給 `WPubsubClient`,後者若再以自己之清單提示,`timeout` 會被誤報、其餘之鍵重複一次;故由 `WPubsubClientComu` 於建立期間把該 `opt` 登記於套件內部之 `optForwarded`(`WeakSet`,`src/clientInner.mjs`),`WPubsubClient` 見之即不提示,建立結束(含拋錯)即移除,同一物件其後直接交給 `WPubsubClient` 者照常提示.
- 盤點:Grep `getOptReader\(` 於 `src/`(4 處呼叫皆須帶 `known`);Grep `optForwarded\.(add|delete|has)\(` 於 `src/`(各 1).
- 測試:`test/api-server-limits.test.mjs` T-KNOWN-01~04(四個入口之未宣告鍵各提示一次、宣告之鍵皆不提示、未給 `debug` 不提示、轉交不重複且登記會移除).

### R-COMU-02 `funcs` 為空時不訂閱任何主題

- 規則:`procSubscribe` 以 `Array.isArray` 判是否為陣列(不得用 wsemi `isearr`:空陣列之 `isearr` 為 false,會包成 `[[]]` 而呼叫 `subscribe([])`,印出 `Invalid topic empty_topic_list`).`funcs` 入口之 `isearr` 判定無此問題(`[]`、`['']` 皆得 `[]`),維持.
- 盤點:Grep `Array.isArray` 於 `src/WPubsubClientComu.mjs`(須 1,位於 `procSubscribe`).
- 測試:`test/api-opt.test.mjs` R-COMU-02(`[]`、`['']`、未給、字串;記錄 `MqttClient.prototype.subscribe` 之引數只見探針、server 端只見探針訂閱,仍可調用他人服務).

### R-COMU-03 服務端之 resolve／reject 值以 JSON 可表示者原樣傳回(Error 轉一般物件、憑證遮罩;`pmConvertResolve` 刻意不套)

- 規則:`procInput` 以 `.then`/`.catch` 組 `{ state: 'success' | 'error', msg }`,**不改用** wsemi `pmConvertResolve`:該函數會把形似 `{ reason: 'cancelled' }` 者改判 `state: 'cancelled'`、`msg: ''`(其說明亦明載外部值勿以它分類),而調用端 `procOutput` 只認 `success`/`error`,將落入 `invalid response`／懸置.字串、`0`、`null`、一般物件等 JSON 可表示者原樣;任何深度之 Error 依 R-COMU-04 轉一般物件;拒絕值依 R-COMU-04 遮憑證.線上格式仍為 `{ state, msg }`,新舊版互通.
- 測試:`test/api-opt.test.mjs` R-COMU-03(含 `{ reason: 'cancelled', code: 7 }`、字串、`0`、`null`);直接套 `pmConvertResolve` 之變異此案紅(10 秒防懸置).`test/api-comu-rpc.test.mjs` R-COMU-04a~l、R-COMU-05i.

### R-COMU-04 傳輸值之編碼與憑證遮罩(2026-12-05 新增,排程第 901 項)

- 規則:`input`、resolve 值與 reject 值共用同一份 `toWire`:以 `JSON.stringify` 之 replacer,凡任何深度之 Error 先經 wsemi `maskDiagErr(e, getDiagSecrets({ values: [token] }))` 再轉一般物件.一般物件為「自有可列舉屬性(排除 `stack`)＋ `name`、`message`、`code`、`cause`、`errors`」;不傳 `stack`,呼叫端不重建 Error 實例.**判定以原值為準**:`JSON.stringify` 先套用 `toJSON` 才呼叫 replacer,故真正之 Error 實例以 holder 之原值處理,其自定義 `toJSON`(如 AxiosError,回傳含 `stack` 與設定)一律不採用(主控 2026-12-05 裁定維持:自有屬性含循環者,拒絕時退基本欄位、放在成功值內回 `invalid result`).**Error 之判定只有 `isRealError`**(`instanceof Error`,或內部標籤為 `[object Error]`／`[object DOMException]`,含跨 realm;主控 2026-12-05 裁定):只具字串 `name`、`message` 之一般物件或類別實例不是 Error,依 JSON 語意傳輸、放在成功值內不遮,放在拒絕值內仍受拒絕值之整份遮罩;不得改用 lodash `isError`(其鴨子型別使成功值內之類別實例之密碼類鍵被遮成 `***`).`maskDiagErr` 之遮罩副本仍為真正之 Error(wsemi 1.9.103 實測:一般、子類別、`AggregateError`、原型為 null、跨 realm、深層改走 `maskDiagCopy` 者皆是),故判定可對副本施行.同一 Error 於一次編碼內回同一個一般物件(`seen`),使指回祖先之循環(自指、互指、經一般物件指回)由 `JSON.stringify` 偵測而拋錯(依 R-COMU-05 退回基本欄位);不得靠遞迴到堆疊溢位——溢位可能發生於 `maskDiagErr` 內部而被其吞掉,送出截斷之巢狀內容,結果隨堆疊深度而異.拒絕值之頂層另整份經 `maskDiagErr`(含字串與非 Error 物件);input 與成功值之一般資料不遮,僅其中之 Error 走同一轉換.其餘值依 JSON 語意(`undefined`／函數／`NaN` → `null`、`Date` → ISO 字串、`Map` → `{}`).「Error → 一般物件」與遮罩為本套件自有之傳輸規則,不收進 wsemi.
- why:修前 Error 經 JSON 後成 `{}`(帶 `code` 者只剩 `code`),Error 之 message 與 `cause` 遺失;新規則使兩端一致且不傳 stack.憑證遮罩讓 Error 之 message 首次真正到達對方時不再帶出網址帳密與 broker token.自定義 `toJSON` 若採用,`stack` 照樣送出且 input／成功值內之 Error 完全不遮(ds901w 之初版即如此,2026-12-05 審計實測).
- 限制:自有屬性含不可序列化者之 Error(如帶循環之 `request` 屬性)依 R-COMU-05 處置.**`maskDiagErr` 不以只在類別原型存取器上之 `code`、`cause`、`errors` 判定需否遮罩**(wsemi 1.9.110;2026-12-09 經 RPC 實測):`name`、`message`、自有屬性皆無可遮者回原物件,`errToObj` 直接讀原型 getter,字串 `code`、非 Error 之 `cause`／`errors` 原樣傳出(其中之 Error 由 replacer 另行遮罩);任一處需遮而建副本時,該三者於副本上遮罩.屬 wsemi 之限制(其 JSDoc 已載),記於回饋,不在本套件繞過.訊息含憑證之 `DOMException`(1.9.108 時整個值傳不過去)自 wsemi 1.9.109 起遮罩後照傳 `name`、`message`、`code`(R-COMU-04o).跨 realm 之 `DOMException` 分支於 Node 無法構造,未測.
- 讀遮罩結果之原型欄位者(升 wsemi 時逐一核對):`errToObj`(`Object.keys`、`name`、`message`、`code`、`cause`、`errors`)、`pickErrBase`(`name`、`message`、`code`)、`isRealError`(`instanceof`、內部標籤);盤點:Grep `maskDiagErr\(` 於 `src/`(須 3,皆在 `WPubsubClientComu.mjs`,結果只交給此三者與 `toWire`).
- 盤點:Grep `let pickErrBase|let isRealError|let errToObj|let toWire|let encodeOutput` 於 `src/WPubsubClientComu.mjs`(各 1);Grep `maskDiagErr\(` 於該檔(須 3:replacer、拒絕值頂層、不可序列化退路);Grep `getDiagSecrets\(`(須 1);Grep `isError` 於 `src/`(須 0);Grep `isRealError\(` 於該檔(須 3:replacer 之取原值與判定、不可序列化退路);`Array.isArray` 仍須恰 1(R-COMU-02).
- 站點:`src/WPubsubClientComu.mjs:138-154`(`pickErrBase`)、`:156-163`(`isRealError`)、`:165-196`(`errToObj`)、`:198-220`(`toWire`)、`:222-241`(`encodeOutput`)、`:346,354`(procInput 成功／失敗)、`:476`(input).
- 測試:`test/api-comu-rpc.test.mjs` R-COMU-04a(Error→`{name,message}`)、04b(TypeError＋code)、04c(AggregateError＋cause)、04d(resolve 內 Error)、04e(input 內 Error)、04f(監聽器同步拋 Error)、04g(拒絕值之字串、物件、Error 遮憑證,逐字比對)、04h(無 stack)、04i(Date／Map／undefined／NaN 之 JSON 語意)、04j(input 與成功值內之 Error 遮憑證、一般資料不遮)、04k(其他自有屬性保留)、04l(自定義 `toJSON` 之 Error)、04m(只具字串 name、message 之類別實例與一般物件不算 Error:input 與成功值逐字原值、拒絕值整份遮罩、不可序列化者回 `invalid reason`)、04n(跨 realm Error 與 `DOMException`)、04o(訊息含 token、網址帳密之 `DOMException` 於拒絕值、成功值、input、`cause` 與不可序列化退路皆遮罩後照傳含 `code`)、05f/05g(不可序列化與循環之 Error 退回 name/message;同一 Error 多次引用非循環者照常)、05l(一次編碼內同一 Error 只轉換一次、循環不靠堆疊溢位.**計次前提**(2026-12-08 起):只計本套件自身之呼叫(呼叫端為 `src/WPubsubClientComu.mjs`),不以屬性讀取次數推本套件之行為——相依之遮罩讀哪些屬性、讀幾次非本套件之規格.轉換以 `errToObj` 對 Error 之 `Object.keys` 計,逐一列出被轉換之 Error(每個恰一次;`errToObj` 改用他法列舉時單一 Error 案即紅,須同步改本案之計法);循環以本套件呼叫之 `JSON.stringify` 所拋為 `TypeError`(偵測到循環)而非 `RangeError`(堆疊溢位)驗.`seen` 之兩條登記〔原值、遮罩副本〕各有只有它抓得到之案——重複引用之**成功值**須有 message 含 token 之 Error〔遮罩副本與原值不同一〕,否則兩條登記同一鍵而分不出;成功值內之自指與互指亦各一案).

### R-COMU-05 不可序列化之 input／resolve／reject 以固定字串 reject(2026-12-05 新增)

- 規則:編碼失敗(BigInt、循環、`toJSON` 拋錯、讀取拋錯)不得懸置.`input` 於訂閱與發布前 reject `'invalid input: must be serializable to JSON'`(原為原生 `TypeError`);resolve 值改回報失敗 `'invalid result: must be serializable to JSON'`;reject 值為 `'invalid reason: must be serializable to JSON'`(詞彙依 dspec〈輸入參數之檢測機制〉§6 之序列化類 `serializable to JSON`).reject 值為 Error 而僅其屬性不可序列化者,退回 `{ name, message, code }`(只取字串或有限數).console 只印固定詞彙與本地 func 名(由 topic 查 `kpTopic`,不得用線上傳入之 `func`),不含值(V19、V20).
- 盤點:Grep `(Promise\.reject\(|msg: )'invalid (input|result|reason): must be serializable to JSON'` 於 `src/WPubsubClientComu.mjs`(須 3);Grep `is not serializable to JSON`(須 1,固定詞彙);Grep `encodeOutput\('(success|error)', (res|err), funcLocal\)`(須 2).
- 站點:`src/WPubsubClientComu.mjs:222-241`(encodeOutput 之退路)、`:335`(`funcLocal`)、`:473-480`(input 編碼).
- 退回基本欄位之 `code` 只取字串(含空字串)或有限數(含 `0`、負數、小數);`NaN`、`±Infinity`、物件、陣列、布林、`null`、BigInt、Symbol 與未給者不留(`pickErrBase`).
- 測試:`test/api-comu-rpc.test.mjs` R-COMU-05a~c(resolve)、05d~e(reject)、05f~g(Error 屬性不可序列化)、05h(input 且無 subscribe/publish)、05i(之後正常呼叫)、05j(console 只含本地 func 名)、05k(退回基本欄位時 `code` 之 15 種值:留與不留)、05l(同一 Error 只轉換一次,見 R-COMU-04).

### R-COMU-06 請求逾時、單一結局與清理(2026-12-05 新增)

- 規則:建構 `opt.timeout`(毫秒,`rd.int` `{use:'timer'}`)預設 `300000`,`0` 表不逾時;每次呼叫之 `optReq.timeout` 覆蓋,無效值依 K3 改用預設(`opt.debug` 時警告).起算於呼叫當下(涵蓋等上線、訂閱、發布、等回應),計時一律用 wsemi `pmTimeout`(不自寫 `setTimeout`／`Promise.race` 計時器),`timeout=0` 不包.逾時 reject 固定字串 `'request timeout'`(不傳 pmTimeout 之 Error,以免與服務端之 `code:'TIMEOUT'` 混淆).逾時或失敗後刪 `kpPm[id]`、不自 unsubscribe;`bDone` 使逾時後不再發布.`clear()` 先設 `bCleared` 並把 `kpPm` 內全部等待者 reject `'client cleared'`,並中止提供服務端之等待(R-COMU-09),再呼叫原 `clear`;其後呼叫立即 reject 同字串.`optReq.onTrace` 觀察 `pmTimeout` 之 `start`／`timeout`／`settle` 事件(轉交使用者,事件物件凍結);包裝函數須把使用端回調之回傳值交還 wsemi `getTrace`,其 rejection 才會被忽略(不交還即成未處理之拒絕,Node 預設結束行程);`timeout=0` 時不呼叫.本次呼叫之無效值警告依 `optReq.debug`／`optReq.funLog`.
- 限制:逾時只代表呼叫端不再等,**不取消**服務端之執行;呼叫自身提供之服務而當下離線者,逾時後上線仍會發布.`clear()` 後 `WPubsubClient` 內等上線之計時器仍可能撐住行程最長 201 秒(R-CLIENT-02 之既有行為).
- 盤點:Grep `pmTimeout\(` 於 `src/`(須 2,皆於 `WPubsubClientComu`:`reqServiceFunc` 與提供服務端之 `waitProc`);Grep `Promise\.reject\('request timeout'\)`(須 1);Grep `(pm\.reject|Promise\.reject)\('client cleared'\)`(須 2:`clear` 之了結與其後呼叫);Grep `return onTrace \? onTrace\(e\) : undefined`(須 1).
- 站點:`src/WPubsubClientComu.mjs` 之 `timeoutDefault`(建構預設)、`reqServiceFunc`(每次呼叫之讀取、已 `clear` 者、`send`、`trace`、`pmTimeout`)、`wpc.clear` 之包裝.
- 測試:`test/api-comu-rpc.test.mjs` R-COMU-06a(200ms 逾時與事件序)、06b(每次呼叫覆蓋與 `0`)、06c(預設 300000 以假時鐘驗)、06d(無效值改用 300000)、06e(逾時後服務端才 resolve)、06f(無 broker 逾時後上線不發布)、06g(300000 計時器皆清除)、06h(等回應中 `clear()`)、06i(`clear()` 後呼叫)、06j(了結後不留等待者:以同 id 之到回應走無等待者路徑為證)、06k(多筆等待中 `clear()`)、06l(建構之 `timeout` 無效／`0`／數字字串與警告)、06m(`onTrace` 拋錯與 rejection)、06n(請求與回應之發布、兩端之訂閱皆 QoS 2)、06o(`timeout:1` 以 1 ms 啟動並 reject 固定字串;`timeout:0` 於服務端扣住回應期間不逾時、回應到即成功)、06p(自己提供之服務立即 reject／resolve、訂閱失敗、發布失敗、等回應中 `clear()`、逾時,`timeout` 為 `0` 與 `8000` 皆無未處理之拒絕;含自行收集 `unhandledRejection`,植入 `pmm.then(() => {})` 之對照變異轉紅).

### R-COMU-07 必須參數、訂閱失敗與未知回應(2026-12-05 新增)

- 規則:`reqServiceFunc` 之 `serviceName`、`func` 須為非空字串且不含 `+`／`#`,組出之 topic 須 ≤ 65535 位元組;無效時於任何副作用前 reject,訊息固定、不回顯值:`invalid serviceName: must be a non-empty string without + or #`、`invalid func: must be a non-empty string without + or #`、`invalid topic: must be a non-empty string without + or # of at most 65535 bytes`;`serviceName` 以 `wpubsub/` 開頭另 reject `invalid serviceName: must be a string not starting with wpubsub/`(R-COMU-08).收件 topic 之訂閱失敗即 reject 該錯誤、不發布(2026-12-11 前為請求 topic 之訂閱).`procOutput` 先以 `id` 查 `kpPm`:有等待者且 `mode` 不為 `input` 時,凡 `func` 非字串、`mode` 不為 `output`、或 `output.state` 不為 `success`／`error`,一律 `pm.reject('invalid response')`(三種情形同一字串),不 console 回應內容、不 throw;`mode` 為 `input` 者照舊忽略,不得因此 reject 等待者(修前為自己請求之回送;2026-12-11 依 topic 分派後,只可能是他人直接發至收件 topic 之訊息);無等待者時維持原處理(驗證後非 output 者忽略、無效訊息由 message 處理端記錄:`func` 缺漏、空字串或非字串記錄 `invalid func`,`mode` 無效記錄 `invalid mode`).提供該 topic 之服務端(`procInput`)收到 `mode` 無效之訊息亦記錄 `invalid mode`.**2026-12-11 起訊息依 topic 分派**(R-COMU-08):收件 topic 上者只交 `procOutput`,其餘(請求 topic)只交 `procInput`(修前每則訊息皆交兩者,以「有無等待者／是否為服務端」區分記錄處);故 `procInput`(`:362`)只記錄請求 topic 上之 `invalid mode`,`procOutput`(`:490`)只記錄收件 topic 上無等待者之 `invalid mode`,兩處各管一種 topic、不互為備援.`invalid mode[${mode}]` 一律改為 `invalid mode`.
- 盤點:Grep `pm\.reject\('invalid response'\)` 於 `src/`(須 1);Grep `return Promise\.reject\('invalid (serviceName|func|topic):` 於 `src/WPubsubClientComu.mjs`(須 3);Grep `invalid mode\[` 於 `src/`(須 0).
- 站點(2026-12-11):`src/WPubsubClientComu.mjs:535-551`(參數、保留前綴、請求 topic 與收件 topic)、`:595`(收件 topic 之訂閱)、`:460-478`(procOutput 等待者分支)、`:362,490`(invalid mode)、`:504-520`(依 topic 分派).
- 測試:`test/api-comu-rpc.test.mjs` R-COMU-07a(無效 serviceName/func/topic、剛好 65536 與多位元組超長、無 subscribe／publish／close、clear 完成)、07b(收件 topic 之訂閱失敗)、07c(未知 state)、07d(mode bogus)、07e(func 非字串)、07f(自己提供之服務由自己調用照常完成;2026-12-11 依 topic 分派後自己之請求不再回送至收件 topic,本案已不經 `procOutput` 之 `mode:'input'` 分支,該分支改由 07l 驗)、07g(請求之發布失敗即 reject 該錯誤)、07h(有等待者時 `func` 缺漏／空字串／null 或 `state` 缺漏〔output 缺漏、為 null、無 state〕皆 reject `invalid response`)、07i(無等待者時 `func` 缺漏／空字串／null／非字串,調用端記錄 `invalid func`;以 raw 扮演服務端,使記錄只可能來自調用端之 `procOutput`)、07j(同一則 mode 無效之訊息:送至呼叫端之收件 topic 使同 id 之等待者 reject `invalid response`;送至請求 topic 由服務端記錄 `invalid mode`)、07k(serviceName、func 之 `+`／`#` 在頭、中間、尾端、單獨與重複皆以各自之固定訊息 reject,無 subscribe／publish)、07l(有等待者時收件 topic 上同 id 之 `mode:'input'` 訊息被忽略、不 reject 不記錄,其後之有效回應照常 resolve;以 raw 直接發至收件 topic;2026-12-11 外審指出 07f 已測不到該分支而補,刪除該分支之變異由本案殺);`test/api-opt.test.mjs` R-LOG-01(`invalid mode` 逐字、不帶值).

### R-COMU-08 服務調用之 topic 分離:請求 topic 只給提供者,回應只送呼叫者之收件 topic(2026-12-11 新增,ps927b,主控裁示 R1a、R2)

- 規則:
  - **提供者**(`funcs` 非空)只訂閱自己之請求 topic `<serviceName>:<func>`(R-COMU-02 不變).**呼叫端**不訂閱請求 topic,只訂閱自己之收件 topic `wpubsub/res/<clientId>`(`prefixInbox`;`clientId` 為實際所用者,含自動產生之 `cl-<id>`);收件 topic 於**首次** `reqServiceFunc` 時才以 QoS 2 訂閱並共用(`ensureInbox`;只提供服務者不訂閱),SUBACK 後才發布請求;訂閱失敗即清除快取、該次請求 reject 該錯誤、不發布,下次調用重試.
  - 請求訊息帶 `replyTo: <收件 topic>`.提供者(`procInput`)於執行服務前驗 `replyTo`:須為字串、以 `wpubsub/res/` 開頭、其後為 `chkClientId` 成立之單一層(非空、無 `+`／`#`／`/`、≤ 65523 位元組,故整個 `replyTo` ≤ 65535 位元組);無效即**不執行服務、不發布任何訊息**,只拋固定詞彙 `invalid replyTo` 由 message 處理端記錄(不回顯其值).有效者回應以 QoS 2 發布至 `replyTo`.
  - 訊息依 topic 分派:收件 topic 上者只交 `procOutput`,其餘只交 `procInput`(R-COMU-07).
  - `serviceName` 不得以 `wpubsub/` 開頭(`prefixReserved`,區分大小寫):建構(`new WPubsubClientComu`)同步拋、`reqServiceFunc` reject,兩入口同一句 `invalid serviceName: must be a string not starting with wpubsub/`.`clientId` 須符合 `chkClientId`(R-OPT-02,建構即拒絕).
  - 收件 topic 之長度於入口保證:`chkClientId` 限 `clientId` ≤ 65523 位元組(`wpubsub/res/` 12 位元組＋65523＝65535),逾者建構即拒絕(2026-12-12 ps1082,主控裁示;兩建構子同一判定).`reqServiceFunc` 於任何副作用前只需以 `chkTopicPub` 檢驗請求 topic(R-COMU-07),不另檢收件 topic(1.0.101 於此處之 `chkTopicPub(inboxTopic)` 與 `replyTo` 之長度檢查,於入口限長後不可達而移除).
  - **無相容層**:新舊版之提供者與呼叫端不互通(舊呼叫端之請求無 `replyTo`,新提供者記錄 `invalid replyTo`;舊提供者回覆至請求 topic,新呼叫端未訂閱而逾時).README〈Breaking changes (service call isolation and sessions)〉載明兩端須同版.
- why:修前呼叫端訂閱請求 topic 以收回應,每個呼叫端皆收到其他呼叫端之請求(含 `input`)與回應(含結果),並使 broker 替每個持久 session 之呼叫端排隊他人之流量(死 session 無限成長,見 R-SESS-01).
- **碰撞分析**(收件 topic 不與任何請求 topic 相同,依此規則成立):請求 topic 為 `<serviceName>:<func>`,只有 `serviceName` 以 `wpubsub/` 開頭才會以 `wpubsub/` 開頭,已被保留前綴擋下;收件 topic 恰 3 層(`clientId` 不含 `/`).反例(保留前綴之理由):`clientId` 可含 `:`,若允許 `serviceName` 為 `wpubsub/res/X`、`func` 為 `f`,其請求 topic `wpubsub/res/X:f` 即等於 `clientId` 為 `X:f` 者之收件 topic.一般發布／訂閱不受保留前綴限制(信任邊界,見下).
- **信任邊界**(主控裁示 R6a,文件化而不實作):本規則只使「照本套件用法之呼叫端」彼此收不到;持 token 者仍可明確訂閱任何主題(含 `wpubsub/res/#`、`#`)讀取請求與回應,broker 端未做主題授權.需防持 token 者須待授權機制(state〈已知缺口〉).
- 範圍外(主控裁示):同一服務多個提供者時每個都執行並回覆(重複執行;呼叫端以先到者為準);worker 版.另觀察(未修):建構之 `serviceName`／`funcs` 不檢 `+`／`#`(只影響自身之訂閱),記於 state.
- 盤點:Grep `prefixInbox|prefixReserved` 於 `src/WPubsubClientComu.mjs`(各宣告 1);Grep `startsWith\(prefixReserved\)`(須 2:建構、`reqServiceFunc`);Grep `throw new Error\(\`invalid replyTo\`\)`(須 1,在 `core` 之前);Grep `wpc\.publish\(replyTo,`(須 1);Grep `wpc\.subscribe\(`(須 2:`procSubscribe` 之請求 topic、`ensureInbox` 之收件 topic);Grep `replyTo: inboxTopic`(須 1);Grep `topic === inboxTopic`(須 1);Grep `chkTopicPub\(inboxTopic\)`(須 0,長度改由 `chkClientId` 保證);Grep `chkByteLen\(v, 65523\)` 於 `src/chkClientId.mjs`(須 1).
- 站點(2026-12-12):`src/WPubsubClientComu.mjs:24-26`(常數)、`:114`(建構之保留前綴)、`:147-163`(`inboxTopic`、`ensureInbox`)、`:370-375`(`replyTo` 驗證)、`:433`(回覆)、`:506`(分派)、`:540`(`reqServiceFunc` 之保留前綴)、`:579`(`replyTo`)、`:593`(`ensureInbox`);`src/chkClientId.mjs`(單一判定,含長度上限;`WPubsubClient` 與本檔共用);`src/clientInner.mjs`(內部取得實際 `clientId`,不屬公開介面).
- 測試:`test/api-comu-iso.test.mjs` T-COMU-ISO-01(呼叫端 A、B 互相收不到對方之請求與回應,對稱)、ISO-02(server 所見訂閱:呼叫端只有收件 topic、提供者只有請求 topic)、ISO-03(信任邊界之記錄:B 收不到;以 `#` 訂閱之一般用戶端收得到)、T-COMU-REPLY-01(18 種無效 `replyTo`:不執行、提供者不發布、每則一筆 `invalid replyTo` 且不回顯;有效者照常)、T-COMU-SVC-01b(`reqServiceFunc` 之保留前綴:reject、無 subscribe／publish;對照照常)、T-COMU-INBOX-01(clientId 65523 位元組〔收件 topic 恰 65535;單位元組與多位元組〕照常往返;65524 位元組建構即拋、server 無其任何事件、無未處理之拒絕);`test/api-opt.test.mjs` T-COMU-SVC-01a(建構之保留前綴:提供者與僅調用者皆拒絕、不連線);`test/api-comu-rpc.test.mjs` 05j、06j、06n(兩端訂閱與發布皆 QoS 2,含收件 topic)、06p、07b、07c~e、07h~j 依新協定改寫;`test/api-proto-key.test.mjs` R-CLIENT-01(原型名稱為 id 時之回覆送至收件 topic);`test/pubsub_comu.test.mjs`(B 之訂閱為自身服務與自己之收件 topic);`test/api-session.test.mjs` T-SESS-06(收件 topic 之訂閱被 broker 拒絕〔SUBACK 128〕:該次 reject 該錯誤且不發布、下次調用重新訂閱並成功、其後不重複訂閱;殺 `ensureInbox` 失敗重置之變異).

### R-COMU-09 提供服務端之等待須有終點(2026-12-24 新增)

- 規則:
  1. 收到請求而沒有任何 `procFun` 監聽器者,立即回覆拒絕值 `'no procFun listener'`(固定字串),不等待.
  2. 有監聽器者以 `waitProc` 等 `pm`,至多等本端建構之 `opt.timeout`(`timeoutDefault`,預設 300000,`0` 不設上限);計時用 wsemi `pmTimeout`.逾時回覆拒絕值 `'procFun timeout'`(固定字串),其後才了結之 `pm` 不再回覆,監聽器內之工作不取消.
  3. `clear()` 時仍在等待者立即結束等待、清除計時器,且不回覆(連線將關閉;呼叫端由其逾時了結);`clear()` 之後才輪到處理者(含監聽器內呼叫 `clear()`)不建立計時器.未清除之計時器會使行程於 `clear()` 後多活至 `timeout`.
  4. 兩個固定字串不經憑證遮罩,原樣送出.
- 「沒有監聽器」之判定:`evEmit` 回傳 `false` 且 `funSettle` 未被呼叫(監聽器同步拋錯時 `evEmit` 亦回傳 `false`,但已呼叫 `funSettle`).只認 `false`:使用端覆寫回傳物件之 `emit` 而不回傳值者,不得被當成沒有監聽器.
- why:原無監聽器或 `pm` 從未了結時,提供端永不回覆且該請求之資料一直保留;呼叫端只能等自己之逾時,`timeout` 為 `0` 者永不返回.
- 使用端須知(README 已載):同一服務有多個提供端時呼叫端取先到之回覆,上列兩個固定錯誤可能早於真正結果送達,故每個提供端皆須處理其 `funcs` 所列之全部函數,只調用而不提供者 `funcs` 給 `[]`;執行逾 5 分鐘之服務,提供端須自行加大 `opt.timeout` 或設 `0`;`procFun` 監聽器須於建構後同步掛上,不得隔著 `await`.
- 盤點:Grep `msgProcNone|msgProcTimeout` 於 `src/WPubsubClientComu.mjs`(各為定義 1、使用 1);Grep `sProcStop` 於該檔(定義、`add`、`delete`、`clear()` 內之了結).
- 站點:`src/WPubsubClientComu.mjs` 之 `waitProc`、`procInput` 內之 `core`、`wpc.clear` 之包裝.
- 測試:`test/api-comu-wait.test.mjs` T-PWAIT-01~07(無監聽器立即回錯、逾時回錯且其後不再回覆、等待上限之取值與計時器清除、`clear()`、固定訊息不遮罩、中止清單不累積、覆寫 `emit` 者不誤判);`test/api-clear-waiters.test.mjs` T-CW-14(子行程於 `clear()` 後自然結束);R-EVENT-05e.

### R-SESS-01 session 依 clientId 之有無而定;無 session 之重連使等待中之請求 reject(2026-12-11 新增,ps927b,主控裁示 R3a、R4b、R5a)

- 規則:
  - `WPubsubClient`(含 `WPubsubClientComu`)未給 `clientId`(未給／`undefined`／`null`)者以 `clean: true` 連線(自動產生 `cl-<id>`,短暫斷線期間之訊息不補收);給了有效 `clientId` 者 `clean: false`(持久 session,離線補收,R-PERSIST-01 不變).
  - `WPubsubClientComu` 於斷線(`close`,只在曾上線後記一次)時記下當時之等待者 id;其後重連之 connack `sessionPresent` 為 `false` 時,該等請求 reject 固定字串 `'connection lost'`(不待逾時,`timeout` 為 `0` 亦然);`sessionPresent` 為 `true` 者照常等待補收.斷線期間才發出之請求不在其內.判定依 `sessionPresent`,故**指定 clientId 而 broker 遺失 session**(如換 storage 重啟)者同樣 reject——為裁示 R4b 之一般化(以 broker 實際是否保留 session 為準,而非以有無 clientId 推論).
  - 內部掛鉤:`WPubsubClient` 於 `connect` 事件先呼叫 `inner.onConnect(sessionPresent)`(mqtt.js 之 connack)、於 `close` 呼叫 `inner.onClose()`,皆早於對外事件之派發;`inner` 經 `src/clientInner.mjs` 之 `WeakMap` 取得,不屬公開介面.
- why:修前一律 `clean: false`,未給 clientId 者每次產生新 id,結束後之 session 永不回來,broker 持續替其排隊他人之請求與回應(死 session 成長);改 clean session 後,自動 id 者斷線期間之回應不會再送達,等待者若不了結即懸至逾時(`timeout` 為 `0` 則永久).
- 風險(README 載明):`'connection lost'` 之請求可能已被服務端執行;重試非冪等之服務可能重複執行.
- 不做(主控裁示):不清理既有 storage 內之舊 session(R8a;README 建議升版時清空 storage);指定 clientId 而永不回來之死 session(R7a,state〈已知缺口〉).
- 盤點:Grep `clean: bAutoId` 於 `src/WPubsubClient.mjs`(須 1);Grep `inner\.onConnect\(|inner\.onClose\(`(各 1,分別在 `connect`、`close` 監聽內、對外 `emit` 之前);Grep `pm\.reject\('connection lost'\)` 於 `src/WPubsubClientComu.mjs`(須 1).
- 站點(行號 2026-12-12):`src/WPubsubClient.mjs:218-235`(讀取、`clean`)、`:289-290`(`onConnect`)、`:451-452`(`onClose`);`src/WPubsubClientComu.mjs:165-188`(`bOnline`、`idsLost`、兩掛鉤).
- 測試:`test/api-session.test.mjs`(埠 8777;以 `captureBroker` 讀 broker 之 client 與持久化之訂閱、`capturePersistence` 數排隊)T-SESS-01(未給者 `clean`、結束後不留訂閱;對照有給者保留)、02(未給之呼叫端結束後不被排入他人之請求與回應)、03(有給之呼叫端結束後只留收件 topic 之訂閱、不隨他人流量成長)、04(未給者短暫斷線期間之訊息不補收)、05(無 session 之重連使斷線前之等待者 reject `'connection lost'`,`timeout:0` 亦然;斷線期間發出者照常;對照有給者補收而不 reject)、07(有給 clientId 而 broker 已無其 session〔斷線期間移除其持久訂閱,重連之 connack `sessionPresent` 為 `false`〕:斷線前之等待者亦 reject `'connection lost'`,其後調用照常;殺「以有無給 clientId 推論」之變異)、08(未給 clientId 之提供者以 clean session 連線,結束後不留請求 topic 之持久訂閱、不被排入他人之請求;對照有給者保留).07、08 為 2026-12-11 外審補案;06 見 R-COMU-08.

### R-CLIENT-03 `publish` 之 topic 須為可發布之主題(2026-12-05 新增,排程第 901 項)

- 規則:`src/chkTopicPub.mjs` 為單一判定:原始非空字串、不含 `+`／`#`、UTF-8 位元組長度 ≤ 65535(以 `src/chkByteLen.mjs` 量,R-CLIENT-04).`WPubsubClient.publish` 於等待上線前先判定,無效即 reject 固定字串 `'invalid topic: must be a non-empty string without + or # of at most 65535 bytes'`;不得先等上線、不得送封包.U+0000 實測 broker 接受,本輪不收嚴.`reqServiceFunc` 之組出 topic 共用同一判定.
- why:mqtt.js 不檢查發布 topic;含萬用字元或非字串之 topic 被 broker 拒收後 QoS2 無限重送,`clear()` 亦永不返回(修前實測)。在自有套件內擋下,不向上游通報。
- 盤點:Grep `^import chkTopicPub ` 於 `src/`(須 2:client、comu);Grep `if \(!chkTopicPub\(topic\)\)`(須 2);Grep `Promise\.reject\('invalid topic: `(須 2:client、comu).
- 站點:`src/chkTopicPub.mjs`;`src/WPubsubClient.mjs:13,376-377`;`src/WPubsubClientComu.mjs:17,547-548`.
- 測試:`test/api-comu-rpc.test.mjs` R-CLIENT-03a(萬用字元、非字串、空字串、70000／65536 位元組、多位元組超長皆 reject 且無封包、clear 完成)、03b(`__proto__`、含 U+0000、剛好 65535 位元組含多位元組成功)、03c(`+`／`#` 在最前面、最後與單獨亦 reject、無封包);`test/unit-chk-topic-pub.test.mjs` R-CLIENT-03d(萬用字元在頭、尾、中間、單獨、重複與多位元組字元旁)、03e(非字串與空字串無效,一般字串含 `__proto__`、U+0000 有效)、03f(65535／65536 位元組邊界,單與多位元組及混合).

### R-CLIENT-04 收 topic 之公開入口於送出前拒絕超過 65535 位元組者(2026-12-12 新增,排程第 1082 項)

- 規則:
  - MQTT 以 2 位元組記字串欄位長度,topic 之 UTF-8 位元組數上限 65535.長度判定只有 `src/chkByteLen.mjs`(`TextEncoder`;`chkTopicPub`、`chkClientId`、`errTopicLong` 共用).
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
- 盤點:Grep `chkByteLen\(` 於 `src/`(須 6:定義 1、`chkTopicPub` 1、`chkClientId` 1、`errTopicLong` 1、`procSubscribe` 之記錄 1、`opt.token` 之讀取 1〔R-CLIENT-05〕);Grep `errTopicLong\(tp\)`(須 2:`subscribe`、`unsubscribe`);Grep `client\.(subscribe|unsubscribe)\(tp` (須 2,送出者為副本);Grep `client\.(subscribe|unsubscribe|publish)\(` 於 `src/WPubsubClient.mjs`(須 3,新增送出站點時對照本表).
- 站點(2026-12-12):`src/chkByteLen.mjs`;`src/WPubsubClient.mjs:51-59`(`snapTopic`)、`:64-73`(`errTopicLong`)、`:392-426`(`subscribe`)、`:429-455`(`unsubscribe`)、`:458`(`publish` 起;2026-12-12 ps1091、ps1091b 加入 `errTopicUnsub`、`errTopicSub`、`errSubQos`、`isQos` 與 `token` 之讀取後,行號為 ps1091b 當時).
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
| 空陣列 `[]`、無主題之物件(`{}`、僅有 `resubscribe`) | 不屬本檢查:維持 mqtt.js 以 `Error('Invalid topic empty_topic_list')` reject(不送出、連線不中斷) |
| 讀取即拋錯之引數(已撤銷之 Proxy、取值拋錯之 Proxy 陣列或物件、取值拋錯之存取器) | 維持:`subscribe` 為 async,同步拋錯成 rejection(原生訊息),不中斷連線 |

  - 物件形式之鍵 `resubscribe` 為 mqtt.js 之旗標(`ISubscriptionMap.resubscribe`,取後自物件刪除),不是主題,不檢查其值;各主題選項之其餘鍵(`nl`、`rap`、`rh` 等,協定版本 4 不使用)不檢查,只檢查 `qos`.
  - 第 2 引數於物件形式不檢查:mqtt.js 取各主題之選項為準(`subOptions = subOptions || opts`,值皆為非空物件時第 2 引數不被讀取),修前 `subscribe({ t: { qos: 1 } }, 3)` 即照常以 qos 1 訂閱,屬行為保持(T-SUB-04 之物件形式案).
  - **修前可用而改拒絕者**(嚴格化,列需裁示並載於 README):`qos` 為 `3`、`-1`、`1.5`、`NaN`(第 2 引數之字串與陣列形式,或某項之 `qos`;原靜默以 QoS 0 訂閱,broker 授予 0)、某項之值為 falsy(`null`、`undefined`、`0`、`false`、`''`、`NaN`、`0n`;原因 mqtt.js 之 `subOptions || opts` 改用第 2 引數為 `qos`)、類別實例或原型非 `Object.prototype`／`null` 之主題物件或某項之值(原如一般物件讀取)、某項之 `qos` 非自有可列舉屬性(原型提供或 `enumerable: false`;原可讀到,副本只取自有可列舉屬性).以上已逐一對修前版實測確認(皆 resolve),列需裁示①.
  - 與 `unsubscribe` 之差異(R-CLIENT-06):`unsubscribe` 不收物件形式,`subscribe` 收一般物件;兩者皆不收包裝字串、類陣列物件、`Date`、`Map`、`Set`、類別實例。
- why(實測,mqtt 5.17.0、mqtt-packet 9.0.2,修前;探測腳本與逐項結果見該輪證據):`''`、包裝字串、陣列之 `''` 或包裝字串項、物件之空鍵、值為 `{}`／數字／字串／布林／陣列／函數或其 `qos` 為字串／`null`／`undefined`／布林／包裝數字、類陣列物件、第 2 引數為 `null`／字串／布林／物件／包裝數字,皆使 mqtt.js 產生無效之訂閱清單,mqtt-packet 對其 `stream.destroy`:該呼叫 reject `Connection closed`,client 觸發 `offline`、`close` 後重連;**mqtt.js 於送出前已把該清單記入其重訂清單(`_resubscribeTopics`),每次重連都再送出而再被銷毀,反覆重連**(實測 1.2 秒內 `close` 6 次,其後之訂閱亦 reject 或懸置).`null` 之 topic 與陣列之非字串項(數字、`null`、`undefined`、空洞、物件、巢狀陣列、symbol、bigint)以原生 `TypeError` reject;數字、布林、bigint、symbol、函數、`undefined`、`Date`、`Map`、`Set`、`[]`、`{}` 以 `Error('Invalid topic empty_topic_list')` reject(後兩類連線不中斷);`qos` 為 `3`、`-1`、`1.5`、`NaN` 者 mqtt.js 照常送出,broker 授予 qos 0(靜默降級).屬第三方套件內部行為,於本套件擋下,不向上游通報.
- 盤點:Grep `errTopicSub\(` 於 `src/`(須 2:定義、`subscribe` 之呼叫);Grep `errSubQos\(` 於 `src/`(須 2);Grep `isQos\(` 於 `src/`(須 3:定義、`errTopicSub` 內 1、`errSubQos` 內 1);Grep `client\.subscribe\(` 於 `src/`(須 1,引數為 `tp`);Grep `\.subscribe\(` 於 `src/WPubsubClientComu.mjs`(須 2:`ensureInbox` 之 `wpc.subscribe(inboxTopic, 2)`、`procSubscribe` 之 `wpc.subscribe(topic, 2)`;前者為 `wpubsub/res/<clientId>` 之字串、後者為 `${serviceName}:${func}` 之組出字串〔R-COMU-07 已驗 `serviceName`、`func` 為非空字串〕,`qos` 皆字面量 2,故無須改動);`subscribe` 之呼叫處以 `snapTopic` 副本檢查與送出.
- 站點(2026-12-12):`src/WPubsubClient.mjs:51-59`(`snapTopic`)、`:97-99`(`isQos`)、`:107-134`(`errTopicSub`)、`:139-144`(`errSubQos`)、`:394-428`(`subscribe`,檢查在 `:401-405`,送出在 `:414`;ps1091c 於類別 JSDoc 加 2 行,原 `:392-426`、`:399-403`、`:412` 後移 2).
- 測試:`test/api-sub-arg.test.mjs`(埠 8781)T-SUB-01(非字串、非陣列、非一般物件之 15 種引數各 reject 固定訊息,其後 `connect`／`close`／`offline` 計數為 1／0／0、server 無 `client-out`、無新增之 SUBSCRIBE、既有訂閱照常)、02(空字串、陣列之 11 種無效項帶索引、整批不送出;型別檢查先於長度)、03(物件之空鍵與各種無效之值或 `qos`,含其前有有效主題者整批不送出、類陣列物件)、04(第 2 引數之 16 種無效值於字串與陣列形式 reject、物件形式不檢查而照常訂閱、主題無效者先報主題、未給為 2)、05(有效之字串、字串陣列、物件〔各主題 `qos`、其他選項、無原型、`resubscribe` 旗標〕照常訂閱且發布往返確已生效;`[]`、`{}`、僅有 `resubscribe` 維持 mqtt.js 之 Error 且連線不中斷)、06(尚未上線即 reject 不等待;其後於同一埠起 broker 使之上線,上線後無 `close`、server 無 `client-out`、server 只收到上線後之有效訂閱)、07(尚未上線時改寫物件之鍵與某項之 `qos`,送出者仍為呼叫當下之內容)、08(已撤銷之 Proxy、取值拋錯之 Proxy 陣列與物件、取值拋錯之存取器:以原生拋出之錯誤 rejection、不同步拋出、連線不中斷);`test/api-topic-limit.test.mjs` T-TOPIC-01、04、05、08(超長之訂閱維持原訊息,T-TOPIC-05 之物件形式副本語意).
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
- 殘餘(未修):`msg` 之處理不檢查——循環參考、`BigInt` 等 `JSON.stringify` 拋錯者於 `qos` 有效時仍以原生 `TypeError` reject(尚未上線時先等待上線),連線不中斷,不送出;`msg` 為 `undefined` 時 payload 為 `{}`(`msg` 欄位被 JSON 略去,接收端得 `''`).

### R-CLIENT-09 `clear()` 之完成不依賴連線存活,且其後不再重連(2026-12-17 新增,ps1280;承接 ps1282a 外審所指之兩個既有缺陷)

- 規則:
  1. 已連線者先送完在途之 QoS 1/2 發布才結束(`end(false)`);未連線(斷線中、連線建立中)或等候期間斷線者直接結束,不得永不返回.
  2. 尚未了結之本端 `publish` 由 `clear()` 以 `Error('Connection closed')` reject(mqtt.js 強制結束後不再回呼其 callback).
  3. 於 `offline`、`reconnect` 監聽器內呼叫 `clear()` 亦不得再重連:mqtt.js 於該兩事件派發**之後**才建重連計時器／呼叫 `connect()`,監聽器內同步 `end()` 清不到,故延後至派發結束(microtask)才結束.
  4. 重複呼叫:`client.disconnecting` 為真者直接 `end()` 回呼,在途發布由先前者了結.
  5. 與 `opt.handleMessage` 之併用見 R-HANDLE-01 第 8 點.
  6. 供第 2 點用之中止清單:`publish` 了結時移出、`clear()` 放棄後清空,長時間執行不累積.
- why(依賴 mqtt `end(force, opts, cb)`,5.17.0、5.18.0 之該段原始碼相同):`force` 為否而 `outgoing` 非空時只等 `outgoingEmpty`,該事件僅於收到確認時派發(`handlers/ack.js`),斷線即永不派發;斷線中呼叫 `end(false)` 即懸置;`offline` 之後才建重連計時器,監聽器內 `end()` 清不到.升級 mqtt 時須跑本規則之測試.
- 盤點:Grep `client\.end\(` 於 `src/WPubsubClient.mjs`(僅 `endClient` 內);Grep `emitBeforeReconnect\(` 於該檔(須 2:`reconnect`、`offline`);Grep `sInflight\.add\(` 與 `sInflight\.delete\(` 各須 1(`publish`).
- 站點:`src/WPubsubClient.mjs`(`bBeforeReconnect`、`emitBeforeReconnect`、`sInflight`、`publish`、`endClient`、`clear`).
- 測試:`test/api-clear.test.mjs`(埠 8784)T-CL-01~10;T-CL-01~09(10 個 `it`,T-CL-01 分 qos 1、2)之修前紅為 9 failing、1 passing(T-CL-03 為既有之正常行為);T-CL-10(中止清單不累積,修前無此清單)以白箱取得清單(建構期間替換全域 `Set`).
- 原「刻意未改」(`clear()` 時仍在等待上線之 `subscribe`／`unsubscribe`／`publish` 等到逾時 201 s 才 reject)已於 2026-12-17(ps1300)改為立即 reject,見 R-CLIENT-10.

### R-CLIENT-10 `clear()` 須了結等待上線者並清除其計時器與監聽,其後之呼叫立即 reject;`clear()` 後行程自然結束(2026-12-17 新增,ps1300)

- 規則:
  1. `waitOnline` 為未上線者建立之等待(內部事件監聽 `__online__`＋約 201 秒逾時計時器)登記於 `sWaiter`(存其 `abort`);了結(喚醒、逾時、`clear()` 中止)一律經同一個 `release`:`clearTimeout`、`ev.off`、自 `sWaiter` 移除.
  2. `clear()`(含於 `offline`／`reconnect` 監聽器內呼叫而延後結束者,中止在 `clear()` 當下同步執行,不待延後之 `run`)逐一 `abort()` 全部等待者:`reject` 固定字串 `'exceeded attemptNum'`(`errWaitOnline`,與逾時同一值、非 Error)——不以 `unref` 代替清除,亦不使其永不了結.
  3. `clear()` 之後才呼叫(`bCleared` 為真)者,`waitOnline` 立即 `Promise.reject(errWaitOnline)`,不掛監聽、不建計時器(用戶端不再上線;否則再次拖住行程至多 201 秒).`bCleared` 宣告於 `online` 旁(原在處理函數區段)供兩處共用.
  4. `WPubsubClientComu` 之 `procSubscribe` 於 `bCleared` 為真時不記錄訂閱失敗(`clear()` 使尚未訂閱完之 func 之等待者 reject,其後各 func 亦立即 reject;非訂閱失敗,不得印 `subscribe topic[...] catch`).
  5. 已上線喚醒之等待者不受 `clear()` 影響(已自 `sWaiter` 移除).
  6. `clear()` 之後才呼叫而連線尚未關閉(`online` 仍為真,至 `close` 為止)者不屬「等待上線」:`waitOnline` 先判 `online` 而立即續行,由 mqtt.js 以 `Error('client disconnecting')` 立即 reject(不懸置、不掛計時器;修改前後相同,外審 A-1 指出文件曾寫成一律 reject 同一字串,已改為依上線狀態分述);於 `connect` 監聽器內同步 `clear()` 時,已被上線喚醒之等待者同理.
- why:ps1300 實測(修前 HEAD):離線用戶端 `subscribe` 後 `clear()` 於 394 ms 返回,該 `subscribe` 於 201087 ms 才 reject `'exceeded attemptNum'`,行程於 201088 ms 結束;`WPubsubClientComu` 離線者 2 個計時器(收件 topic 之訂閱與第一個 func 之訂閱),曾上線後離線之 `publish` 1 個;序列執行之整套測試(使用端之 mocha)於最後一案後多活約 200 秒.其餘關閉流程之計時器(`drop` 之 `tQuiet`／`tMax`、`pmTimeout`、`client.once('close')`)與伺服端 `clear()` 實測皆於 `clear()` 後清乾淨(`process.getActiveResourcesInfo()` 無殘留 `Timeout`).
- 行為變更(列需裁示,主控派工書明示「`clear()` 中止等待者」):修前 `clear()` 後仍在等待者等到逾時才 reject(R-CLIENT-02、R-CLIENT-09 原「刻意未改」);現改為 `clear()` 即 reject 同字串,reject 值不變、時點提前.無 `catch` 之呼叫端於 `clear()` 時得未處理之拒絕(與 R-CLIENT-09 第 2 點之 `'Connection closed'` 同).
- 盤點(2026-12-17 實跑):Grep `sWaiter` 於 `src/WPubsubClient.mjs` 須 5 命中(註解 1、宣告 1、`release` 內 `delete` 1、`add` 1、`clear()` 內迭代 1);Grep `setTimeout\(` 於 `src/` 須 7 命中,其中程式 5 處(`waitOnline` 之逾時、`endDrop` 與 `finish` 之 `tQuiet`、`planDrop` 之 `tMax`,與 `WPubsubClientComu` 之 1 ms 脫勾)、JSDoc 範例 2 處(`WPubsubClient.mjs:277`、`WPubsubServer.mjs:96`);`WPubsubClient.mjs` 之 4 處計時器各有對應之 `clearTimeout`(`release`、`cancelDrop`、`endDrop`、`handleMessage` 內之重設),新增計時器須同時有清除之路徑;**例外**:`WPubsubClientComu` 之 1 ms 脫勾計時器(`wpc.on('message')` 內,不保存 handle、無清除路徑)——只 1 ms、不拖住行程,非本規則所指之成因;`clear()` 前 1 ms 內到達之訊息,仍會於 `clear()` 後執行其 `procFun` 與回覆(回覆之 `publish` reject,於 console 記一行),為既有行為、本輪不改(列〈已知缺口〉);Grep `errWaitOnline` 須 5 命中(宣告 1、註解 2、`waitOnline` 內 `Promise.reject` 1、`abort` 內 `reject` 1).
- 站點:`src/WPubsubClient.mjs`(`bCleared`、`errWaitOnline`、`sWaiter`、`waitOnline`、`clear`)、`src/WPubsubClientComu.mjs`(`procSubscribe` 之 `catch`).
- 測試:`test/api-clear-waiters.test.mjs`(埠 8786)T-CW-01~13(14 個 `it`,T-CW-10 分 qos 1、2)與 `test/tools/childClearExit.mjs`:T-CW-01(`clear()` 當下三種等待者立即 reject、監聽歸零、長計時器皆被清)、02(`clear()` 後之呼叫立即 reject、無新計時器)、03(曾上線後離線之等待者)、04(已喚醒者不受影響;其計時器被 `clearTimeout` 之次數於喚醒時為 1、其後 `clear()` 仍為 1,證已了結者自 `sWaiter` 移除,殺 mutcheck 之 `sWaiter.delete(abort)` 兩項存活)、05~08(子行程不呼叫 `process.exit`,自 RESULT 行起 5000 ms 內自然結束;離線用戶端、broker 關閉後、離線之服務調用、已連線之服務調用)、09(埠被占用之伺服端 `clear()` 即返回、自然結束)、10(首次訂閱前發布之訊息不送達之設計事實,qos 1、2)、11(已連線時 `clear()` 之後、`close` 之前才呼叫者:不懸置,mqtt.js 以 `Error('client disconnecting')` 立即 reject,不掛計時器;行為保持)、12(離線之等待者存在時於 `offline` 監聽器內呼叫 `clear()`:等待者皆立即 reject、計時器與監聽皆清、不再重連;釘住第 2 點)、13(離線之等待者於 `connect` 監聽器內同步 `clear()`:已被喚醒者由 mqtt.js reject `Error('client disconnecting')`、不懸置;行為保持).修前(HEAD 鏡像根)7 failing(T-CW-01、02、03、05、06、07、12)、7 passing(T-CW-04、08、09、10×2、11、13 為行為保持);修後 14 passing(新檔單獨於全機 CPU 滿載〔低於標準優先權之燃燒行程 8 個〕下連跑 6 次亦皆 14 passing,期間 `msExit` 之 5000 ms 與 `clearMs` 之 3000 ms 門檻未觸發).

### R-HANDLE-01 `opt.handleMessage`:處理函數了結且成功後才向 broker 確認(2026-12-16 新增,排程第 1282 項)

- 規則(需求:使用端把訊息處理完〔如寫入收件匣〕才確認,處理中當掉、斷線或處理失敗者由 broker 重送):
  1. 讀取見 R-OPT-02.未給、`undefined`、`null` 時不掛任何覆寫,收訊與確認時點(收到即確認)與前版相同.
  2. 給了才覆寫 mqtt.js 兩處掛點:`client.handleMessage`(呼叫處理函數,回呼後才確認)與 `client.options.customHandleAcks`(該封包須跳過者,於送 PUBREC、派發 `message` 前以錯誤回呼).依賴 mqtt 5.17.0 起之結構(5.18.0 核對仍成立;5.18.0 只改 QoS 1 給非 0 原因碼時直接回 PUBACK 而不派發,本套件以錯誤回呼跳過、不給原因碼,不受影響):`handlers/publish.js`(QoS 1:`customHandleAcks` → `message` → `handleMessage` → PUBACK;QoS 2:`customHandleAcks` → 記入 `incomingStore` → PUBREC;QoS 0:`message` → `handleMessage`)、`handlers/pubrel.js`(`message` → `handleMessage` → 刪記錄、PUBCOMP)、`client.js` 之封包佇列(前一封包回呼後才取下一個).升級 mqtt 時須跑本規則之測試.
  3. 引數與同一則 `message` 事件之值相同:`message` 監聽器以 `WeakMap`(封包 → `{ topic, message }`)記下,`handleMessage` 取用;取不到(該則被跳過)即回呼跳過標記.
  4. 回呼 mqtt.js 至多一次:成功且未 `clear()` 送確認;失敗或 `clear()` 後不確認、續處理下一封包(跳過標記 `errSkip` 以同一參照辨識,不對外派 `error`).失敗值經 `genReportListenerError`(R-EVENT-03)交出.
  5. 「呼叫開始時之連線仍是目前之連線」以呼叫開始時取得之 `client.stream` 比對(重連即換新物件).只有同一 stream、未 `clear()`、未銷毀之 QoS 1/2 失敗才排定斷線;QoS 0 只通報.
  6. 斷線時機(`planDrop`):**不立即**斷開.立即斷開時 broker 依原順序重送,恆失敗之則排在前面者,其後各則每次都隨連線被捨棄而永不處理(實測,T-HM-10 之 m1／m2 恆失敗案於立即斷線版紅).作法:該連線之處理函數了結後 200 ms 內沒有下一次呼叫即斷(`done()` 可能於 `callback` 內同步交付下一封包,已有呼叫進行中者不排定);持續收訊時自失敗起 `max(1000, 5×timeReconnect)` ms(上限 2147483647)後,於目前呼叫了結時(當下無呼叫者立即)**停止交付本連線其後之 QoS 1/2**(`endDrop`),200 ms 後才斷開——PUBACK 由 mqtt-packet 以 `cork`、次一輪 `uncork` 寫出,於 `callback` 之後同步 `destroy()` 會丟掉已成功者之確認(T-HM-17 於修前版紅);`close`、`clear()` 撤銷.
  10. 確認只送給「**目前連線已交付而尚未確認**」之同一則(`wmIds`:stream → messageId → 封包;同一則＝qos、topic、payload 皆同),且每一則至多一次;其他情形(連線已斷含尚未重連、目前連線尚未交付該則、已確認)一律不送,由 broker 重送後之呼叫確認.理由:前次(舊連線)呼叫其後成功時,mqtt.js 把確認送到目前連線而 broker 只認 messageId——(a) 同一 id 可能已用於另一則(aedes 1.2.0 每連線由隨機起點編號),確認即把未處理成功之訊息刪掉(T-HM-14 實測遺失);(b) 同一則送兩次確認,第二次同樣可能刪掉沿用該 id 之另一則;(c) 重連瞬間送出之確認可能正值 aedes 改寫重送紀錄(`aedes-persistence-level` 之 `#updateWithBrokerData` 先刪 by-id 鍵再寫)而被忽略.重送之呼叫正在處理中者,前次之成功仍確認之(處理時間逾連線存續者不致一再重送).
  7. 跳過(`isSkip`):`clear()` 後收到者,以及 stream 已銷毀或待斷(已達上限)而仍在佇列之 QoS 1/2(確認送不出或不再交付,重連後重送).QoS 0 佇列者仍處理(無重送,跳過即遺失).
  8. `clear()`:設旗標、撤銷待斷後結束用戶端(R-CLIENT-09:已連線 `end(false)`,未連線 `end(true)`);處理中者以 microtask 放行(不確認),因 mqtt.js 之 `end()` 須等在途之本端發布完成,且佇列有積壓時 stream 暫停而 `close` 不發(不放行時 `clear()` 須待處理函數了結或永不返回,實測).
  9. `WPubsubClientComu` 不收(理由:服務調用之請求與回應亦經同一用戶端).
- 限制(README 已載):處理函數未了結前同一連線之任何封包(含本端 `publish`／`subscribe`／`unsubscribe` 之確認)皆不處理,於其中等待 QoS 1/2 發布或訂閱者要待 keepalive 逾時斷線後才解開,且本則會再處理一次;keepalive 之 PINGRESP 亦排在佇列中(mqtt 5.17.0 只於處理 PUBACK／PUBREC／PUBCOMP／SUBACK／UNSUBACK／PUBREL／AUTH／PINGRESP 時重排 keepalive,送出與收到 PUBLISH 皆不重排),預設 60 秒下單次呼叫逾約 30 秒即可能逾時(至遲約 90 秒),佇列中排在前面之訊息累計處理逾約 30 秒者亦同;重連後重送,不遺失、部分呼叫重複(2026-12-17 注入 keepalive 4 秒實測:單次呼叫於開始後 2.5 秒〔收訊時距上一個 broker 封包 3.5 秒〕與 5.9 秒〔距 0.1 秒〕逾時;40 則各 300 ms 之積壓逾時 2 次、呼叫 42 次、無遺失);QoS 2 於 PUBREC 後訊息只在本行程記憶體,行程結束即遺失,需跨行程者訂閱 `qos` 1;不設處理逾時與 keepalive 之 opt.
- 盤點:Grep `client\.handleMessage =` 於 `src/`(須 1);Grep `client\.options\.customHandleAcks` 於 `src/`(須 2:取原值、覆寫);Grep `stream\.destroy\(` 於 `src/`(須 1:`runDrop`);Grep `planDrop\(` 於 `src/`(須 1,呼叫點於失敗分支);Grep `rd\.status\('handleMessage'\)` 於 `src/WPubsubClientComu.mjs`(須 1);Grep `callback\(bSend` 於 `src/`(須 1:唯一送確認之處).
- 站點:`src/WPubsubClient.mjs`(讀取段;收訊段 `isSkip`、`wmMsg`、`wmIds`、`drop`、`client.handleMessage`;`message`、`close`、`clear`)、`src/WPubsubClientComu.mjs`(建構段).
- 測試:`test/api-handle-msg.test.mjs`(真 broker;判定法:「已確認」以 broker 之 `ack` 事件,「未確認」以同 `clientId` 再連之重送或持久化之排隊數;以事件與閘門同步):

| 案 | 規格條號 | 內容 |
|---|---|---|
| T-HM-01、02 | H-01、H-02 | 型別與存取器拋錯即拒絕且不連線;未給／`null` 通過;檢查順序 |
| T-HM-03 | H-03 | 未給者收到即確認(async `message` 監聽器未完成亦然) |
| T-HM-04 | H-04 | 各型訊息與非 JSON 之值與 `message` 事件相同,事件在前(各則待處理函數收到後才發下一則:QoS 1／2 送達順序不保證,R-BROKER-05) |
| T-HM-05 | H-05 | QoS 1、2 各一:處理中其後封包(含 SUBACK)不處理 |
| T-HM-06 | H-06 | 處理中 `clear()` 後再連重送(Promise 與 thenable);各種成功回傳皆確認不重送 |
| T-HM-07 | H-07 | 同步拋錯、拒絕、async、thenable:原值交 `error`、`offline`／`close`／`reconnect`／`connect`、重送;無監聽者之診斷輸出不含訊息;非 Error 值 |
| T-HM-08 | H-06、H-07 | QoS 2:同行程重試;處理中／失敗後 `clear()` 者新用戶端不重送(限制) |
| T-HM-09 | H-07 | QoS 0 只通報、不重連 |
| T-HM-10 | H-07 | 首次失敗與恆失敗(第 1、2 則)時其餘仍處理且確認;持續收訊時仍重送失敗之則 |
| T-HM-11 | H-08 | broker 同 storage 重啟:再呼叫;前次成功或失敗皆不使新連線斷開 |
| T-HM-12 | H-09 | 處理中 `clear()`:不等處理函數、含在途發布與大量積壓;其後不派發、不呼叫;積壓者不遺失;`message` 監聽器內 `clear()`(含同時有在途之本端發布);佇列中之 QoS 0 於 `clear()` 後亦不呼叫 |
| T-HM-13 | H-10 | `WPubsubClientComu` 拒收 |
| T-HM-14 | H-07、H-08 | 前次(舊連線)呼叫之其後成功:不確認沿用同一 messageId 之另一則;重送之同一則處理中者仍確認且只一次;重送尚未交付、連線剛斷、尚未重連時不送 |
| T-HM-15 | H-07、H-08 | 處理中連線中斷而重連前:佇列中 QoS 1/2 不交處理函數(重送後才交),QoS 0 仍交 |
| T-HM-16 | H-07 | 失敗後之斷線計時值(以攔截本檔所建之計時器驗):200 ms;`max(1000, 5×timeReconnect)` 且不逾 2147483647 |
| T-HM-17 | H-07 | 持續收訊:下一次呼叫處理中不因 200 ms 到期而斷;上限到達後於目前呼叫了結時停止交付其後 QoS 1,稍後斷開,已成功者之確認送達 |
| T-HM-18 | H-07 | 失敗後佇列已空、其後才到之訊息處理中:200 ms 與上限到期皆不斷開,了結且確認送達後才斷開 |
| T-HM-19 | H-07 | 上限到達時無呼叫進行:即停止交付其後之 QoS 1,稍後斷開 |
| T-HM-20 | H-08、H-09 | 連線結束或 `clear()` 即撤銷待斷之計時 |
| T-HM-21 | H-07、H-08 | 連線中斷時仍在佇列之 PUBREL(QoS 2)不回 PUBCOMP,重連後重送才交處理函數 |
| T-HM-22 | H-07、H-08 | 曾失敗之 QoS 2 訊息,其 PUBREL 排在已銷毀之連線上者不再交處理函數 |
| T-HM-23 | H-07、H-08 | 重送之呼叫失敗而同一連線其後又交付他則,前次(舊連線)呼叫之成功仍確認原則 |

- 刻意不測:keepalive 逾時(H-08 之一支):本套件未開放 keepalive,預設 60 秒,實測須逾 30～90 秒;以前置實測(keepalive 2 秒,逾時斷線、重連後本則再呼叫)與上列注入 keepalive 4 秒之實測為證,重送與確認之機制同 T-HM-11.worker 版(H-11)不入測試,以試建實測(函數無法結構化複製).

### R-LOG-01 console 之輸出不含連線憑證

- 規則:`src/` 之 `console.log` 不得輸出 `opt.token`、含帳密之 `opt.url` 或連線 options.現有站點(判定:皆不輸出,故未套遮罩):`WPubsubClientComu.mjs:293`(輸出不可序列化之固定詞彙與本地 func 名,非線上傳入之 func)、`:325`(subscribe 錯誤:本端 func 組出之 topic 與錯誤,超長之 topic 不帶入;mqtt 之 Error 不帶連線 options)、`:335`、`:511`、`:520`(內部處理之錯誤;`invalid mode` 已不帶值)、`:438`(回應發布失敗);`WPubsubClient.mjs:417`、`WPubsubServer.mjs:323`(訊息解析錯誤).監聽器出錯之診斷輸出(R-EVENT-03、04)不經此類 `console.log`:由 wsemi `getDiag` 只輸出固定 label 與 `{ errType, errCode }`.範圍外:以環境變數 `DEBUG` 開啟第三方 `mqtt`/`mqtt-packet` 之除錯輸出時會含 token(其函式庫行為).`url` 帶帳密者已於建構時拒絕(R-OPT-04).
- 盤點:Grep `^\s*console\.log\(` 於 `src/`(不含 JSDoc 範例與註解),站點須恰為上列 8 處(2026-12-12 重核).
- 測試:`test/api-opt.test.mjs` R-LOG-01(訂閱失敗、無效訊息、連線被拒,輸出皆不含 token;無效 mode 不得回顯值).

### R-EVENT-01 伺服端事件之監聽器彼此隔離(2026-12-09 新增,排程第 1024 項第 1 批)

- 規則:`WPubsubServer` 之對外事件(`server-listen`、`server-error`、`broker-error`、`client-in`、`client-out`、`client-error`、`subscribe`、`publish`)一律經本地 `emit`(wsemi `evEmit`,通知型)派發:一監聽器同步拋錯或回傳之原生 Promise 被 reject,其餘照呼叫,broker、server 與其後之收發照常;全部正常時順序、引數、`this`、`once` 與原 `ev.emit` 相同.隔離以回傳物件之 `emit` 未被覆寫為前提(`evEmit` 之契約,用戶端亦同):使用端覆寫 `emit`(如記錄用之轉呼叫)者,每事件整次呼叫該 `emit`——同步拋錯仍攔下並通報,但中止其後之監聽器,async 拒絕不被觀察;本套件不改用 `evEmit` 之內部匯出繞過.broker 啟動流程(`pmStart`)之 `.then` 另有拒絕分支銷毀 socket(防線:`evEmit` 不外拋,現行不可達),使啟動失敗時連線不停在暫停狀態、`clear()` 可結束.
- why:派發位置在 aedes、net 之回呼內,監聽器拋錯原成 uncaughtException 而結束行程,其後之監聽器亦不呼叫;啟動失敗路徑(`.catch` 內派發)另使 `pmStart` reject:使用端有全域攔截者 socket 停在 open、`clear()` 以拋出值 reject(修前實測).
- 盤點:Grep `ev\.emit\(` 於 `src/WPubsubServer.mjs`(須 0);Grep `^\s+emit\('` 於該檔(須 9:`client-in`、`client-error`、`subscribe`、`publish`、`client-out`、`broker-error`×2、`server-error`、`server-listen`).
- 站點:`src/WPubsubServer.mjs:150-154`(`emit`)、`:287,292,301,320,327,333,341,361,367`、`:345-355`(`pmStart.then` 兩分支).
- 測試:`test/api-listener-isolation.test.mjs` R-EVENT-01a~h(各事件;子行程以 Node 預設行為驗:第一監聽器拋錯、第二照收、行程不結束、其後收發照常)、01b-trap(`client-in`,使用端有全域攔截時該連線仍完成)、01i／01i-trap(啟動失敗:連上之 socket 被關閉、`clear()` 完成且之後該埠不再監聽;後者含使用端之全域攔截).連續發布之事件(01e)比對內容與次數,不比先後(R-BROKER-05 不保證順序).子行程情境在 `test/tools/childListenerThrow.mjs`.

### R-EVENT-02 用戶端事件之監聽器彼此隔離(2026-12-09 新增)

- 規則:`WPubsubClient` 之對外事件(`connect`、`reconnect`、`message`、`error`、`offline`、`close`、`end`;`WPubsubClientComu` 回傳同一物件)一律經本地 `emit`(`evEmit`,通知型)派發.套件內部之 `ev.emit(keyOnline)`(喚醒等待上線者,R-CLIENT-02)為內部通道、監聽者只有本套件 `waitOnline` 所掛者(喚醒或逾時即自行移除),維持原生 `emit` 且排在 `connect` 之前.
- why:mqtt.js 之回呼內派發,監聽器拋錯原成 uncaughtException;`message` 之 QoS 0/1/2 皆然.
- 盤點:Grep `ev\.emit\(` 於 `src/`(須 1:`WPubsubClient.mjs` 之 `keyOnline`);Grep `^\s+emit\('` 於 `src/WPubsubClient.mjs`(須 7);Grep `wpc\.emit\(` 於 `src/`(須 0).
- 站點:`src/WPubsubClient.mjs:207-209`(`emit`)、`:247,253,359,376,384,391,398`.
- 測試:R-EVENT-02a~f(各事件)、02g-q0／q1／q2 及其 `-trap`(`message` 每次拋錯,3 則皆送達其後之監聽器;另以 server 端所見之訂閱與發布 QoS 證明各 QoS 確實走到).

### R-EVENT-03 用戶端與 `procFun` 之監聽器出錯通報

- 規則:通報函數只有一份 `src/genReportListenerError.mjs`:有 `error` 監聽者時以 `error` 事件交出**原拋出值**(沿用本套件 `error` 事件傳原始 Error 之契約,不用 `evEmit` 預設之 `{ fun, name, msg, args }`);否則經 wsemi `getDiag` 只輸出固定 label 與 `{ errType, errCode }`.`error` 事件自身之派發不帶 `funError`(`error` 監聽器拋錯只走診斷出口,不遞迴).
- 盤點:Grep `genReportListenerError\(` 於 `src/`(定義 1、呼叫 2:`WPubsubClient`、`WPubsubClientComu`);Grep `funError: name === 'error' \? null : reportError` 於 `src/WPubsubClient.mjs`(須 1).
- 測試:R-EVENT-03a(原值給 `error` 監聽者)、03b(無 `error` 監聽者:診斷出口不含訊息)、03c(`error` 監聽器自身拋錯)、03d(async 監聽器之拒絕)、03e(全部正常時行為不變)、03f(非 `message` 事件之 async 拒絕且無 `error` 監聽者)、03g(`error` 監聽器為 async 且拒絕).

### R-EVENT-04 伺服端之通報用 `evEmit` 預設

- 規則:伺服端無 `error` 事件之契約,不另定通報形狀:使用端自掛 `error` 者收 `{ fun: 'listener', name, msg, args }`,否則診斷出口(label `[wsemi w-pubsub WPubsubServer] listener threw`);該 `error` 監聽器自身出錯(同步或 async)者走診斷出口,label 為 `…listener threw, and reporting it also threw`(用戶端與 `procFun` 之同形為一般之 `listener threw`,因其 `error` 事件由本套件之 `genReportListenerError` 另行派發).
- 測試:R-EVENT-04a(兩種去向)、04b(async 監聽器之拒絕)、04c(`error` 監聽器自身出錯).

### R-EVENT-05 `procFun` 為回覆型事件

- 規則:`evEmit` 給 `funSettle`(以拋出值 `pm.reject`)與 `funError`(R-EVENT-03,label `WPubsubClientComu`):同步拋錯即中止其後之 `procFun` 監聽器(避免對同一 `pm` 再回覆),遠端收到以拋出值為拒絕值之回覆;async 監聽器之拒絕亦回覆錯誤(其後之監聽器照呼叫,其回覆先到者勝出;要讓拒絕必然生效須逐一 await 派發,與「全部正常時行為不變」衝突,不做);`pm` 已回覆者以先前之回覆為準;拋出值另於本端通報.沒有 `procFun` 監聽器時立即回覆固定訊息(R-COMU-09;2026-12-24 前不回覆).監聽器勿回傳 `pm` 本身.
- why:修前同步拋錯由 `procInput` 之外層 `.catch` 回覆(本端無任何通知;已回覆者被拋出值覆蓋);async 監聽器之拒絕不被觀察(呼叫端逾時、服務端 unhandledRejection).
- 盤點:Grep `funSettle:` 於 `src/WPubsubClientComu.mjs`(須 1,其內須 `pm.reject(err)`).
- 站點:`src/WPubsubClientComu.mjs` 之 `reportProc`、`procInput` 內之 `core`.
- 測試:R-EVENT-05a(同步拋錯)、05b(無 `error` 監聽者)、05c(async)、05d(先回覆再拋)、05e(無監聽者立即收到固定訊息)、05f(通報端自身故障:遠端仍收到錯誤回覆,診斷出口帶本套件之 label)、05g(子行程以 Node 預設行為驗 async 拒絕且無 `error` 監聽者)、05h(async 拒絕前其後者已回覆時以先到者為準);`api-comu-rpc.test.mjs` R-COMU-04f.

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
| T-HM-01~23 | 見 R-HANDLE-01(`opt.handleMessage`:讀取與型別、依序處理、成功才確認、失敗重連重送、`clear()`、`WPubsubClientComu` 拒收、舊呼叫之確認) | `test/api-handle-msg.test.mjs` |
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

`api-server-limits.test.mjs`、`api-comu-wait.test.mjs` 不占固定埠:各案先以 `listen(0)` 取得空埠、只綁 127.0.0.1;資料於 `test/_tmp/api-server-limits/`、`test/_tmp/api-comu-wait/` 下.

8766-8769 為探測腳本(`./tmp/`)保留,不入測試.

`api-retained-error.test.mjs` 用 8787(T-RET-04、05;01~03 之子行程 `tools/childRetained.mjs` 用 `listen(0)` 取得之埠、只綁 127.0.0.1),資料於 `test/_tmp/api-retained-error/` 下各案一夾.

`api-will-error.test.mjs` 用 8788(T-WILL-04、05;01~03 之子行程 `tools/childWill.mjs` 用 `listen(0)` 取得之埠、只綁 127.0.0.1),資料於 `test/_tmp/api-will-error/` 下各案一夾.

`api-will-sweep.test.mjs` 用 8789(T-SWEEP-04~06、09、10;01~03、07、08 之子行程 `tools/childSweep.mjs` 用 `listen(0)` 取得之埠、只綁 127.0.0.1),資料於 `test/_tmp/api-will-sweep/` 下各案一夾.

### 改動範圍 → 測試檔

| 改動 | 須跑 |
|---|---|
| `src/WPubsubServer.mjs`(broker、持久化、關閉、驗證) | 全部(`npm test`,約 35 秒) |
| `src/WPubsubClient.mjs`(連線、訂閱、發布) | 全部;另 `api-comu-rpc.test.mjs`(R-CLIENT-03)、`api-pub-qos.test.mjs`(R-CLIENT-08)、`api-sub-arg.test.mjs`(R-CLIENT-07)、`api-unsub-arg.test.mjs`(R-CLIENT-06)、`api-handle-msg.test.mjs`(R-HANDLE-01)、`api-clear.test.mjs`(R-CLIENT-09)、`api-clear-waiters.test.mjs`(R-CLIENT-10) |
| `src/WPubsubClientComu.mjs` | `pubsub_comu.test.mjs`、`api-proto-key.test.mjs`、`api-comu.test.mjs`、`api-opt.test.mjs`、`api-comu-rpc.test.mjs`、`api-listener-isolation.test.mjs`、`api-comu-iso.test.mjs`、`api-session.test.mjs`、`api-handle-msg.test.mjs`(T-HM-13)、`api-clear-waiters.test.mjs`(T-CW-07、14)、`api-comu-wait.test.mjs`(R-COMU-09)、`api-server-limits.test.mjs`(T-KNOWN) |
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

## 三、破壞性變更紀錄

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
