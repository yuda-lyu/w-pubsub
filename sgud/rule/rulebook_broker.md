# 規則帳本:broker、持久化與連線驗證

本檔為 `rulebook.md` 之分冊(2026-12-26 起,只搬移),總說明與〈分冊索引〉見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依〈分冊索引〉找到所在之檔.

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

- 規則:`clear()` 須先 `await pmStart`,再依序 `broker.close`、`server.close`、`db.close()`.aedes(1.x、2.x)之 `broker.close()` 不關閉持久化資料庫,不自行關閉則同行程無法以同 `storage` 重啟(LevelDB 鎖;舊版實測會以未處理 error 事件使行程崩潰).`server` 未在監聽(如 listen 失敗)時 `closeServer` 直接完成.並行與重複呼叫、任一步失敗、監聽尚未有結果時之處置見 R-BROKER-12.
- 站點:`src/WPubsubServer.mjs` `clear`、`closeBroker`、`closeServer`、`closeDb`.
- 測試:`test/api-persistence.test.mjs` R-PERSIST-02;`test/api-restart.test.mjs` R-RECONNECT-01.

### R-ARCH-04 aedes、aedes-persistence、aedes-persistence-level 須同升

- 規則:aedes 1.x 起之持久化介面為 async,須搭配 aedes-persistence ≥ 11、aedes-persistence-level ≥ 9.1.2(本套件取 9.2.0,含 `cleanIncoming`);三者之 `package.json` 宣告為 `^2.2.1`、`^11.0.0`、`^9.2.0`(2027-01-01 ps1583 升 aedes 2.2.1,其相依 `mqemitter` 為 `^7.2.0`〔R-BROKER-13〕;`aedes-persistence` 11.0.0 與 `-level` 9.2.0 不變,各自帶 `aedes-packet` 4.0.1、3.0.0,`-level` 不保存 MQTT 5 之 properties,見 R-BROKER-07).aedes 2.x 另要求 Node.js ≥ 22.19(`package.json` 之 `engines.node` 同).`aedes-persistence-level` 之預設匯出為 `CallBackPersistence` 雙介面(無 callback 時回傳 Promise,`setup` 為 async),可直接用於 aedes 1.x,不需 deep import `asyncPersistence.js`.
- 盤點:Grep `"aedes` 於 `package.json`.
- 判準:三者主版號符合上列;`npm ls aedes aedes-persistence aedes-persistence-level` 無 invalid.

### R-ARCH-05 以線上輸入為鍵之物件查表須有守門

- 規則:clientId、topic、訊息 `id` 皆由對方決定,若以普通物件(`{}`)為鍵查表,`__proto__`、`constructor` 等會取到原型上之值(GHSA-52qw-whmv-87c5 之同類).須用 `Object.create(null)`、`Map`、`Object.hasOwn`,或查表前有型別/成員守門.
- 盤點:Grep `waits\.get|kpTopic` 於 `src/`;Grep `hasOwnProperty` 於 `src/`(須 1:`msgPayload.mjs` 以 `Object.prototype.hasOwnProperty.call` 判自有之 `__msg__`;不得直接呼叫物件自身之同名方法).
- 以外來之鍵**寫入**一般物件者見 R-COMU-04(`setOwnKey`).
- 站點全集與判準(2026-12-05;2026-12-29 重核,不記行號):
  - `src/WPubsubClientComu.mjs` `procOutput` 之 `waits.get(id)`,`id` 為線上輸入——**已套**(2026-12-29 ps1925):`waits` 為 `Map`,原型上之名稱查得 `undefined` 即無等待者.
  - `src/WPubsubClientComu.mjs` `core` 之 `get(kpTopic, topic, '')`——**刻意不套**:`procInput` 已以 `topics.indexOf(topic)` 守門,`kpTopic` 之寫入鍵為本地 funcs.
  - `src/WPubsubClientComu.mjs` `procInput` 之 `get(message, 'replyTo', '')`(2026-12-11 新增)——線上輸入,只作字串判定(`isstr`、前綴、`chkClientId`),不作鍵查表;`__proto__` 等為 `replyTo` 者因不以收件前綴開頭而記錄 `invalid replyTo`.
  - 測試:`test/api-proto-key.test.mjs` R-CLIENT-01(以 6 個原型名稱為 id 發布 input/output 訊息,服務端照常回應、未誤判、未污染原型).

### R-ARCH-06 收路徑之選項於建構當下定為絕對路徑(2027-01-01 新增,ps1583)

- 規則:`storage` 於任何等待之前以 `rd.strictPath(…, { abs: true })` 讀:先檢測(非空字串、不含 NUL 字元)再轉為絕對路徑,其後(`new Level`)只用該值;先檢測再轉(`path.resolve('')` 為目前工作目錄,先轉會使空字串通過檢測).預設值不經該函數轉換,故由呼叫處先以 `path.resolve('./_db')` 轉好.拒絕建構之訊息不含值,亦不含轉換後之路徑.
- why:`level` 於建構之後才開庫,呼叫端於建構後切換工作目錄(`process.chdir`)者,資料庫即建於切換後之資料夾,該處已有同名資料庫者會被改寫.
- 站點全集(對外入口收檔案或資料夾路徑者;2027-01-01 逐一查過):`WPubsubServer` 之 `opt.storage` 一處,**已套**.`WPubsubClient`、`WPubsubClientComu` 之選項與方法皆不收路徑(`url`、`topic` 不是檔案路徑).日後新增收路徑之入口須列入本條.
- 盤點:Grep `rd\.strictPath\('storage', path\.resolve\(` 於 `src/`(須 1,且同列含 `abs: true`);Grep `new Level\(` 於 `src/`(須 1);Grep `from 'fs'` 與 `from 'path'` 於 `src/`(須 0 與 1).
- 測試:`test/api-server-storage.test.mjs` T-STORAGE-01(子行程 `test/tools/childStorageCwd.mjs` 於甲夾建構後立即切換到有同名資料夾之乙夾:相對、上層、絕對、未給各一案;資料庫在甲夾、訊息可讀回,乙夾逐位不變).空字串與非字串之拒絕見 `test/api-opt.test.mjs` R-OPT-02a.

