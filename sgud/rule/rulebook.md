# 規則帳本

本檔為套件設計與開發階段之規則帳本,為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.

現況(各功能做到哪裡、已知缺口)見 `sgud/state/state.md`;累積經驗見 `sgud/exp/experience.md`.

## 一、程式規則(broker 與持久化)

### R-ARCH-01 建立 broker 一律 `await Aedes.createBroker(opts)`,具名匯入

- 規則:aedes 1.x 移除預設匯出,`aedes(opts)` 會丟錯;持久化 setup 為 async,須 await 啟動完成才可處理連線(遷移指南 `node_modules/aedes/docs/MIGRATION.md`).
- 盤點:Grep `from 'aedes'` 於 `src/`.
- 站點全集:`src/WPubsubServer.mjs:1`(`import { Aedes } from 'aedes'`)、`:265` 起 `start()` 內 `await Aedes.createBroker(...)`——已套.
- 判準:`src/` 內無 `import Aedes from 'aedes'`、無 `Aedes(`(不含 `Aedes.createBroker(`)之呼叫.

### R-ARCH-02 對外維持同步建構;監聽即時、連線延後交給 broker

- 規則:`new WPubsubServer(opt)` 仍同步回傳事件物件;`server.listen` 於建構時立即執行(與 0.x 相同),`net.createServer({ pauseOnConnect: true })` 之連線先暫停,待 broker 就緒(`pmStart`)才 `broker.handle(socket)`;broker 啟動失敗時 socket 即被銷毀並發 `broker-error`,不得成為未處理之拒絕.
- why:先 `createBroker` 完再 `listen` 時,同行程中先啟動之 client 首次連線被拒,多一次 close 與 2 秒重連,既有 2 案(`pubsub.test.mjs`、`pubsub_comu.test.mjs`)之事件序列即不符.
- 站點:`src/WPubsubServer.mjs` `pmStart`、`server`(同檔唯一站點).
- 測試:`test/pubsub.test.mjs`、`test/pubsub_comu.test.mjs`(事件序列);`test/api-persistence.test.mjs` R-PERSIST-03(啟動失敗之錯誤路徑).

### R-ARCH-03 `clear()` 之關閉順序:等啟動結束 → broker → server → 資料庫

- 規則:`clear()` 須先 `await pmStart`,再依序 `broker.close`、`server.close`、`db.close()`.aedes 1.x 之 `broker.close()` 不關閉持久化資料庫,不自行關閉則同行程無法以同 `storage` 重啟(LevelDB 鎖;舊版實測會以未處理 error 事件使行程崩潰).`server` 未在監聽(如 listen 失敗)時 `closeServer` 直接完成.
- 站點:`src/WPubsubServer.mjs` `clear`、`closeBroker`、`closeServer`、`closeDb`.
- 測試:`test/api-persistence.test.mjs` R-PERSIST-02;`test/api-restart.test.mjs` R-RECONNECT-01.

### R-ARCH-04 aedes、aedes-persistence、aedes-persistence-level 須同升

- 規則:aedes 1.x 之持久化介面為 async,須搭配 aedes-persistence ≥ 11、aedes-persistence-level ≥ 9.1.2(本套件取 9.2.0,含 `cleanIncoming`);三者之 `package.json` 宣告為 `^1.2.0`、`^11.0.0`、`^9.2.0`.`aedes-persistence-level` 之預設匯出為 `CallBackPersistence` 雙介面(無 callback 時回傳 Promise,`setup` 為 async),可直接用於 aedes 1.x,不需 deep import `asyncPersistence.js`.
- 盤點:Grep `"aedes` 於 `package.json`.
- 判準:三者主版號符合上列;`npm ls aedes aedes-persistence aedes-persistence-level` 無 invalid.

### R-ARCH-05 以線上輸入為鍵之物件查表須有守門