### R-BROKER-05 連續發布之 QoS1/2 訊息不得因持久化寫入較慢而遺失;真正重複者仍須去重(2026-12-02 新增,依賴 aedes 之缺陷以套件內緩解處理;1.2.0、2.1.0、2.2.1 皆有)

- 規則:同一發布者連續發布之 QoS1/2 訊息,即使前一則之持久化寫入較慢(負載下)而被後一則超車,持久化訂閱者(`clean:false`)仍須全數收到;同一訊息經重疊訂閱(wildcard)多次派發給同一 client 時只送達 1 次.**順序不保證**(超車後較晚發布者先到;MQTT 要求之同主題同 QoS 依序,aedes 於持久化寫入較慢時不維持,本套件不序列化發布流程,見下).
- 根因(第三方,aedes;1.2.0 發現,2.2.1 仍在;行號為 2.2.1):QoS1 先回 PUBACK 才發布(`aedes/lib/handlers/publish.js:127-131`);`brokerCounter` 於 `broker.publish` 起點指派(`aedes/aedes.js:309`、`aedes-packet/packet.js`),其後經持久化寫入(`outgoingEnqueueCombi`,`aedes/aedes.js:649`)才派發;派發時 `dedupe` 以「已派發之最高計數」去重(`aedes/lib/client.js:609-621`,於 `deliverQoS`、`deliver0` 內呼叫),計數較小者被視為重複而靜默丟棄.前一則之寫入較慢被後一則超車時,前一則遺失(1.2.0 注入 300 ms 實測:送 `DELAY-first`、`second`,只收到 `second`).QoS2 不受影響(PUBREC 在 `broker.publish` 之後,同一發布者無法超車).
- 2.1.0 之重驗(2026-12-17 ps1280):移除 `protectDedupe`(只改 `./tmp/` 之複本)跑 `test/api-broker-order.test.mjs`——4 passing、2 failing(05a 之 QoS1 遺失 `DELAY-first`;05b 遺失多則),故緩解保留.
- 2.2.1 之重驗(2027-01-01 ps1583,同法):移除 `protectDedupe`(保留 R-BROKER-14 之補正)者 7 passing、4 failing:05a-QoS1、05b、05f(有、未給 `clientId` 各一)轉紅,故緩解保留;只移除其中 `deliver0` 之包裝者各案之結果與未移除者相同(訂閱之派發一律經 `client.deliverQoS`,降為 QoS 0 者由其內部呼叫 `deliver0`),該包裝與「再呼叫」之旗標已移除.升級 aedes 時確認此前提:Grep `deliver0` 於 `node_modules/aedes/lib/`(2.2.1:`client.js` 之定義、`deliverQoS` 內一處、`client.publish` 一處〔本套件不用〕).
- 處置(依主控原則 15,套件內處理):`src/WPubsubServer.mjs` `protectDedupe`/`preConnect`——以 aedes 公開之 `preConnect` 選項於連線最前(aedes 於 `registerClient` 之前即還原持久化訂閱,其派發函數於訂閱建立時即被取用)對每個 client 包裝 `deliverQoS`,改以「已派發之計數集合」精確去重:未見過之計數調整 aedes 內建水位使其放行,真正重複者調整水位使其丟棄(其餘處置仍由 aedes 執行);集合視窗 4096(超過 8192 筆時修剪),視窗外者不記錄(寧可重複不遺失);無 `brokerId` 者(保留訊息)不判定.依賴 aedes 內部欄位 `client.deliverQoS`/`duplicates`(不存在時不包裝,由下列測試轉紅).
- 未採用:①整個停用去重(重疊訂閱會多送);②序列化 broker 發布流程以維持順序(慢訂閱者之背壓會阻塞全 broker;retained 之 `storeRetained` 亦在計數指派之後,僅序列化持久化寫入仍不完整).
- 盤點:Grep `preConnect` 於 `src/`(須 `createBroker` 傳入);Grep `duplicates` 於 `src/`(僅 `protectDedupe` 內).
- 測試:`test/api-broker-order.test.mjs`(測試替身令持久化寫入變慢,以柵欄訊息判定有無遺失,不等時間):05a(QoS1、QoS2 各一:第 1 則延遲 300 ms,兩則皆收到)、05b(QoS1 連發 30 則,延遲依計數 0~160 ms 循環使相互超車,30 則各收到 1 次)、05c(重疊訂閱只送達 1 次)、05d(QoS0 降級給 QoS1 與 QoS0 訂閱者各 1 次)、05e(9000 則經重疊訂閱各 1 次,觸發集合修剪;去重集合之內容等於依[超過 8192 筆時只留最高計數起 4096 內者]算出者)、05f(在線:三個重疊過濾式 × QoS 0、1、2 之 27 種組合,發布 QoS 0、1、2 各 3 則且相互超車,每則恰 1 次;有、未給 `clientId` 各一案)、05g(離線後重連:同上之組合,QoS 1、2 每則各補收恰 1 次,排隊之紀錄清空).變異:移除緩解(等同修前)05a-QoS1、05b 紅;停用去重或讓重複放行 05c 紅;修剪條件錯誤或不修剪 05e 紅.
- 因此 `test/api-proto-key.test.mjs` R-CLIENT-01 等不以「收到之總筆數」或「自己發布之回送」為同步點,逐項等待所斷言之訊息.

### R-BROKER-06 每一連線之訂閱數有上限:`opt.maxSubscriptions`(2026-12-17 新增,ps1280)

- 規則:`WPubsubServer` 建 broker 時必傳 `maxSubscriptions`(aedes 之同名選項).aedes 之預設 `0` 為不限,一次 SUBSCRIBE 可帶任意多個 filter(GHSA-7rcr-g932-x8pv),不得沿用其預設.讀法見 R-OPT-02:非負整數(可為數字字串)、`0` 不限、未給／`undefined`／`null` 取 1000、給了而無效即拒絕建構.
- 預設 1000 之由:`WPubsubClientComu` 之每一連線訂閱數為 `funcs` 之數目加 1(收件 topic,R-COMU-08),`WPubsubClient` 之訂閱數由使用端決定;1000 遠高於一般使用而仍界定單一連線可佔用之持久化與記憶體.超過之使用端須自行加大或設 0.
- 超過上限之行為(aedes 2.2.1 `lib/handlers/subscribe.js`:`refusedOverCap` :123、套用 :166、計數 `client._subscriptionCount` :369、`lib/handlers/unsubscribe.js:82` 扣回;本套件以測試釘住,不重做):超出之 filter 之 SUBACK 回 128、不持久化;同一封包內其餘照常生效;以相異 filter 計,重複之同名不重算;`WPubsubClient.subscribe` 以 `Subscribe error: Unspecified error` reject(mqtt.js 之錯誤,`packet.granted` 含 128,該錯誤無 `code`);`subscribe` 事件仍列出被拒者(`qos` 128);`clean:false` 之 session 於重連時還原之既有訂閱不受上限限制(上限只限制新訂閱).
- 授權函數之每一路徑皆回呼(aedes 自 1.3.0 起每一連線之 SUBSCRIBE／UNSUBSCRIBE 依序處理,任一路徑不回呼即堵住該連線其後之訂閱):

| 函數 | 路徑 | 回呼 |
|---|---|---|
| 本套件 `authenticate` | 缺 `token`／`token` 不符／符合或未設 `tokens` | 皆 `callback(err 或 null, 布林)` |
| 本套件 `preConnect` | `protectDedupe`、`takeBadWill`(R-BROKER-10)、改寫 MQTT 5 之版本號(R-BROKER-07)後 | `callback(null, true)` |
| aedes 預設 `authorizeSubscribe` | 一律 | `callback(null, sub)` |
| aedes 預設 `authorizePublish` | `$SYS/` 開頭／其他 | `callback(err)`／`callback(null)` |
| aedes 預設 `authorizeForward` | 一律 | 同步回傳封包(非回呼式) |

  本套件不覆寫 `authorizeSubscribe`;拒絕與錯誤兩路徑之行為以測試替換該函數驗(T-AUTHZ-01、02:拒絕後下一個 SUBSCRIBE 照常;錯誤回呼者 aedes 關閉該連線,重連後照常).
- 盤點:Grep `maxSubscriptions` 於 `src/WPubsubServer.mjs`(讀取與傳入 `createBroker` 各須有);Grep `createBroker\(` 於 `src/`(須 1).
- 測試:`test/api-sub-limit.test.mjs`(埠 8785)T-SUBMAX-01~07、T-AUTHZ-01~02.

### R-BROKER-07 只接受 MQTT 3.1.1 與 3.1(2026-12-17 新增,ps1280)

- 規則:MQTT 5 之 CONNECT 以 CONNACK returnCode 1(Unacceptable protocol version,v3 格式)拒絕,與 aedes 1.x 對 v5 之回應相同,不派發 `client-in`、不呼叫 `authenticate`.實作:`preConnect` 把 `packet.protocolVersion` 之 5 改為 6,使 aedes 2.x 之 `connect.js` 走「不支援之版本」分支(`protocolVersion > 5`);不用 `preConnect` 之拒絕(不回 CONNACK 即斷線)、不用 `authenticate` 之拒絕(只得 135 Not authorized,用戶端會誤判為憑證錯誤而不降版重試).依賴 aedes 於 `preConnect` 之後才讀版本號,升級 aedes 時由 T-VER-01 把關(2.2.1 仍成立).封包本身不合 MQTT 5 者由 aedes 於 `preConnect` 之前處置,不經本規則:屬性重複者得 MQTT 5 格式之 CONNACK 原因碼 0x82(2.2.1 起;2.1.0 為 returnCode 1),未知之屬性不回覆即中斷;皆不呼叫 `authenticate`、不派發 `client-in`(2027-01-01 實測).
- why:aedes 2.x 接受 protocolVersion 5(1.x 不接受),而本套件之行為、測試與持久化(`aedes-persistence-level` 9.2.0 以 `aedes-packet` 3.0.0 存檔,丟 v5 properties)皆以 3.1.1 為準;開放 MQTT 5 須另行裁示並補測,不得隨升版自行開放.
- 盤點:Grep `packet\.protocolVersion` 於 `src/WPubsubServer.mjs`(僅 `preConnect` 內:判定與改寫).
- 測試:`test/api-sub-limit.test.mjs` T-VER-01(v5 回 code 1、v4 與 v3〔MQIsdp〕照常).

### R-BROKER-08 保留訊息之讀取失敗須於本套件內接手(2026-12-20 新增,ps1290)

- 規則:aedes 以 `stream.pipe()` 取用 `persistence.createRetainedStreamCombi(topics)`(`aedes/lib/handlers/subscribe.js`),不監聽來源之 `error`;故建立 broker 前包裝持久化實例之 `createRetainedStream`、`createRetainedStreamCombi`,回傳之串流掛 `error` 監聽,以 `broker-error` 交出原錯誤.該次訂閱之保留訊息中止送達,訂閱本身(SUBACK、其後之即時訊息)照常.
- why:修前任一讀取失敗即 `uncaughtException` 使行程結束:①`clear()` 關閉資料庫時保留訊息仍在讀(`LEVEL_DATABASE_NOT_OPEN`;`broker.close()` 不等待此讀取);②持久化內有無法解碼之保留紀錄,或主題超過匹配器層數上限之紀錄,任一通過驗證之用戶端一訂閱即觸發.②之紀錄無法由遠端用戶端單獨造出(見經驗檔之實測).
- 取捨:不採「關閉前等待進行中之讀取」或「`clear()` 時銷毀串流」——非關閉期之讀取失敗仍須錯誤監聽;等待會使 `clear()` 受全庫掃描時間左右,送達回呼永不返回時須另設逾時.代價:關閉期之讀取失敗多一則 `broker-error`.
- 範圍:只涵蓋保留訊息串流;`delWill` 之拒絕見 R-BROKER-09.
- 盤點:Grep `createRetainedStream` 於 `src/`(`WPubsubServer.mjs` 一處包裝迴圈);升級 aedes 時 Grep `\.pipe\(`、`createRetainedStream` 於 `node_modules/aedes/`(2.2.1:僅 `subscribe.js` 一處取用).
- 站點:`src/WPubsubServer.mjs`,`persistenceInstance` 建立處.
- 測試:`test/api-retained-error.test.mjs` T-RET-01~05(01~03 於子行程 `test/tools/childRetained.mjs` 執行;修前紅為子行程離開碼 1).