- 規則:clientId、topic、訊息 `id` 皆由對方決定,若以普通物件(`{}`)為鍵查表,`__proto__`、`constructor` 等會取到原型上之值(GHSA-52qw-whmv-87c5 之同類).須用 `Object.create(null)`、`Map`、`Object.hasOwn`,或查表前有型別/成員守門.
- 盤點:Grep `kpPm|kpTopic` 於 `src/`;Grep `hasOwnProperty` 於 `src/`(應為 0).
- 站點全集與判準(2026-11-09):
  - `src/WPubsubClientComu.mjs:243` `get(kpPm, id, null)`,`id` 為線上輸入——**刻意不套**:查得值後以 `ispm(pm)` 守門,原型上之值非 Promise 即返回,另 `kpPm[id]`(`:332`)與 `delete kpPm[id]`(`:367`)之 `id` 為本地 `genID()`,非線上輸入.
  - `src/WPubsubClientComu.mjs:155` `get(kpTopic, topic, '')`——**刻意不套**:`:124` 已以 `topics.indexOf(topic)` 守門,`kpTopic` 之寫入(`:72`)鍵為本地 funcs.
  - 測試:`test/api-proto-key.test.mjs` R-CLIENT-01(以 6 個原型名稱為 id 發布 input/output 訊息,服務端照常回應、未誤判、未污染原型).

### R-COMU-01 `reqServiceFunc` 須於發布前登記等待者(2026-12-02 新增)

- 規則:服務端之回應可能先於請求之 `publish` 確認(QoS 2 之 PUBCOMP)到達(負載下 LevelDB 寫入變慢,或被調用之服務即為自己),`procOutput` 以 `kpPm[id]` 找等待者;若等 `publish` 完成後才登記,該回應被視為無等待者而丟棄,請求永不返回.故 `kpPm[id] = pmm` 須在 `wpc.publish` 呼叫**之前**;`pmm` 須先掛一個空 `catch`,避免回應先到且為失敗時(`pmm.reject`)於 `await pmm` 掛上處理前成為未處理之拒絕;`publish` 失敗仍以 `pmm.reject(err)` 傳遞.
- why:修前於 `.then` 內才登記,實測(PUBCOMP 延後 500 ms)5 秒內 `reqServiceFunc` 無結果,為高負載下之偶發懸置.
- 盤點:Grep `kpPm\[id\] =` 於 `src/`,須恰 1 處且位於 `wpc.publish(` 之前.
- 站點:`src/WPubsubClientComu.mjs:330-333`(登記)、`:337`(`publish`)、`:362-370`(settle 後刪除).
- 測試:`test/api-comu.test.mjs` R-COMU-01a(成功回應)、R-COMU-01b(失敗回應且無未處理之拒絕);以事件閘門扣住請求端之 PUBCOMP 直到回應已送達並被處理,修前紅(10 秒防懸置逾時)、修後綠.

### R-CLIENT-02 `WPubsubClient` 之 `subscribe`/`unsubscribe`/`publish` 等待上線須事件驅動,不輪詢(2026-12-02 新增,ps814;承接 `sgud/feedback/feedback.md` 第 1 列)