### R-BROKER-09 刪除舊遺囑之拒絕須於本套件內接手(2026-12-20 新增,ps1290b)

- 規則:aedes(2.1.0、2.2.1)於每個 CONNECT 以 `persistence.delWill(client).finally(...)` 刪舊遺囑(`aedes/lib/handlers/connect.js` `storeWill`)而無 `catch`;故建立 broker 前包裝持久化實例之 `delWill`,接住後以 `broker-error` 交出原錯誤並回傳 `undefined`,連線照常.成功時回傳值照原(被刪之遺囑紀錄).
- why:修前任一 `delWill` 之拒絕即 `unhandledRejection` 使行程結束:①`clear()` 關閉資料庫時連線仍在建立(`LEVEL_DATABASE_NOT_OPEN`);②該 `clientId` 之遺囑紀錄無法解碼(`Invalid type: 0xc1`),該 id 每次連線即觸發.
- 回傳 `undefined` 之依據:aedes 各呼叫處皆不取用 `delWill` 之回傳值(Grep `delWill\(` 於 `node_modules/aedes/`:`aedes.js` 之 `_clearWills`、`_wipeSession`、`publishWill`,`lib/client.js` 之正常斷線,`lib/handlers/connect.js` 之 `storeWill`),`undefined` 與「無舊遺囑」同.
- 例外:清理端(`sweepWills`,R-BROKER-10)須分辨移除成敗,改用包裝前之 `delWill` 並自行接拒絕,不經此包裝.
- 盤點:升級 aedes 時 Grep `persistence\.` 與 `\.finally\(` 於 `node_modules/aedes/aedes.js`、`node_modules/aedes/lib/`,逐一確認回傳之 promise 是否接 reject(2.2.1 僅 `connect.js` `storeWill` 之 `delWill` 一處未接);Grep `delWill` 於 `src/`(`WPubsubServer.mjs` 一處包裝).
- 行為:CONNECT 時刪除失敗,該次未刪之舊遺囑紀錄留在 storage(本次帶遺囑者由 `putWill` 覆寫);正常斷線時刪除失敗多一則 `broker-error`(原靜默).
- 站點:`src/WPubsubServer.mjs`,`persistenceInstance` 建立處(R-BROKER-08 包裝之後).
- 測試:`test/api-will-error.test.mjs` T-WILL-01~05(01~03 於子行程 `test/tools/childWill.mjs` 執行;修前紅為子行程離開碼 1,04 為 `delWill` 直接拒絕).

### R-BROKER-10 本伺服端發不出之遺囑不得交給 aedes 之清理,清理路徑上不得有未接住之拒絕(2026-12-20 新增,ps1290c;同日 pb1423 擴充主題判定與移除失敗之回報)

- 規則:
  0. **主題判定**(`errWillTopic`,兩端共用):非字串或空字串、含 `#`、含 `+` → `topic is not a valid topic name`;超過 `broker.maxTopicLevels` 層 → `topic has too many levels`.判準同 aedes 之 `validateTopicName`(`lib/utils.js`,一般 PUBLISH、CONNECT 之遺囑與清理共用;非公開介面,故自行判定);主題判定先於授權判定.
  1. **清理端**:建立 broker 後包裝持久化實例之 `streamWill`(只由 aedes `_clearWills` 以 `for await` 取用)與 broker 之 `authorizePublish`、`publish`.清理讀到之遺囑,主題判定不過或以與 aedes 相同之輸入(該遺囑、`broker.clients[clientId] || null`)授權不通過(回呼給 err 或拋錯)者,移除紀錄、以 `broker-error` 回報固定訊息(`will message dropped: <原因>`,不帶主題與內容),不交給 aedes;**移除失敗**(`delWill` 拒絕)者只以 `broker-error` 交出原錯誤、不回報已移除,紀錄保留,下一輪清理重讀、重判、再移除;故清理端須以**未包裝**之 `delWill` 移除(R-BROKER-09 之包裝吞錯,分不出成敗).通過者才交出,且 aedes 第二次授權直接放行(每筆只授權一次);其發布失敗(同步拋錯或回呼給 err)以 `broker-error` 交出原錯誤,紀錄保留到下一輪.
  2. **CONNECT 端**:token 通過後,帶遺囑者先做主題判定、再以遺囑之副本做同一授權,任一不過即以 CONNACK returnCode 5 拒絕(`connection refused: will topic is not a valid topic name`／`connection refused: will topic has too many levels`／`connection refused: publish of the will message is not authorized`),紀錄不寫入.