- 規則:尚未 online 時呼叫上列三者,須於 `connect` 事件上線之當下即繼續,不得受輪詢週期量化;已 online 則立即繼續(不掛監聽、不建計時器).實作為 `waitOnline`:未上線者掛一次性之**內部**事件監聽(事件名 `__online__`,不屬對外事件;worker 版僅轉發 `evNames` 所列者,故不外洩)並建一個逾時計時器;`client.on('connect')` 先 `ev.emit('__online__')` 喚醒全部等待者,再 `ev.emit('connect')`——不受對外 `connect` 監聽器之數量(含 `removeAllListeners('connect')`)與其拋錯影響.喚醒時移除監聽並清除計時器;逾時時移除監聽.
- 逾時語意不變(原 wsemi `waitFun` 預設:最大嘗試次數 200、週期 1000 ms):持續未上線滿 201000 ms 才 reject **字串** `'exceeded attemptNum'`(不是 Error);200999 ms 時仍等待.斷線重連期間(`online` 已被 `close`/`offline`/`end` 事件設為 false)呼叫者與連線前呼叫者相同,於重連成功之 `connect` 事件繼續.`clear()` 後仍在等待者與修前相同,等到逾時才 reject(不另喚醒).
- why:修前以 `waitFun` 每秒輪詢,connect 前呼叫時首次完成被量化為 1 秒之倍數(實測 connect 72 ms、`subscribe` 1056 ms;`publish` 1007 ms、`unsubscribe` 1017 ms),使時序類測試之餘裕只剩數十毫秒.修後同探測 connect 後 1~5 ms 完成.
- 盤點:Grep `import waitFun`、`waitFun\(` 於 `src/WPubsubClient.mjs`(須 0);Grep `await waitOnline\(\)`(須 3 處:`subscribe`、`unsubscribe`、`publish`,各在動作之前);Grep `ev.emit\(keyOnline\)` 須恰 1 處且在 `ev.emit\('connect'\)` 之前.
- 站點:`src/WPubsubClient.mjs:197-223`(`keyOnline`、`timeWaitOnline`、`waitOnline`)、`:229`(喚醒)、`:250,276,299`(三個呼叫點).
- 測試:`test/api-client-online.test.mjs`——02a(connect 前呼叫三種操作,假時鐘凍結 `setInterval` 不 tick 仍於 connect 後完成;修前紅=逾時懸置)、02b(已 online 不掛監聽)、02c(三種操作各 2 個並行等待者全部喚醒且仍可收訊)、02d(完成後內部監聽歸零、使用者 `connect` 監聽數不變、逾時計時器皆已清除)、02e(逾時語意:200999 ms 仍等待、201000 ms reject `'exceeded attemptNum'`;**修前亦綠**,證語意不變)、02h(逾時前監聽仍在、逾時後移除,三種操作)、02f(斷線重連期間呼叫須待重連成功;修前亦綠)、02i(斷線期間每個呼叫一個監聽、重連後歸零)、02g(移除全部 `connect` 監聽器後等待者仍完成).白箱處(`listenerCount('__online__')`)為本測試所依之內部事件名,改名須同改.變異(`./tmp` 鏡像,M1~M11 皆轉紅,M12 為等價):刪除已 online 之立即返回→02b、02c 紅;只讓第一個等待者掛監聽或只喚醒第一個→02c、02d、02f、02h、02i 紅;喚醒後不移除監聽→02c、02d、02i 紅;喚醒後不清計時器→僅 02d 紅;逾時字串、上限 ±1 週期→02e、02h 紅;逾時不移除監聽→僅 02h 紅;等待者改掛對外 `connect`→02g 等紅;不發內部事件→02a 等紅;M12(喚醒後 `removeAllListeners`)等價(各監聽器已於喚醒時自行移除).

### R-BROKER-05 連續發布之 QoS1/2 訊息不得因持久化寫入較慢而遺失;真正重複者仍須去重(2026-12-02 新增,依賴 aedes 1.2.0 之缺陷以套件內緩解處理)

- 規則:同一發布者連續發布之 QoS1/2 訊息,即使前一則之持久化寫入較慢(負載下)而被後一則超車,持久化訂閱者(`clean:false`)仍須全數收到;同一訊息經重疊訂閱(wildcard)多次派發給同一 client 時只送達 1 次.**順序不保證**(超車後較晚發布者先到;MQTT 要求之同主題同 QoS 依序,aedes 於持久化寫入較慢時不維持,本套件不序列化發布流程,見下).
- 根因(第三方,aedes 1.2.0):QoS1 先回 PUBACK 才發布(`aedes/lib/handlers/publish.js:92-96`);`brokerCounter` 於 `broker.publish` 起點指派(`aedes/aedes.js:228`、`aedes-packet/packet.js:9`),其後經持久化寫入(`aedes/aedes.js:318-327`,`outgoingEnqueueCombi`)才派發;派發時 `dedupe` 以「已派發之最高計數」去重(`aedes/lib/client.js:103,447-459`),計數較小者被視為重複而靜默丟棄.前一則之寫入較慢被後一則超車時,前一則遺失(注入 300 ms 實測:送 `DELAY-first`、`second`,只收到 `second`).QoS2 不受影響(PUBREC 在 `broker.publish` 之後,同一發布者無法超車).
- 處置(依主控原則 15,套件內處理):`src/WPubsubServer.mjs` `protectDedupe`/`preConnect`——以 aedes 公開之 `preConnect` 選項於連線最前(aedes 於 `registerClient` 之前即還原持久化訂閱,其派發函數於訂閱建立時即被取用)對每個 client 包裝 `deliverQoS`、`deliver0`,改以「已派發之計數集合」精確去重:未見過之計數調整 aedes 內建水位使其放行,真正重複者調整水位使其丟棄(其餘處置仍由 aedes 執行);集合視窗 4096(超過 8192 筆時修剪),視窗外者不記錄(寧可重複不遺失);無 `brokerId` 者(保留訊息)與 `deliverQoS` 降級為 QoS0 時之內部再呼叫不重複判定.依賴 aedes 內部欄位 `client.deliverQoS`/`deliver0`/`duplicates`(不存在時不包裝,由下列測試轉紅).
- 未採用:①整個停用去重(重疊訂閱會多送);②序列化 broker 發布流程以維持順序(慢訂閱者之背壓會阻塞全 broker 達 `drainTimeout`;retained 之 `storeRetained` 亦在計數指派之後,僅序列化持久化寫入仍不完整).
- 盤點:Grep `preConnect` 於 `src/`(須 `createBroker` 傳入);Grep `duplicates` 於 `src/`(僅 `protectDedupe` 內).
- 測試:`test/api-broker-order.test.mjs`(測試替身令持久化寫入變慢,以柵欄訊息判定有無遺失,不等時間):05a(QoS1、QoS2 各一:第 1 則延遲 300 ms,兩則皆收到)、05b(QoS1 連發 30 則,延遲依計數 0~160 ms 循環使相互超車,30 則各收到 1 次)、05c(重疊訂閱只送達 1 次)、05d(QoS0 降級給 QoS1 與 QoS0 訂閱者各 1 次)、05e(9000 則經重疊訂閱各 1 次,觸發集合修剪).變異:移除緩解(等同修前)05a-QoS1、05b 紅;停用去重或讓重複放行 05c 紅;拿掉再呼叫保護 05d 紅;修剪條件錯誤 05e 紅.
- 因此 `test/api-proto-key.test.mjs` R-CLIENT-01 等不以「收到之總筆數」或「自己發布之回送」為同步點,逐項等待所斷言之訊息.

## 一之二、程式規則(opt 檢測、服務調用與 console;2026-12-04 新增,ps894)

### R-OPT-01 `WPubsubServer` 之安全相關與寫入目標 opt 給了而無效即拒絕建構

- 規則:opt 一律經 wsemi `getOptReader` 讀(須一般物件、只讀自有屬性、每鍵一次),全部檢測先於任何副作用(`new Level`、`listen`).`port`(監聽埠,`rd.strictInt` `{ use: 'port' }`)、`tokens`(安全:空陣列＝不驗證)、`storage`(持久化寫入目標)用嚴格讀取,給了而無效即同步 `throw`(非一般物件之 opt 亦拒).`tokens` 之元素由 `copyTokens` 逐一驗(非空原始字串;稀疏位置不合),集合 `stTokens` 取檢測當下之副本,`authenticate` 之「是否驗證」(`stTokens.size === 0`)與查詢皆只用此副本,不得讀呼叫端之陣列.**不得**改回「讀不到／型別不對即當成未給」——預設 `[]` 代表全部放行(修前 `tokens: 'abc'`、`['']`、`[undefined]`、`123` 皆全部放行,實測).
- 維持之行為(不得改變):`tokens` 未給、`undefined`、`null`、`[]` 皆允許所有連線;建構時白名單為空者其後呼叫端改寫該陣列亦不影響.
- 2026-12-04 收嚴:建構時非空者其後清空該陣列仍須驗證(修前 `tokens.length = 0` 即全部放行;外審指出,實測屬實).
- 訊息(固定詞彙、不帶值):`invalid opt: must be a readable object`、`invalid opt.tokens: must be an array of non-empty strings`、`invalid opt.tokens[i]: must be a non-empty string`、`invalid opt.tokens: must be a readable array`、`invalid opt.storage: must be a non-empty string`.
- 盤點:Grep `get\(opt` 於 `src/`(須 0);Grep `rd\.strict\(` 於 `src/`(server 2 處:`storage`、`tokens`;client 2 處:`url`、`token`);Grep `rd\.strictInt\(` 於 `src/`(須 2:兩處 `port`);Grep `getOptReader\(` 於 `src/`(須 2:server、client).
- 站點:`src/WPubsubServer.mjs` `copyTokens`、`getOptReader`/`rd.strict` 段、`authenticate`.
- 測試:`test/api-opt.test.mjs` R-OPT-01a(20 種無效 `tokens`)、01b(opt 非一般物件、`tokens` 存取器拋錯)、01c(未給/`undefined`/`null`/`[]` 放行)、01d(白名單)、01e(建構時 `[]` 其後改寫)、01f(建構時非空、其後清空)、02a(`storage`);無效案另斷言不開啟資料庫(攔 `Level.prototype.open`)、不監聽.