- why:①aedes `_clearWills` 把清理中之 promise 收齊一批後才 `Promise.all`,批次內早到之拒絕無人接,即 `unhandledRejection` 使行程結束且紀錄不刪,每次啟動後再發作;拒絕可來自授權、發布之參數檢查與保留訊息寫入三處,故三者皆須在本套件內接住.②`mqtt-packet` 只解析遺囑主題不驗,aedes 之 `publishWill` 直接走 `broker.publish`、不經 `handlePublish` 之主題檢查,故空字串或含 `#`、`+` 之遺囑原會照發(`#` 訂閱者收到字面為 `#` 之主題,帶 retain 者另寫入保留訊息);超過層數者則於 `broker.publish` 被拒而由 `publishWill` 靜默丟棄,與清理端之回報不一致.
- 掛點與依據(aedes 2.2.1):清理 `aedes.js` `_clearWills`／`checkAndPublish`;批次 `lib/utils.js` `batch`;CONNECT 流程 `lib/handlers/connect.js` `init`(`client._will` 於 `runSeries` 前設定)→ `authenticate`(CONNACK 碼取 `err.returnCode` 2~5,MQTT 3.1.1 之 5 為 Not authorized;MQTT 5 之對應為 `connackReasonCodes` 之 0x87,但本套件於 `preConnect` 即拒絕 MQTT 5〔R-BROKER-07〕,走不到此)→ `storeWill`.不用 `preConnect` 拒絕:該處拒絕不回 CONNACK 即斷線,且早於 token 驗證與 `client.id` 之設定.但**主題判定須於 `preConnect` 內做**(`takeBadWill`):aedes 2.2.0 起於 `preConnect` 之後、`authenticate` 之前自行檢查遺囑主題,不合者(MQTT 3.x)不回 CONNACK 即斷線;故於 `preConnect` 判定、記下原因並自 CONNECT 封包移除該遺囑,走到 `acceptConnect` 才以 returnCode 5 拒絕(token 錯誤者先得 4;MQTT 5 者先得 1).連線既必被拒絕,移除之遺囑不會寫入或發布.
- CONNECT 端拒絕後,該 `clientId` 既有之舊遺囑紀錄不動(未走到 `storeWill`).
- w-pubsub 無公開之 `authorizePublish` 選項,現行授權即 aedes 預設(拒絕 `$SYS/` 開頭);站點以 `broker.authorizePublish` 取授權函數,日後開放自訂授權時兩端自動跟隨.
- 與 aedes 2.2.1 自身清理之分工(2027-01-01 ps1583 逐項拿掉後實跑,結果見〈R-BROKER-09、10 各項之必要性〉):aedes 改為逐筆接住錯誤而不使行程結束,但發不出者靜默移除、發布失敗者試一次即移除;本套件仍須回報移除之原因、保留發布失敗者到下一輪,並於移除失敗時只交出原錯誤.
- 盤點:Grep `guardWillSweep|sweepWills|passWill|acceptConnect|wsSwept|kpKeep|errWillTopic` 於 `src/`(28 處命中,皆在 `WPubsubServer.mjs`);Grep `takeBadWill|wmWillReason` 於 `src/`(8 處命中);升級 aedes 時 Grep `function validateTopicName` 於 `node_modules/aedes/lib/utils.js`(2.2.1:空字串、含 `#`、含 `+`、層數四道檢查;`publish.js`、`connect.js`、`aedes.js` 共用),確認 `errWillTopic` 之判準仍與之一致;另 Grep `authorizePublish\(|streamWill\(|\.publish\(|checkAndPublish|_clearWills` 於 `node_modules/aedes/aedes.js`(2.2.1:`_clearWills` 之定義、`checkAndPublish` 之定義、`streamWill` 一處、`publishWill` 內之 `authorizePublish` 與 `publish`、`setInterval` 內之呼叫、心跳與連線事件之 `publish`),確認 `checkAndPublish` 呼叫之 `authorizePublish`、`publish`、`delWill` 三者仍經 broker／持久化實例之屬性取得;Grep `_will` 於 `lib/handlers/connect.js`,確認仍於 `authenticate` 前設定.
- 站點:`src/WPubsubServer.mjs`(`sweepWills`、`guardWillSweep` 之呼叫於 `createBroker` 之後、`acceptConnect` 於 `authenticate` 兩個放行出口).
- **R-BROKER-09、10 各項之必要性**(2027-01-01 ps1583;aedes 2.2.1;每列為只拿掉該項之複本,跑 `api-will-sweep`〔12 案〕,前兩列另跑 `api-will-error`〔5 案〕;未拿掉者全過).六項皆有案轉紅,**全部保留**:

| 拿掉之項 | 轉紅之案 | 拿掉後之結果 |
|---|---|---|
| `delWill` 之包裝(R-BROKER-09) | T-WILL-01~04、T-SWEEP-03 | CONNECT 時刪除舊遺囑失敗使行程結束;發布失敗之紀錄不保留 |
| `streamWill` 之包裝(整個清理端判定) | T-SWEEP-01~03、07、08 | 發不出之遺囑由 aedes 靜默移除而無回報;移除失敗者只有原錯誤,重試成功後亦無回報 |
| 只拿掉清理端之判定(仍標記為已判過) | T-SWEEP-01、02、07、08 | 同上;非字串之主題使行程結束 |
| 已判過者直接放行(`authorizePublish` 之包裝) | T-SWEEP-02 | 授權每筆被呼叫兩次,改寫主題之授權重複改寫 |
| 發布失敗之接手(`publish` 之包裝) | T-SWEEP-03 | aedes 只試一次即移除,失敗之遺囑不再發布 |
| 發布失敗者保留紀錄(`kpKeep`) | T-SWEEP-03 | 同上 |
- 測試:`test/api-will-sweep.test.mjs` T-SWEEP-01~12(01~03、07、08 於子行程 `test/tools/childSweep.mjs` 執行,01~03 修前紅為子行程離開碼 1;04、05、09、10 修前紅為連線成功;06 為行為保持;07 修前紅為字面主題被發布,08 修前紅為移除失敗後仍回報已移除;11 為判定順序〔token、MQTT 5 先於遺囑主題〕,12 為被拒者之遺囑不發布、同次送出之封包不執行;09~12 於無 `takeBadWill` 之版本配 aedes 2.2.1 為紅:不回 CONNACK 即斷線).

### R-BROKER-11 用戶端送來之資料量有上限:`opt.maxMessageBytes` 與通過驗證前之固定上限(2026-12-24 新增)