### R-OPT-02 全部 opt 鍵之讀法(全集與判定)

| 入口 | 鍵 | 讀法 | 無效時 | 判定 |
|---|---|---|---|---|
| server | `tokens` | `rd.strict`＋`copyTokens` | 拒絕建構 | 安全相關(已套) |
| server | `storage` | `rd.strict`,非空字串 | 拒絕建構 | 寫入目標(已套) |
| server | `port` | `rd.strictInt` `use:'port'` | 拒絕建構 | 決定服務開在何處(主控 2026-12-04 裁示,K3 例外;已套) |
| client | `url` | `rd.strict`＋`chkUrl`(R-OPT-04) | 拒絕建構 | 安全相關:憑證與訊息送往處;改預設會靜默改連 localhost(已套) |
| client | `token` | `rd.strict`,字串(`''` 有效) | 拒絕建構 | 安全相關:憑證(已套) |
| client | `port` | `rd.strictInt` `use:'port'` | 拒絕建構 | 決定憑證送往何處(主控裁示;已套) |
| client | `clientId` | `rd`,非空字串 | 自動產生 | 刻意不套:工作階段識別,不決定連線位置,本套件伺服端亦不以之授權 |
| client | `timeReconnect` | `rd.int` 1~2147483647 | 改 2000 | 刻意不套:只影響重連間隔(超過上限者 Node 以 1 ms 重連,故設上限) |
| server、client | `debug`、`funLog` | `getOptReader` 內建 | 視為未給 | 警告出口,固定詞彙不帶值;server 無寬鬆鍵故無警告 |
| `WPubsubClientComu` | `opt` 整份 | 原樣交給 `WPubsubClient` | 依上 | 不另讀 |
| `WPubsubClientComu` | `serviceName`、`funcs`(位置參數,非 opt) | `isestr`/`isearr` | `'[empty]'`/`[]` | 刻意不套:設計為「允許只當 client 調用」,與驗證無關 |

- 非一般物件之 `opt`(類別實例、原型帶設定、`Map` 等)自 2026-12-04 起於兩建構子一律拒絕(因各有 strict 鍵);修前以 `lodash get` 讀(含繼承屬性).
- worker 版:引數經結構化複製傳入 worker(類別實例變一般物件而被接受、函數如 `funLog` 於主執行緒拋 `DataCloneError`);建構於 worker 內拋出時,主執行緒收 `error` 事件(訊息同上),其後呼叫以同一訊息 reject(實測,試建之 `w-pubsub-client.wk.umd.js`).
- 測試:`test/api-opt.test.mjs` R-OPT-02b(server port 有效值與未給/null)、02c(client 寬鬆鍵之 `opt.debug` 警告、不帶值)、03a(client `url`/`token`)、03b(client opt 非一般物件)、03c(client 有效值與 port 未給/null,以實際 TCP 連線目標驗)、03d(`timeReconnect` 上限)、04a/04b(兩建構子之無效 `port`,15 種)、05a~f(R-OPT-04).
- 變異(30 項皆殺):`tokens`/`storage`/`url`/`token`/兩處 `port` 改寬鬆讀取、拿掉元素檢測或索引、拿掉埠範圍或 `timeReconnect` 上限、改 `timeReconnect` 預設、opt 先展開再讀、白名單判定恆真、是否驗證改讀呼叫端原陣列、檢測前開啟資料庫、`chkUrl` 各檢查逐項拿掉、不改寫 `ssl`/`tls`.

### R-OPT-04 client 之 `opt.url` 須恰為 `<協定>://<主機>`(2026-12-04,ps894b)

- 規則:協定限 `mqtt`、`mqtts`、`tcp`、`ssl`、`tls`、`ws`、`wss`(不分大小寫);主機為名稱(含 Unicode 字母、數字、`.`、`-`、`_`)、IPv4 或 `[IPv6]`;不得帶帳密、埠、路徑(含尾端 `/`)、查詢、錨點、空白.檢查先於任何連線,訊息固定詞彙不回顯 url:`… must use one of the protocols …`、`… must not contain user info (use opt.token)`、`… must be <protocol>://<host> without port, path, query or hash (use opt.port)`.連線字串中 `ssl`/`tls` 改寫為 `mqtts`.
- why(實測,mqtt 5.16.1,本套件以 `${url}:${port}` 組字串):不認得之協定(`ftp`、`http`、`wx`)靜默改明文 `mqtt`;`user:pass@` 覆蓋 `opt.token`;只夾帶埠者被忽略或變形(`ws://h:9001` 路徑成 `/:9001`);尾端 `/`、路徑、`?`、`#` 使 `opt.port` 失效,改連 url 內之埠、無者連 1883(ws 連 80);`?clientId=` 覆蓋 clientId;無 `//` 之 `'localhost'` 連往主機 `"<port>"`.瀏覽器版 mqtt.js 只認 `mqtts`、`wss` 為加密,`ssl://`、`tls://` 退回明文 `ws`(以其 `dist/mqtt.esm.js` 加 `manualConnect` 實測).
- 協定清單依據:mqtt.js 於 Node 註冊 `ws`、`wss`、`mqtt`、`tcp`、`ssl`、`tls`、`mqtts`(`mqtt/build/lib/connect/index.js` `protocols`);小程式用之 `wx`、`ali` 系不收;`+unix` 與 `host:port` 組法不相容,不收.升 mqtt 時須重核此清單與瀏覽器版之安全協定清單.
- 盤點:Grep `protocolsUrl|chkUrl\(url\)` 於 `src/WPubsubClient.mjs`(清單 1 處、呼叫 1 處且在 `rd.strict('url'` 之後、`mqtt.connect` 之前);Grep `urlBroker` 須含 `ssl|tls` 改寫.
- 測試:R-OPT-05a(協定)、05b(帳密;訊息不含帳密)、05c(形式 18 種)、05d(有效寫法連往其主機與 `opt.port`)、05e(7 種協定各以其傳輸方式抵達本機收訊端:`mqtt`/`tcp` 送含 token 之 CONNECT、`mqtts`/`ssl`/`tls`/`wss` 送 TLS 交握、`ws` 送升級請求)、05f(`ssl`/`tls` 交給 mqtt 為 `mqtts`).
- 範圍外:`ws` 路徑(如 `ws://host/mqtt`)不支援(修前路徑會被併上 `:port` 而變形);需要時另以新鍵設計.

### R-COMU-02 `funcs` 為空時不訂閱任何主題

- 規則:`procSubscribe` 以 `Array.isArray` 判是否為陣列(不得用 wsemi `isearr`:空陣列之 `isearr` 為 false,會包成 `[[]]` 而呼叫 `subscribe([])`,印出 `Invalid topic empty_topic_list`).`funcs` 入口之 `isearr` 判定無此問題(`[]`、`['']` 皆得 `[]`),維持.
- 盤點:Grep `Array.isArray` 於 `src/WPubsubClientComu.mjs`(須 1,位於 `procSubscribe`).
- 測試:`test/api-opt.test.mjs` R-COMU-02(`[]`、`['']`、未給、字串;記錄 `MqttClient.prototype.subscribe` 之引數只見探針、server 端只見探針訂閱,仍可調用他人服務).

### R-COMU-03 服務端之 reject 值原樣傳回調用端(`pmConvertResolve` 刻意不套)