- 規則:
  1. **單一封包**:建 broker 時必傳 `maximumPacketSize: maxMessageBytes`(aedes 之同名選項,其預設 `0` 為不限,不得沿用).`opt.maxMessageBytes` 以 `rd.strictInt` 讀:整數 1～2147483647(可為數字字串),未給／`undefined`／`null` 取 104857600,給了而無效(含 `0`)即拒絕建構.不提供「不限」.
  2. **通過驗證前**:每一連線至多收取 `maxPreAuthBytes`(524288 位元組,固定,不設選項);交給 broker 前以 `guardPreAuth` 包裝該 socket 之 `read`,累計收取量(`socket.bytesRead`)超過即 `destroy`,不回覆、不驗證;`acceptConnect` 放行前以 `releasePreAuth` 還原,通過後不再受此限.未設 `tokens` 者亦經同一出口放行.取得資料之次數另以 `maxPreAuthReads`(4096,固定)為限,超過同樣中斷:每次取得者各為一個 Buffer,以 1 位元組小段送出時每位元組占約 540 位元組記憶體,只限位元組數時單一連線仍可占用約 250 MB.
  3. **上限只計 CONNECT 本身**:`preConnect`(CONNECT 已收齊)一開始即 `client.pause()`,驗證完成前不再讀取,由 aedes 於放行後續讀.MQTT 3.1.1 允許用戶端不等 CONNACK 即接著送訊息;aedes 自身於開始驗證時才停讀,其間仍會讀入而把後續訊息計入,使合法連線被誤斷(實測 600 KB 以上約七成).
  4. **CONNACK 之前之封包**(2027-01-01 ps1583 於 aedes 2.2.1 驗證;由 aedes 處置,本套件以測試釘住):與 CONNECT 同一次送達之其後封包先收下,通過驗證後依送出之順序全部執行,被拒絕者一則都不執行;至多 42 則(aedes 之 `queueLimit` 預設,本套件未改),第 43 則起不回 CONNACK 即中斷且一則都不執行.此上限以封包數計,位元組數由第 1、2 點限制.
- 計法(依 aedes 2.1.0、2.2.1 與實測):第 1 點以線上大小(固定標頭加其後全部)計,恰等於上限者照收,多 1 位元組即中斷連線;於解出宣告長度時即判定,不待收完,故不占用該訊息之記憶體.適用於每一種封包,含 CONNECT.已登入者另以 `client-error` 通知(`packet too large`);CONNECT 因尚無 clientId 只中斷.
- 固定值之由:合法 CONNECT 之五個欄位(clientId、遺囑主題、遺囑內容、username、password)各以兩位元組記長度,全部達上限者共 327,699 位元組,524288 不會誤拒;該封包以 536 位元組分段約 612 次,4096 次不會誤拒.
- 不得把第 2 點改成只靠第 1 點:第 1 點之預設遠大於 CONNECT 所需,未通過驗證者亦可佔用該量.
- **已知限制(未滿足,不得寫成已滿足)**:
  - 單一訊息內 JSON 之元素數與巢狀深度不限制;大小在上限內者仍會整份解析(`publish` 事件與用戶端之收訊).
  - 每一來源之連線數不限制,由部署端(防火牆、反向代理)限制.
  - 伺服端送出者不受限,用戶端之收訊無對應之上限.
  - 用戶端之上限大於伺服器端者(或他方用戶端):超過伺服器端上限之 QoS 1、2 訊息於每次重連後由 mqtt.js 重送而使連線反覆中斷,該 `publish` 至 `clear()` 才以 `'client cleared'` reject;QoS 0 者遺失而 `publish` 仍 resolve(README 已載).兩端設成一致即不發生:本套件之用戶端於送出前以自己之 `opt.maxMessageBytes` 拒絕(R-CLIENT-12,2026-12-29).
- 盤點:Grep `maxMessageBytes` 於 `src/WPubsubServer.mjs`(讀取與傳入 `createBroker` 各須有);Grep `guardPreAuth\(|releasePreAuth\(` 於該檔(定義外之呼叫各 1:前者在 `broker.handle(socket)` 之前,其間只有 `stall.watch`〔R-BROKER-15〕,後者於 `acceptConnect` 之放行出口之前);Grep `broker\.handle\(` 於該檔(須 1).升級 aedes 時確認其收訊仍以 `conn.read(` 取資料,且 `maximumPacketSize` 於 MQTT 3.x 仍生效.
- 測試:`test/api-server-limits.test.mjs` T-MAXMSG-01~05(預設與有效值、無效值拒絕建構、恰等於上限照收而多 1 位元組即中斷且不派發、解出宣告長度時即判定、CONNECT 亦受限)、T-PREAUTH-06~09(CONNACK 之前之封包:依序全部執行、四種被拒絕者一則都不執行、42 與 43 則、驗證進行中不再讀取)、T-PREAUTH-01~03(未通過驗證者超過固定上限即中斷〔有、無 `tokens`〕、最大之合法 CONNECT 可登入且通過後不受此限、錯誤 token 之回應不變).

### R-BROKER-12 伺服器端 `clear()`:只收尾一次、一步失敗仍做完其後各步、先等監聽有結果(2026-12-29 新增,ps1765)

- 規則:
  1. 收尾只執行一次:第一次呼叫時建立 `pmClear`,並行與其後之呼叫皆回傳同一個 Promise,結果相同.
  2. 次序為 `pmStart`(R-ARCH-03) → `pmListen` → `closeBroker` → `closeServer` → `closeDb`.任一步失敗仍執行其後各步,全部做完後以**第一個**錯誤 reject.
  3. `closeBroker` 失敗者,仍開啟之連線未由 broker 關閉,而 `server.close()` 會等連線結束;故失敗時銷毀 `sSocket` 內全部連線.正常路徑不主動銷毀.
  4. `pmListen` 於 `listening` 或 `error` 事件了結.有給 `opt.host` 者監聽前須先解析位址,其間 `server.listening` 為假,不等即會略過關閉而其後才開始監聽.
  5. 呼叫過 `clear()` 之後(`pmClear !== null`)才開始監聽者,不派發 `server-listen`(隨即關閉);`server-error` 照常派發.