- 規則:`procInput` 以 `.then`/`.catch` 組 `{ state: 'success' | 'error', msg }`,**不改用** wsemi `pmConvertResolve`:拒絕值來自使用端之 `procFun`(外部值),該函數會把形似 `{ reason: 'cancelled' }` 者改判 `state: 'cancelled'`、`msg: ''`(其說明亦明載外部值勿以它分類),而調用端 `procOutput` 只認 `success`/`error`,`cancelled` 落入 `invalid state`,`reqServiceFunc` 永不返回.
- 測試:`test/api-opt.test.mjs` R-COMU-03(含 `{ reason: 'cancelled', code: 7 }`、字串、`0`、`null`);直接套 `pmConvertResolve` 之變異此案紅(10 秒防懸置).

### R-LOG-01 console 之輸出不含連線憑證

- 規則:`src/` 之 `console.log` 不得輸出 `opt.token`、含帳密之 `opt.url` 或連線 options.現有站點(判定:皆不輸出,故未套遮罩):`WPubsubClientComu.mjs:106`(subscribe 錯誤,mqtt 之 Error 不帶連線 options)、`:116`、`:288`、`:294`、`:324`(內部處理之錯誤,固定詞彙或含訊息之 `mode`)、`:270`、`:271`(無法辨識之回應 `out`/`state`,屬服務回應內容,非本套件之憑證)、`:210`(回應發布失敗);`WPubsubClient.mjs:334`、`WPubsubServer.mjs:308`(訊息解析錯誤).範圍外:以環境變數 `DEBUG` 開啟第三方 `mqtt`/`mqtt-packet` 之除錯輸出時會含 token(其函式庫行為).`url` 帶帳密者已於建構時拒絕(R-OPT-04).
- 盤點:Grep `^\s*console\.log\(` 於 `src/`(不含 JSDoc 範例與註解),站點須恰為上列 10 處(2026-12-04).
- 測試:`test/api-opt.test.mjs` R-LOG-01(訂閱失敗、無效訊息、連線被拒,輸出皆不含 token).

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
| (既有)事件序列 | server/client 事件之整體序列(`pubsub.test.mjs`)與服務調用(`pubsub_comu.test.mjs`);各含一個「broker 啟動延遲 3500 ms(持久化 setup 注入延遲)」之負載模擬變體,事件序列須不變 | `test/pubsub.test.mjs`、`test/pubsub_comu.test.mjs` |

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

8766-8769 為探測腳本(`./tmp/`)保留,不入測試.

### 改動範圍 → 測試檔

| 改動 | 須跑 |
|---|---|
| `src/WPubsubServer.mjs`(broker、持久化、關閉、驗證) | 全部(`npm test`,約 10 秒) |
| `src/WPubsubClient.mjs`(連線、訂閱、發布) | 全部 |
| `src/WPubsubClientComu.mjs` | `pubsub_comu.test.mjs`、`api-proto-key.test.mjs`、`api-comu.test.mjs`、`api-opt.test.mjs` |
| `test/tools/pubsubTestHelper.mjs`(含 `injectPersistenceDelay`) | 全部 |
| 升級 aedes、aedes-persistence、aedes-persistence-level、mqtt | 全部,另驗 R-ARCH-04 |

### 測試所依之行為(改動時須同步檢查)