- why:重複呼叫時資料庫重複關閉、並行呼叫時各自走一遍;一步失敗即中止其後各步,埠與資料庫鎖不釋放,同路徑同埠無法再啟動;位址解析未完成時 `clear()` 先完成而其後才監聽.
- 測試替身:攔下 `net.Server.prototype.listen` 而不實際監聽者,須自行派發 `listening` 或 `error`,否則 `clear()` 一直等待(`test/api-opt.test.mjs` 之 `spyListen`).
- 盤點:Grep `await pmListen` 於 `src/WPubsubServer.mjs`(須 1);Grep `pmClear = closeAll\(\)`(須 1);Grep `sSocket\.(add|delete)\(`(各 1);Grep `for \(let close of \[closeBroker, closeServer, closeDb\]\)`(須 1).
- 站點:`src/WPubsubServer.mjs`(`pmClear`、`sSocket`、`pmListen`、`onListen`、`closeBroker`、`closeServer`、`closeDb`、`closeAll`、`clear`).
- 範圍外(既有行為,只記錄):正常路徑下,已連上而尚未完成 CONNECT 之連線不由 `broker.close` 關閉,`clear()` 等到該連線結束(aedes 之 `connectTimeout`,預設 30 秒)才完成.
- 測試:`test/api-server-clear.test.mjs` T-SCL-01(並行與重複)、02(broker 失敗:埠、資料庫、連線)、03(數步失敗以第一個錯誤;同步拋錯)、04(只有資料庫失敗)、05、06(位址解析未完成:成功、失敗)、07(埠被占用)、08(未 `clear()` 者照常派發)、09(`sSocket` 於連線結束後移除該筆,不累積);`test/api-clear-waiters.test.mjs` T-CW-15(子行程自然結束).

### R-BROKER-13 待派發之訊息累積很多時,一次排空不得使行程結束(2027-01-01 新增,ps1583)

- 規則:執行期之 `mqemitter` 須為 7.2.0 以上(其排空為迴圈).本套件不直接相依 `mqemitter`,由 `aedes` `^2.2.1` 帶入(其宣告為 `^7.2.0`);`package.json` 之 `aedes` 下限不得低於 2.2.1.
- 盤點:`npm ls mqemitter`(須 1 份,≥ 7.2.0);Grep `"mqemitter"` 於 `node_modules/aedes/package.json`.
- 測試:`test/api-broker-drain.test.mjs` T-DRAIN-01(子行程 `test/tools/childDrain.mjs`,以一個不讀取資料之訂閱者占滿派發名額,累積 5000 則待派發訊息後令其中斷;行程不結束、無 `broker-error`、其後照常收發;約 1 秒).改以 7.1.0 執行即紅.

### R-BROKER-14 持久 session 以重疊之過濾式訂閱時,訂閱索引須逐一記錄各過濾式(2027-01-01 新增,ps1583;依賴 aedes-persistence-level 之缺陷以套件內補正處理,9.2.0 仍在)

- 規則:同一 `clientId` 之各過濾式互不影響:新增、變更 QoS、取消其中之一,不得使其他者失效;離線之 QoS 1、2 訊息每則各存一份;只以 QoS 0 訂閱者不存.
- 根因(第三方,`aedes-persistence-level` 9.2.0 之 `addSubToTrie`):其記憶體內之索引以「過濾式是否相符」找同一用戶端之既有訂閱,重疊而不同之過濾式被當成同一條而移除或不加入.資料庫內之訂閱紀錄正確.
- 影響(aedes 2.1.0、2.2.1 相同):符合該主題之 QoS 1、2 訊息不存,離線者收不到,在線者之連線被中斷(`client-error: no such packet`);另,伺服端重新啟動後只以 QoS 0 訂閱之 session,其線上已收過之 QoS 1、2 訊息於下次連線再送一次.
- 不在本條之內:他方用戶端所發之保留訊息,於訂閱當下對每一個相符之過濾式各送一次(aedes 2.1.0、2.2.1 相同,MQTT 3.1.1 之行為),README 已載,`test/api-retained-error.test.mjs` T-RET-06 釘住.
- 處置(依主控原則 15,套件內處理):`src/guardSubs.mjs` `guardSubs(persistenceInstance)`,於建立持久化實例之後、交給 aedes 之前包裝 `addSubscriptions`、`removeSubscriptions`、`cleanSubscriptions`、`subscriptionsByClient`、`subscriptionsByTopic`.本行程內連線過或變更過訂閱之用戶端由自有索引回答,訂閱全數取消或清空後交還原索引;其餘仍用原索引(啟動時自資料庫載入者正確,其移除只及於所給之過濾式);兩者皆濾除 QoS 0.引數、回傳值與錯誤照原方法.
- 既有訂閱於 aedes 讀取時(`subscriptionsByClient`)順便載入:aedes 於持久 session 每次連線時先讀完既有訂閱(`lib/handlers/connect.js` 之 `fetchSubs`)才接受其 SUBSCRIBE,故新增時不在自有索引內者即無既有訂閱,不必再讀資料庫.此前提由 R-BROKER-14d 釘住.載入期間未變更過之過濾式仍由原索引回答,變更過者以變更後為準.
- **索引須於呼叫當下(任何 `await` 之前)更新,寫入資料庫亦於當下送出**,與原方法相同.aedes 同時處理同一連線之各個封包,不等 SUBSCRIBE 完成即處理其後之 PUBLISH;索引晚一步更新,緊接其後發布之 QoS 1、2 訊息即查不到訂閱者而遺失(發布者已得確認).用戶端於離線期間累積之訂閱與發布於上線時一次送出,即為此情形.測試:R-BROKER-14c(真 broker)、T-GSUB-09(替身).
- 只有涉及同一過濾式之寫入(清空視為涉及全部)須排隊:前一次結束後才開始下一次,不論其成敗,使資料庫之紀錄合於呼叫次序;其餘不得排隊(同一 SUBSCRIBE 封包內各過濾式同時新增,排隊者之即時派發會晚於其後之發布).aedes 對同一連線之各個 SUBSCRIBE、UNSUBSCRIBE 封包已逐一執行;以同一 `clientId` 接手之新連線、`clean` 連線之清空(`lib/handlers/connect.js`、`aedes.js` 之 `_wipeSession`)則不經該佇列.被包裝之原方法不得再呼叫包裝後之訂閱方法,否則互等而不結束(9.2.0 之原方法於其內部實例上執行,無此情形;升級時由 T-GSUB-01 之清空驗出).
- 未採用:每次發布自資料庫掃描全部訂閱(發布之耗時隨訂閱總數增加);改寫原索引之內部欄位(私有欄位,無法自外部存取).
- 盤點:Grep `guardSubs\(` 於 `src/WPubsubServer.mjs`(須 1,緊接 `aedesPersistenceLevel(db)` 之後);升級 `aedes-persistence-level` 時以拿掉該呼叫之複本跑 `test/api-broker-order.test.mjs`,14a、05f、05g 皆綠者即可移除.
- 測試:`test/api-broker-order.test.mjs` R-BROKER-14a(取消較寬之過濾式後較窄者照常)、14b(重新啟動後 QoS 0 者不重送)、14c(同一次送出 CONNECT、SUBSCRIBE、PUBLISH,QoS 1、2 各 20 輪皆送達自己恰 1 次)、14d(重新啟動後重連並新增重疊之過濾式,兩者皆補收)、05f、05g;`test/unit-guard-subs.test.mjs` T-GSUB-01~11(500 次隨機變更與逐一比對者相同、欄位、開庫前之既有訂閱、同一過濾式 20 萬個用戶端、原方法失敗、索引不留用過之主題與用戶端、讀取與變更同時進行者與依序者相同、進行中即不再查得已取消者且變更不讀資料庫、當下即送出寫入而只有涉及同一過濾式者排隊、載入期間與載入失敗、寫入未完成者先等其結束才讀).

### R-BROKER-15 待送之資料沒有進度之連線須中斷:`opt.stallTimeoutMs`(2027-01-02 新增)

- 規則:
  1. 待送給用戶端之資料連續 `opt.stallTimeoutMs` 毫秒沒有任何進度之連線即中斷;有進度者不論送多久皆不中斷.時限自最後一次進度起計,於其後一個檢查間隔(時限之五分之一,至多 1 秒)內中斷.以 `rd.strictInt` 讀:整數 1～2147483647(可為數字字串),未給／`undefined`／`null` 取 20000,給了而無效(含 `0`)即拒絕建構;沒有「不檢查」之值.
  2. 進度由 `src/genStallGuard.mjs` 判定,作用於 TCP 連線:每次只交一塊(至多 65535 位元組)給 `net.Socket`,送完才交下一塊,送完一塊即為有進度;Linux 另以 `/proc/net/tcp`、`/proc/net/tcp6` 所載對端尚未確認之位元組數是否改變判定(一塊可等數十秒),讀不到者只用前者.不用 Node.js 之私有屬性;`bytesWritten` 含尚未送出者,不可用.
  3. 資料之內容與次序不變;尚未送完者不逾一塊時,其後一次交來之資料不論多少皆先收下(`write()` 之回呼與 `drain` 於收下時發出),否則待不逾一塊才收下,不得改為全部送完才發出(由 `api-stall` T-STALL-06、`unit-stall-guard` T-STALL-U08、U10 釘住).
  4. aedes 之 `drainTimeout` 給 0(關閉):其自第一次未排空起計到全部排空,不看進度,會中斷仍在收取者.
  5. 中斷以 `socket.destroy(new Error('drain timeout'))` 為之,由 aedes 以 `client-error` 交出(訊息同 aedes 自身逾時者);該連線仍在送出之各則 QoS 1 另各有一次 `connection closed`(aedes 於連線關閉時之行為).指定 `clientId` 者重連後補收尚未確認之 QoS 1、2 訊息.
  6. 檢查用之計時器全部連線共用一個,只在有資料等待送出時存在、不使行程無法結束,`clear()` 後為 0 個.
  7. 中斷時於 `opt.debug` 為 `true` 者以固定訊息提示,每個行程一次(`reason` 為 `'stallTimeoutMs'`),不含用戶端之識別、主題與內容.
- 預設值之依據(2027-01-02 於 Windows 與 Linux 實測):收取速度每秒 32 KB 以上者,單則 1 KB、100 KB、10 MB 於時限 15 秒與 20 秒皆不被中斷,10 秒者於 Linux 有被中斷者;每秒 16 KB 以下者於 20 秒可能被中斷,由使用端加大.
- 盤點:Grep `stall\.` 於 `src/WPubsubServer.mjs` 之程式碼區 2 處(`watch`,先於 `broker.handle(socket)`;`clear()` 末之 `stop`);Grep `drainTimeout` 1 處;Grep `stallWarned` 3 處;Grep `bytesWritten|_handle|writeQueueSize` 於 `src/` 之程式碼區 0 處.`src/genStallGuard.mjs` 與 w-comor-mqtt 之同名檔為同一份,修改須兩者同改.
- 測試:`test/api-stall.test.mjs`(T-STALL-01～06 行為,11～13、15、16 選項、計時器與提示)、`test/unit-stall-guard.test.mjs`(T-STALL-U01～U14).

### R-AUTH-02 未設驗證時,啟動須提示一次(2026-12-24 新增)

- 規則:白名單為空(`stTokens.size === 0`:`opt.tokens` 未給、`undefined`、`null`、`[]`)者,於全部 opt 檢測通過之後、`server.listen` 之前輸出一次固定訊息:`[w-pubsub WPubsubServer] no verification is set, anyone who can connect can use this service; set opt.tokens to require it`,附 `{ fn: 'w-pubsub WPubsubServer', reason: 'noAuthenticate' }`.不受 `opt.debug` 控制;出口為 wsemi `getDiag`:`opt.funLog` 為函數者交給它,否則 `console.warn`;`funLog` 拋錯不影響啟動.每次建構各提示一次.有 `tokens` 者 0 次.
- 只提示,不改變放行(R-OPT-01 之維持行為).訊息不含任何選項之值.
- 盤點:Grep `noAuthenticate` 於 `src/`(程式 1 處,在 `server.listen` 之前;另 JSDoc 1 處).
- 測試:`test/api-server-limits.test.mjs` T-NOTICE-01~05(四種未設者各恰一次且先於開始監聽、`console.warn` 之內容、有 `tokens` 者 0 次、`funLog` 拋錯或拒絕、opt 無效而拒絕建構者不提示).