- QoS1 為至少一次:client 收到訊息後立即關閉 broker,其 PUBACK 可能尚未被處理,重連後以 DUP 重送;故重啟類測試不斷言總筆數(`api-restart.test.mjs` R-RECONNECT-01).
- 離線補收之測試須等 server 端 `client-out` 後才發布,否則訊息屬即時送達而非離線期間.
- `WPubsubClient` 之 `subscribe`/`unsubscribe`/`publish` 於未上線時等待 `connect` 事件(R-CLIENT-02,事件驅動;2026-12-02 ps814 前為 `wsemi` `waitFun` 每秒輪詢,完成被量化為 1 秒之倍數);connect 前呼叫之完成時刻即 connect 事件之後,不再有 1 秒之餘裕假設.`pubsub.test.mjs`、`pubsub_comu.test.mjs` 刻意於 connect 前呼叫以涵蓋 README 範例之用法.**測試用 `node:test` 之 `mock.timers` 凍結計時器時**:連線(含 mqtt keepalive)須於凍結**之後**才建立,且 `clear()` 在假時鐘仍啟用時呼叫;凍結前已建立之連線,於凍結期間 mqtt 重設 keepalive 時被凍結之 `clearInterval` 清不掉真實計時器,行程於測試結束後被拖住約一個 keepalive 週期(02b 曾因此使單檔 mocha 不退出),見經驗檔.
- **不以固定延時或定時 `clear` 同步**(2026-12-02 ps776):舊 `pubsub*.test.mjs` 以 `setTimeout` 定時 clear(server 6000 ms、client 於 subscribe 完成後 5000 ms),兩者僅差數十毫秒;client 較晚達 2 秒以上時,mqtt 於 server 關閉後自動重連(`timeReconnect` 預設 2000 ms)失敗,每次失敗皆發 `close`(`mqtt/build/lib/client.js:380-384`),序列多一個 `close`.現行寫法:client 完成後才 clear 並等其 `close` 與 server 之 `client-out`,最後才 clear server.
- **事件序列中無保證之先後**(依 MQTT 與 aedes 行為,不得斷言其順序):①同一 client 之 QoS 2 `publish` 完成(PUBCOMP)與收到自己訂閱之訊息(broker 之 PUBREL 觸發);②同一連線連續兩個 SUBSCRIBE 之 server 端 `subscribe` 事件先後(各自經持久化寫入);③連續發布之 QoS1 訊息之送達先後(只保證不遺失,見 R-BROKER-05).有因果保證者(connect → subscribe 結果 → 發布;A 之訂閱經 server 確認後才建 B;請求之回應在發布之後)逐位斷言.
- **「已訂閱」須以 server 之 `subscribe` 事件為閘門**再發布請求(`pubsub_comu.test.mjs` 之 A 先於 B;`api-*` 之 `waitServerSubscribed`),否則請求可能先於訂閱而遺失(持久化 session 於首次訂閱前無離線佇列).
- **測試替身 `injectPersistenceDelay`**(`test/tools/pubsubTestHelper.mjs`):於 aedes-persistence-level 之 async 實作暫時替換 `setup`(broker 啟動變慢)、`outgoingEnqueueCombi`(QoS1/2 發布後之持久化寫入變慢,使較早者被超車)、`incomingDelPacket`(以 `incomingDelHook` 事件閘門扣住特定 client 之 PUBCOMP);回傳 `restore()`,須於 `afterEach`/`finally` 呼叫;aedes 持久化結構改變時明確拋錯而非靜默失效.閘門之屏障計時器(`setTimeout(…,1)`)依 Node 同時長計時器依建立順序觸發之保證,使 `WPubsubClientComu` 之 1 ms 脫勾處理必先執行.

## 三、破壞性變更紀錄

- 2026-11-09:改用 aedes 1.2.0(原 0.51.3;0.x 無安全公告回補,見 `sgud/exp/experience.md`).對外 API 無簽名變更;須 Node.js ≥ 20(UMD 載入 ESM-only 之 aedes 另須 ≥ 20.19 / 22.12);`clear()` 現在亦關閉資料庫;broker 啟動失敗改發 `broker-error`.詳見 `README.md`〈Upgrade notes〉.
- 2026-12-04(1.0.87 之後):`WPubsubServer` 之 `tokens`、`storage` 與 `WPubsubClient`/`WPubsubClientComu` 之 `url`、`token` 給了而無效,以及非一般物件之 `opt`,建構即同步拋錯(原靜默改用預設;`tokens` 原型別不對即全部放行).是否驗證與白名單於建構時定案(原清空陣列即全部放行);兩建構子之 `port` 給了而無效即拒絕(原 `0`／非整數取 8080、`'0x10'` 為 16、`70000` 拋 `ERR_SOCKET_BAD_PORT`);client `url` 須恰為 `<協定>://<主機>` 且協定限 7 種、不得帶帳密/埠/路徑/查詢(R-OPT-04);`timeReconnect` 超過 2147483647 改用預設(原退化為 1 ms 重連);`funcs` 為空不再呼叫 `subscribe([])`.詳見 `README.md`〈Breaking changes〉與 R-OPT-01、R-OPT-02、R-OPT-04.
