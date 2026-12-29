# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.

## aedes 0.x → 1.x 遷移(2026-11-09)

- **為何升**:0.51.x 有未修之安全公告且 0.x 不回補:GHSA-52qw-whmv-87c5(單一封包以 `constructor`/`__proto__` 為 topic 或 clientId 即使 broker 崩潰,1.1.3 修)、GHSA-xxqp-5qx8-gj5q、GHSA-5jvp-3p2v-5qgf、GHSA-p8r9-qf8w-p73r.實測舊版:以 `__proto__` 為 clientId 連線即逾時、以其為 topic 訂閱時連線被關閉(`ErrorWithSubackPacket: Connection closed`)、帶其訂閱之 session 重連時 `MQEmitter.removeListener` 斷言失敗(未捕捉).
- **三件同升**:aedes、aedes-persistence、aedes-persistence-level;`aedes-persistence-level` 預設匯出為 `CallBackPersistence` 雙介面,可直接傳給 aedes 1.x,不必 deep import.
- **`Aedes.createBroker` 為 async**:本套件對外為同步建構,故內部非同步啟動;若等 broker 就緒才 `listen`,同行程先啟動之 client 首次連線會被拒(多一次 close、2 秒重連),既有 2 案之事件序列即不符;改為建構時立即 `listen`、`pauseOnConnect: true`、待 broker 就緒才 `broker.handle(socket)`.aedes 以 `conn.on('readable')`/`conn.read()` 讀取,與暫停之 socket 相容(實測).
- **`broker.close()` 不關資料庫**(aedes 1.x),須自行 `db.close()`;否則同行程以同 storage 重啟時,第二個 `Level` 開啟失敗,`CallBackPersistence` 發未處理之 `error` 事件使行程崩潰(舊版 `clear()` 亦未關庫,同病).
- **`aedes` 為 ESM-only、Node ≥ 20**:`rollupFiles` 轉出之 UMD 以 `require('aedes')` 取得命名空間後用 `.Aedes`,Node 24 實測可載入(依賴 `require(esm)`,即 Node ≥ 20.19 / 22.12).
- **`aedes-server-factory` 本套件從未使用**(`net.createServer(broker.handle)` 為 aedes 1.x 文件之 TCP 作法);勿因其名稱而以為須隨 aedes 升級.
- **新預設**:`drainTimeout` 60000(原 0)、`maxInflightInbound` 1000、`maxClientsIdLength` 23(僅 MQTT 3.1 協定,本套件 client 為 3.1.1,不受限).
- **舊 storage 相容**:舊版(aedes 0.51 + level 9.1.2)寫入之 LevelDB 可由新版開啟,訂閱關係與離線 QoS1 訊息保留.

## mqtt 5.16 之行為(實測)

- 本套件 client 未讀 CONNACK 寫回 options,無須調整.
- token 錯誤:`error`『Connection refused: Bad username or password』後 `close`,**不自動重連**(連續等待 3 秒無 `reconnect`).
- 重連後 session 存在(同 storage)則不重送 subscribe;全新 storage(sessionPresent 為 false)則 client 自動重新訂閱(server 端可見 `subscribe` 事件).
- `subscribe([])` 於 5.13.3 與 5.16.1 皆回 `Invalid topic empty_topic_list`(見 state.md 已知缺口).

## 高負載下偶發紅燈之查證(2026-12-02,全庫連動跟跑 13 passing/3 failing,單獨重跑與其後 4 輪皆綠)

三案之分類與根因(逐案以注入延遲之測試替身決定性重現,舊測試於注入下得同樣失敗訊息):

1. **`pubsub`、`pubsub_comu` 多一個 `close`——測試缺陷(固定計時器同步)**:舊測試 server 於 6000 ms `clear`、client 於 subscribe 完成後 5000 ms `clear`;client 之 `subscribe` 於 connect 前呼叫,被 `waitFun` 輪詢量化為 1 秒之倍數(實測 connect 72 ms、subscribe 1056 ms 才完成),故兩者 clear 僅差數十毫秒(實測 6008 ms 對 6071 ms).負載下 client 連線延後達 2 秒以上(注入持久化 setup 延遲 3500 ms 即重現),server 先關閉後 mqtt 於 `reconnectPeriod`(預設 2000 ms)自動重連,連線被拒(`ECONNREFUSED`)再發一次 `close`(mqtt 每次 stream 關閉皆發 `close`,`mqtt/build/lib/client.js:380-384`)——**產品未重複發出 `close`**.修法:事件同步(client 完成後才 clear 並等其 `close` 與 server 之 `client-out`,最後才 clear server).
2. **`R-CLIENT-01` 只收到 16/18 則——broker 層缺陷(第三方 aedes 1.2.0,已於套件內緩解)**:QoS1 發布者收到 PUBACK 時 broker 尚未開始發布(`aedes/lib/handlers/publish.js:92-96`);`brokerCounter` 於 `broker.publish` 起點指派,其後經 LevelDB 持久化寫入才派發;派發時以最高水位計數去重(`aedes/lib/client.js:447-459`),計數小於已派發者即靜默丟棄.連續發布之前一則寫入較慢被後一則超車即遺失(注入 300 ms:送 2 則只收到第 2 則);QoS2 不受影響(PUBREC 在 `broker.publish` 之後).缺的 2 則正是該測試自己發布之 output 訊息之回送(其後之 input 先派發).**因果驗證**:套件內緩解後,連舊同步點(收滿 18 則)在注入延遲下亦轉綠.修法:`WPubsubServer` 以 `preConnect` 包裝派發函數改為精確去重(R-BROKER-05);測試亦不再以總筆數或回送為同步點.過程中另評估並放棄:整個停用去重(重疊訂閱多送)、序列化發布流程(慢訂閱者背壓阻塞全 broker;retained 之 `storeRetained` 在計數指派之後,僅序列化持久化寫入不完整);`restoreSubs` 先於 `registerClient`,故掛在 `client` 事件過晚,須經 `preConnect`.
3. **額外發現之產品缺陷(R-COMU-01)**:`reqServiceFunc` 等 `publish` 完成才登記等待者,回應先到即被丟棄而懸置;PUBCOMP 延後 500 ms 即重現(13 ms → 5 秒仍無結果).已修(發布前登記).

可重用之作法:

- **以測試替身注入持久化延遲**取代加壓:`test/tools/pubsubTestHelper.mjs` 之 `injectPersistenceDelay`(`setup`、`outgoingEnqueueCombi` 含依訊息決定延遲之 `enqueueDelayFn`、`incomingDelPacket`),比 CPU 加壓更能決定性重現,且單次 < 10 秒.本機 8 核下以 2 行程 CPU 壓力加事件迴圈阻塞,舊測試亦未紅(全庫連動之多套件並行使連線延後 2 秒以上才現形),故重現靠注入而非加壓.
- **事件閘門 + 屏障計時器**使「回應先到、發布確認後到」決定性發生:扣住請求端之 PUBCOMP 直到回應已送達,再排一個與被測碼同為 1 ms 之計時器作屏障(Node 同時長計時器依建立順序觸發).僅閘門而無屏障時,修前碼亦綠(PUBCOMP 在 `reqServiceFunc` 之 1 ms 脫勾處理前即回).
- **柵欄訊息**判定「有無遺失」而不等時間:server 對兩則之 `publish` 事件皆已發出後(派發嘗試先於該事件),再發一則柵欄訊息並等其送達;同一連線依序,先前已派發者必已先到.
- **修前鏡像**:`git archive HEAD src test | tar -x -C <相對路徑>`(Git Bash 之 `tar -C` 不可帶磁碟機代號),放在專案 `tmp/` 內,裸名匯入向上解析至本套件 `node_modules`,不建目錄連結;以同一負載跑修前鏡像與現行測試比對.
- 事件序列中 MQTT 與 aedes 不保證之先後(QoS2 發布完成 vs 收到自己之訊息;同連線兩個 SUBSCRIBE 之 server 事件)不得逐位斷言,見規則帳本.
- 變異驗證中 `mocha` 不會把非 mocha 錯誤之 `unhandledRejection` 轉為失敗(「移除 `pmm.catch`」之變異曾存活),須測試內自行收集並斷言.
- 真實負載對照(2 行程低於標準優先權之 CPU 壓力加每 1000 ms 阻塞 400 ms,及重度每 3000 ms 阻塞 1500 ms):修前鏡像 5/5 全綠(未能重現),僅注入延遲可重現.

## 事件驅動等待上線之改寫與其測試(2026-12-02 ps814)

- **設計取捨**:等待者掛**內部**事件 `__online__`(`ev.on`/`ev.off`,不用對外之 `connect`)並於 `client.on('connect')` 先喚醒、再 `emit('connect')`.理由:①使用者 `removeAllListeners('connect')` 不會使等待者懸置;②對外 `connect` 監聽器於同步拋錯時,eventemitter3 之 `emit` 外拋並中止其後之監聽器,等待者若排在其後即不被喚醒(修前之 `online` 旗標輪詢不受此影響,故須保留此性質);③測試可由 `listenerCount('__online__')` 直接觀察「等待中之呼叫數」與洩漏.`ev` 為 eventemitter3,`emit` 迭代時監聽器自我移除安全(`removeListener` 建新陣列).worker 版僅轉發 `toolg/gDistRollup.mjs` 之 `evNames` 所列事件,內部事件不外洩.
- **逾時語意以單一計時器還原**:`waitFun` 預設 attemptNum 200、週期 1000 ms,第 201 個週期仍未成立才 reject 字串 `'exceeded attemptNum'`,即 201000 ms;新實作一個 `setTimeout(201000)`.逾時處不需再查 `online`(等待者只存在於 offline 期間,任何上線已喚醒並清除計時器,該分支不可達,已刪).`clear()` 後仍在等待者與修前相同,等到逾時才 reject,計時器仍拖住行程至多 201 秒(修前之 `setInterval` 亦然)——**此項已於 2026-12-17(ps1300)改為 `clear()` 即 reject 並清計時器,見 R-CLIENT-10 與本檔末節**.
- **以假時鐘證明「不依賴輪詢週期」比量測毫秒穩**:呼叫前以 `mock.timers.enable({ apis: ['setInterval'] })` 凍結(不 tick),修前之 `waitFun` 永不完成(10 秒防懸置逾時而紅),修後於 connect 後即完成;與負載無關.逾時語意則同時凍結 `setTimeout` 與 `setInterval`,逐 1000 ms 推進並 `await setImmediate`(不被凍結)排空微任務,**新舊實作同一案皆綠**(修前亦綠即「語意不變」之證據,見規則帳本 02e、02f).白箱斷言(`listenerCount`)與黑箱斷言(完成與否)分案,修前才能對黑箱案保持綠.
- **`mock.timers` 之陷阱**:①凍結窗內 mqtt 重設 keepalive 時,被凍結之 `clearInterval` 清不掉**凍結前已建立**之真實計時器,行程於測試結束後被拖住(單檔 mocha 不退出,`quiet-run` 逾時 300 秒才結束);已 online 之案須先凍結再建 client,並於假時鐘仍啟用時 `clear()`.以 `node --import <腳本>` 於數秒後印 `process.getActiveResourcesInfo()` 與 `process._getActiveHandles()` 可定位(mocha 之 `--import` 於 Windows 路徑會 `ERR_UNSUPPORTED_ESM_URL_SCHEME`,改 `node --import ./x.mjs node_modules/mocha/bin/mocha.js …`).②`mock.timers.reset()` 放 `afterEach`,失敗時亦還原.③mocha 於載入時保存原始計時器,不受凍結影響.
- **逾時計時器洩漏之觀察**:測試內暫時包覆 `globalThis.setTimeout`/`clearTimeout`(延遲 ≥ 100000 ms 者記錄),完成後斷言每個等待上限之計時器皆已被清除(`finally` 還原);變異「喚醒後不清計時器」僅此案抓得到.
- **以實跑對照修前之時刻**(一次性探測腳本,未入庫:建 client 不等 connect 即呼叫,記 connect 與完成時刻;修前之鏡像以 `git archive` 或改前副本取得):修前 connect 後 993~1015 ms,修後 1~5 ms.

## opt 檢測收嚴(2026-12-04 ps894)

- **「改用預設」之失效方向決定要不要嚴格**:預設值代表「全部放行」(`tokens: []`)或「連到別處」(`url: 'mqtt://localhost'`)時,把型別不對當成未給即是安全缺陷;修前 `isearr` 對字串、`['']`、`[undefined]` 皆回 false,於是落到 `[]` 而全部放行.實測以「未帶 token 之 client 能否連上」為判準,不以讀碼推論.
- **改讀法時,既有「換成新陣列」是隱性行為**:舊碼 `if (!isearr(tokens)) tokens = []` 使 `[]` 也被換成新陣列,呼叫端事後改寫不影響放行;改為沿用呼叫端參照後,`[]` 再 `push` 變成全部拒絕.以「建構後改寫傳入之陣列」之探測才抓到(測試全綠時看不出).
- **`getOptReader` 對非一般物件之 opt**:一般之鍵視為未給,`rd.strict` 之鍵拒絕.原用 `lodash get` 讀者(含繼承屬性、類別實例),改用後若沒有任何 strict 鍵,類別實例設定會被靜默忽略——判定各鍵嚴格與否時一併考慮此點.
- **wsemi `pmConvertResolve` 不是通用的 then/catch 收斂**:拒絕值形似 `{ reason: 'cancelled' }` 者改判 `cancelled` 並丟掉原值;拒絕值來自使用端之 `procFun` 時不可套(調用端只認 `success`/`error`,會懸置).盤查建議「直接改用」之項目仍須逐一讀該函數之說明並以變異證明.
- **wsemi `isearr` 不等於「是否陣列」**:空陣列回 false;判「是否陣列」用 `Array.isArray`.
- **測連線目標**:`mqtt.connect` 為不可設定之 getter,無法替換;改攔 `net.createConnection`(mqtt 之 TCP 串流經它建立),記錄目標後改連 `listen(0)` 取得之無人監聽埠.測「無效即拒絕」時以替換 `net.Server.prototype.listen` 避免修前版真的占用埠.

- **「檢查之值即使用之值」要含「是否啟用」之判定**:本輪初版只把查詢集合取副本,`authenticate` 之「白名單為空」仍讀呼叫端陣列,清空即全部放行;為保 `[]` 行為又加了權宜寫法,外審指出後改為全部只讀副本,兩處行為都對、碼更短.
- **斷言「拒絕前沒有副作用」不能只看目錄是否存在**:LevelDB 之開啟以微任務排入,拋錯當下目錄尚未建立,把 `new Level` 移到檢測前之錯誤仍可能綠;改攔 `Level.prototype.open`,等一輪事件迴圈後斷言呼叫 0 次.
- **worker 版之 opt 經結構化複製**:類別實例到 worker 內是一般物件(檢測因此放行)、函數(`funLog`)於主執行緒拋 `DataCloneError`;opt 檢測之說明須分開寫.

## `url`、`port` 嚴格判定(2026-12-04 ps894b)

- **以字串組連線位址(`${url}:${port}`)等於讓 `url` 能改掉 `port`**:尾端 `/`、路徑、`?`、`#` 都使 `:port` 落到路徑或查詢內,`opt.port` 失效而連預設埠;`?clientId=` 被 mqtt 讀走覆蓋 clientId;沒寫 `//` 之 `'localhost'` 連往主機 `"<port>"`.判定可接受之形式前,先攔 `MqttClient.prototype.connect` 把各種寫法實際得到之 `options`(協定、主機、埠、帳密、路徑、clientId)印出來,不靠讀碼推論.
- **第三方函式庫之瀏覽器版行為與 Node 不同**:mqtt.js 瀏覽器版對不認得之協定退回 WebSocket,只有 `mqtts`、`wss` 保持加密(`ssl`、`tls` 變明文 `ws`).查法:在 Node 設假 `window`/`document` 後載入其 `dist/mqtt.esm.js`,以 `manualConnect: true` 看 `options.protocol`,不連線.
- **「支援哪些協定」以收訊端驗**:`listen(0)` 之原始 TCP 收訊端只看第一段資料即可分辨 MQTT CONNECT(`0x10`)、TLS 交握(`0x16`)、WebSocket 升級(`GET `),不需憑證與完整伺服器.

## 測試撰寫經驗

- **舊版驗證法**:`git archive HEAD src package.json` 解到 `./tmp/<夾>/`,於該夾 `npm i --omit=dev` 並釘舊版(`aedes-persistence-level@9.1.2 aedes-persistence@10.2.2 --save-exact`),把新測試與 `test/tools` 複製進去,用本套件之 mocha 直接跑該夾之測試檔,即得「修前」結果(不需 stash/checkout).舊版案例有逾時掛起,須給 `quiet-run --timeout`.
- **QoS1 重送**:收到訊息後立即關閉 broker,PUBACK 可能未被處理,重連後 DUP 重送(probe:無等待 3/3 重送、等 300 ms 後 2/2 不重送);重啟類測試勿斷言總筆數.
- **離線補收**:須等 server `client-out` 後才發布;新 client 以同 clientId、不呼叫 subscribe 即可補收.
- **先查後等**:server 事件已發生之競態以「先查 `startServer` 紀錄之 events,無才掛 `waitEvent`」解(查與掛之間無 await 即不漏),見 `waitServerSubscribed`.
- (2026-12-02 ps814 已改)`WPubsubClient` 原以 `waitFun`(週期 1 秒)等待 online,離線時呼叫 `publish`/`subscribe`/`unsubscribe` 被量化為 1 秒之倍數;現為事件驅動(R-CLIENT-02),connect 前呼叫即在 connect 事件後 1~5 ms 完成(實測修前 connect 後 993~1015 ms、修後 1~5 ms).測試不必再為避開輪詢而等 `connect` 才呼叫.
- LevelDB 於 Windows 之資料夾刪除須先 `db.close()`;`fs.rmSync` 加 `maxRetries`.

## 服務調用之編碼、逾時與清理(2026-12-05 ds901w)

- **wsemi 計時器之 `onTrace` 契約是單一事件物件**:`pmTimeout` 經 `getTrace` 呼叫 `onTrace({ type, ms })`,不是 `(type, info)`.要同時記錄「是否逾時」與轉交使用者時,包裝函數須收一個事件物件並交還使用端回調之回傳值(`trace(e){ if(e.type==='timeout') bTimeout=true; return onTrace(e) }`,理由見下節);寫成 `(type,info)` 會使 `bTimeout` 永不為真、使用者收不到事件,且會把 pmTimeout 之 Error 原樣傳出而非固定字串.
- **resolve 一個 Promise 會採用其狀態**:測試中以 `new Promise((resolve)=>{ received=resolve })` 等服務端收到請求時,`received(pm)` 會讓外層 promise 一直等到 `pm` settle(看起來像服務端沒收到);要傳值就用包裝物件或無參 `resolve()`.
- **凍結 `setTimeout` 會連服務端之脫勾一起凍結**:`WPubsubClientComu` 之 message 處理以 `setTimeout(...,1)` 脫勾,若在假時鐘下呼叫有服務端之往返,服務端不會處理而請求懸置.測「請求端逾時」用無人服務之 topic(或把真實時鐘之往返與假時鐘之逾時分兩段),不要在有服務端往返時凍結 `setTimeout`.
- **修前紅不一定要切 git**:把目前 `src` 快照到 `tmp`,以先前之 pre 副本覆蓋 `src` 跑修前測試,跑完再以 post 快照還原;快照要在最後一次 lint 修正後重新取,否則會還原掉修正.
- **遮罩不必自行解析網址**:`maskDiagErr` 之 `getCtx`(cred 預設 true)已內建網址帳密、憑證鍵值對與 Bearer 樣式;`getDiagSecrets({ values:[token] })` 只需帶 broker token,Error 訊息內之 `mongodb://u:pw@h/db` 與 `cause` 即會遮.

## 服務調用之編碼審計(2026-12-05 sn901a)

- **不要以「遞迴到堆疊溢位」當循環偵測**:replacer 每次回傳新物件時,`JSON.stringify` 偵測不到指回祖先之循環;原以 `RangeError` 接住退回,但溢位若落在 `maskDiagErr` 內部會被它的 `catch` 吞掉而「成功」送出巢狀垃圾,同一測試換前面多幾案就從綠轉紅(舊寫法於 sn901a 之測試檔 10 跑 10 紅,於原 35 案之檔全綠).改為同一來源回同一轉換結果,讓 `JSON.stringify` 自己判循環.
- **`JSON.stringify` 先套 `toJSON` 才呼叫 replacer**:以 replacer 對某類值(如 Error)做處理時,replacer 收到的是 `toJSON` 之結果,帶 `toJSON` 之 Error(AxiosError 即是)整個繞過;要以 `function(k, x)` 之 `this[k]` 取原值判定.凡「任意深度之某類值」之規則,測試資料須含自定義 `toJSON` 者.
- **包裝使用端回調時要交還其回傳值**:wsemi `getTrace` 只對「它呼叫的函數」之回傳值掛 `catch`;包裝函數丟掉回傳值,使用端 async 回調之 rejection 即成未處理(Node 預設結束行程).回調類功能一律測「回傳 rejection」之案.
- **console 之固定詞彙不得夾線上值**:`procInput` 之外層 `func` 是線上傳入者,`core` 內同名變數才是本地值;寫記錄前看清楚該名稱來自哪一層.
- **判定「是不是 Error」不用鴨子型別**:lodash `isError` 把任何具字串 `name`、`message` 之非一般物件當 Error,使成功值內之類別實例被遮罩改寫;本套件改用 `instanceof Error` 加內部標籤(跨 realm 之 Error 只能靠標籤).換判定前先確認遮罩副本仍通過新判定.
- **只讀自有屬性之遮罩看不到原型存取器**:`DOMException` 之 `name`、`message` 是原型存取器,`maskDiagErr` 回原物件;凡「先遮罩、再以存取器取欄位」之寫法,須以這類值實測.(wsemi 1.9.108 起改讀原型存取器,新行為見下〈相依升版使計次型測試失真〉.)
- **背景變異批次被中止時要回驗原始碼**:批次以「改檔→跑→還原」進行,行程被停掉即停在改過之狀態(本輪實例:`clear()` 內多一行 `break`);停掉後與快照逐位比對.
- **盤點指令寫完須實跑**:以訊息字串計數時,JSDoc 與註解也會命中,盤點樣式要寫成只命中程式行(如含 `Promise.reject(`).
- **清理類邏輯可用行為觀察**:`kpPm` 是閉包不可見,但「了結後同 `id` 之無效回應走無等待者路徑(記錄 `invalid mode`)」可證已清除.
- **多位元組與逐一邊界**:以位元組為單位之上限,只用 ASCII 之測試分不出「位元組」與「字元數」.

## 機械變異存活者之處置(2026-12-06 wp958,主控 mutcheck 試行)

- **互為備援之兩條登記,以「內部工作量」觀察**:`toWire` 之 `seen.set(e, r)`、`seen.set(m, r)` 單獨拿掉,結果文字完全不變(只是多轉換一次),前次判為等價;兩條皆拿掉才見結果隨堆疊深度而異.改以 Error 子類別原型上之 `name` 存取器計「轉換次數」(本套件每轉換一個 Error 讀一次、wsemi 遮罩不讀),各案互相比較(不釘絕對值)即可決定性地殺掉各自單獨拿掉之變異.(此計法自 wsemi 1.9.108 起失效,見〈相依升版使計次型測試失真〉.)
- **兩條登記要各有走得到之路徑**:實測 05l 初版只含拒絕值路徑之自指與互指案(拒絕值頂層先整份 `maskDiagErr`,`toWire` 收到的已是遮罩副本),`seen.set(m, r)` 單獨拿掉之變異仍存活;加上**成功值內**之自指與互指案(未經頂層遮罩,message 含 token 使遮罩副本與原值不同一,以原值查與以副本查才是兩條路徑)後轉紅.測試資料須讓遮罩真的發生.
- **兩處 `throw` 不一定互為備援**:`procInput` 與 `procOutput` 各一處 `invalid mode`,先列各自獨有之情境再判:有等待者時 `procOutput` 只 reject 不 throw,故「提供該 topic 之服務端 + 有等待者」只有 `procInput` 那處會記錄(自己調用自己時以 raw 回送 mode 無效之訊息即可重現);「僅調用端 + 無等待者」只有 `procOutput` 那處.測 `invalid func` 之 `procOutput` 路徑要用 raw 扮演服務端,否則服務端之 `procInput` 同樣記錄而混淆.
- **`get(obj, key, default)` 之預設只在值為 `undefined` 時使用**:預設值被改成別的字串之變異,先查預設值流向.`state` 之預設只與 `'success'`／`'error'` 比較,任何其他字串等價(改為 `'success'` 之對照變異轉紅,證明測試有鑑別力);`token` 預設改 `'x'` 等價,因 wsemi `getDiagSecrets` 之 `values` 進 `reject` 清單最短 4 字元,而 `maskDiagErr` 只用 `reject` 清單(3000 筆隨機 Error 逐位相同,對照 `'xxxx'` 有 1990 筆不同).`kpTopic` 之預設只在 `funcs` 含 `undefined` 項(誤用)時可達.
- **哨兵取代「預設值被用到」**:預設值之引數是急切求值,不能直接在預設處放哨兵(每次呼叫都觸發);改為 `get(o, k, undefined) === undefined ? (哨兵, 預設) : get(o, k, 預設)`.哨兵須有對照(同機制放在必經之處,命中數 > 0)證明記錄管道有效.
- **「timeout 為 0 之不逾時」須觀察期間無逾時,不只看無計時器事件**:只斷言 `timeout:0` 無 `start` 事件殺不掉 `timeout > 1`(0 與 1 之邊界);要加 `timeout:1` 之案(計時器以 1 ms 啟動、固定字串 reject),以及 `timeout:0` 時服務端扣住回應期間讓出數輪事件迴圈與一段觀察窗仍未了結.
- **移除「防禦碼」要先證明其保護對象不存在,並以植入派生 Promise 之變異驗測試有鑑別力**:`pmm.catch(() => {})` 之註解所稱之 `await pmm` 已不存在,`pmm` 之處理者皆於同一次同步執行內掛上;移除後全套綠,並以 `pmm.then(() => {})` 為對照變異使測試轉紅.舊經驗(上列「`pmm.catch` 之變異曾存活」)之成因即其為冗餘,非測試缺口.
- **`--rerun` 前先看 WARN**:`--rerun` 以「檔|行|列|運算子|取代文」對應前次之變異,前次 `:123` 之變異(原片段 `''` → 取代文 `'x'`)與本輪產生者(`'\'\''` → `''`,實為同一位置:`rd(…)` 最後一個字面量引數,即預設值**描述**字串而非預設值)對不上,印「前次之 1 筆變異於現行之 src 已不存在」並略過,快驗因而少一筆;全範圍重跑才補回.看 `rd(key, def, check, desc, defDesc)` 類呼叫之存活者,先分清被變異的是哪個引數.

## 相依升版使計次型測試失真(2026-12-08 ps1208,wsemi 1.9.108)

- **屬性存取器之讀取次數量到的是所有讀者,不是本套件做了幾次**:wsemi 1.9.108 之 `maskDiagErr` 改讀原型存取器,且遮罩副本把 `name` 定義為自有屬性,本套件讀副本時不再觸發存取器——本套件之讀取歸零,計到的全是相依之讀取.相對比較之斷言多數照綠,只一條轉紅.紅燈只指出「數字變了」,先依呼叫端量組成(誰讀、幾次)再改.
- **計次只計自己的呼叫,斷言取確切清單**:以替身加呼叫端篩選(`Error.captureStackTrace`)記錄本套件對各 Error 之處理,逐一列出對象.舊案以相對上限比較,「每個 Error 轉換兩次」之變異兩邊等量膨脹而存活.
- **「不靠遞迴到堆疊溢位」要直接觀察所拋錯誤之類型**:`toWire` 每次回淺拷貝時,循環遞迴到溢位(`RangeError`)後走同一退路,結果與轉換次數皆不變;案名雖寫了此性質,舊案並未量到.
- **相依升版轉紅時,另查本套件行為是否改變**:同一版使訊息含憑證之 `DOMException` 整個值傳不過去(副本之 `code` 讀取拋 `TypeError`),全套無任何案涵蓋,只有逐型實送才看得到.
- **同套件之鏡像根對照兩版相依**:鏡像放 `./tmp` 下,只在鏡像之 `node_modules` 放舊版相依(`npm pack`),其餘向上解析到本套件;每次印出實際解析到之版本.

## 事件監聽器隔離與其測試(2026-12-09 pb1209)

- **「監聽器拋錯不結束行程」只能在子行程驗**:mocha 自行攔 `uncaughtException`(歸給當前案例),行程內無法分辨「套件擋下」與「行程本來會死」.子行程以 Node 預設行為跑一情境、印一行結果;另跑一組「使用端有全域攔截」,才看得到只在行程沒死時浮現之後果(連線停在暫停狀態、`clear()` reject).
- **aedes 1.2.0 之 broker `error` 事件只在 QoS>0 之發布遇 `subscriptionsByTopic` 失敗時發出**,該則不回確認:觸發此站須以原始 socket 送 QoS1 PUBLISH,用 mqtt client 會卡在重送.
- **「第二台 server 啟動失敗」須先讓第一台完成一次連線**:LevelDB 之開啟為非同步,第一台發 `server-listen` 時鎖未必已取得,第二台可能先搶到,偶發第一台起不來.
- **`mqtt.js` 之 `end` 事件由 `clear()` 觸發**:輔助函數若已掛 `error` 收集器,「無 `error` 監聽者走診斷出口」之案要另建裸用戶端.
- **`evEmit` 回覆型之 `funSettle` 對已回覆之 pm 是空操作**:監聽器「先回覆再拋錯」由「拋出值覆蓋」變成「先前回覆勝出」,屬行為改變,要寫進 README.
- **相依之遮罩有「不檢查只在原型存取器上之欄位」類限制時,要經真實 RPC 路徑逐型實送**才知道哪些值會原樣出去(本套件 replacer 對巢狀 Error 另行遮罩,故只有字串與非 Error 值受影響).

## 服務調用之 topic 分離與 session(2026-12-11 ps927b,第一期)

- **`server-listen` 不代表 broker 已建立**:`server.listen` 於建構時即執行,`Aedes.createBroker` 為 async 而晚完成;測試於 `server-listen` 後即讀 broker(`clients`、持久化)時偶發取不到(修前鏡像之 `before` 即以「須取得 broker 與持久化之實例」失敗).`captureBroker()` 另給 `ready()` 等 `createBroker` 回傳後才取用.修前紅之第一次失敗若在 `before`,先查是否測試本身之競態,再判斷修前紅.
- **mqtt.js 之 connack 由 `connect` 事件之第一個引數取得**(`sessionPresent`);其內部 connect 處理先於使用端監聽器,`clean || !sessionPresent` 時自動重新訂閱已知之 topic,故 clean session 之收件 topic 於重連後仍在,不必自行重訂.
- **`clean: true` 之重連使斷線前之等待者永遠等不到**:回應於斷線期間送達 broker 而無 session 可排;判定改依 connack 之 `sessionPresent`(而非「有無 clientId」),故固定 id 而 broker 遺失 session 者同樣了結.斷線時只記「曾上線後之第一次 `close`」之等待者,重連失敗之多次 `close` 不覆寫.
- **收件 topic 延到首次調用才訂閱**:只提供服務者之訂閱維持只有請求 topic(既有 `R-COMU-02`、`pubsub_comu.test.mjs` 之訂閱序列因此不必大改);首次調用須等 SUBACK 再發布,否則回應可能先於訂閱生效而遺失.訂閱 Promise 失敗時以「仍是同一個 Promise 才清除」避免清掉之後之重試.
- **協定改動之測試盤點以「raw 用戶端扮演一端」之案為主**:凡以 raw 用戶端發回應或請求者(`api-comu-rpc` 之 05j、06j、06n、06p、07b~j,`api-proto-key` 之 R-CLIENT-01,`api-comu` 之 PUBCOMP 閘門)皆編碼了舊協定;先 Grep `mode: 'output'`、`mode: 'input'`、`subscribe(` 於測試目錄列出,逐案判定改寫或維持.閘門之判定式改為不依 topic(以 `mode` 與 `func` 判)即與協定無關.
- **`server-listen` 之引數新增欄位時,既有事件序列之逐位斷言要正規化**:`address` 隨機器之 IPv4／IPv6 而異,序列測試只取 `port`,`address` 另於專屬案驗.
- **碰撞分析要找反例而不只看前綴**:`clientId` 可含 `:`,若不保留 `wpubsub/` 前綴,`serviceName` `wpubsub/res/X` 加 `func` `f` 之請求 topic 即等於 `clientId` `X:f` 之收件 topic;保留前綴後請求 topic 不可能以 `wpubsub/` 開頭.
- **兩處 `invalid mode` 之分工隨分派改變**:修前每則訊息同時交 `procInput` 與 `procOutput`(上節〈機械變異存活者之處置〉第 3 點之前提);改為依 topic 分派後,兩處各管請求 topic 與收件 topic,07j 改為同一則訊息分別送兩種 topic.
- **mqtt.js 之 SUBACK 拒絕(128)不帶 `code`**:mqtt 5.17.0 之 ack 處理先建帶 `code = 128` 之錯誤,其後於 client 端改包為 `ErrorWithSubackPacket(message, packet)`,`code` 遺失;斷言改看 `err.packet.granted` 含 128(訊息為 `Subscribe error: Unspecified error`).以 broker 之 `authorizeSubscribe` 回 `cb(null, null)` 即可造出 128(T-SESS-06).首版以 `err.code` 斷言而紅一次.
- **aedes 之 `sessionPresent` 只看「有無已存之訂閱」**:aedes 1.2.0 之 connect 流程以 `subscriptionsByClient` 取訂閱,有則 `sessionPresent` 為真;固定 id 而 broker 已無其訂閱者重連時即為 false.測試要造「固定 id 而 broker 遺失 session」:以 `captureBroker` 關閘扣住重連、`cleanSubscriptions({ id })` 清其訂閱後再開閘(T-SESS-07).
- **外審指出之缺口先寫成 `--custom` 變異再補案**:把「應被抓而未抓」之改法寫成 mutcheck 之 custom 變異(錨點取原始碼片段),補案後以 `--custom` 跑,確認新案確實殺之;避免補了案卻沒有鑑別力.
- **查檔案行尾以 node 計 `\r\n` 數**:Git Bash 之 `grep -c $'\r$'` 對部分檔之結果不可靠(本輪誤判一次);以 node 讀檔計 `\r\n` 與 `\n` 數,或 `git ls-files --eol` 為準.本套件 README.md、src/WPubsubClient.mjs、src/WPubsubServer.mjs、srv.mjs 為 CRLF,其餘 src、test、sgud 為 LF.
- **超過 65535 位元組之 topic 交給 mqtt.js 之 `subscribe` 會使行程結束,不是只 reject**:mqtt 5.17.0 之 `subscribe` 先把等待 SUBACK 之 Promise 登記於 `outgoing`,再 `_sendPacket`;封包無法編碼時後者同步拋 `TypeError`(呼叫端得此錯誤),但已登記之 Promise 不在其 `.catch` 範圍內,斷線時被以 `Connection closed` 拒絕而無人處理,行程以 exit 1 結束.故凡「組出之 topic」(含 `wpubsub/res/<clientId>`)皆須於交給 mqtt.js 前以 `chkTopicPub` 擋下(R-COMU-08).外審只說「會超過上限」,初評時以讀碼推論後果為「reject、不回覆」而判低,實跑探測才見行程結束——判嚴重度前先以最小探測實跑,不以讀碼推論.

## 超長字串欄位與長度上限(2026-12-12 ps1082)

- **超長字串欄位之症狀分兩段,只看呼叫結果會低估**:mqtt-packet 9.0.2 之 `writeString` 對超過 65535 之長度,於固定標頭與 messageId 已寫出後才拋錯——呼叫端看到的是一個原生 `TypeError`(像是「已妥善 reject」),但連線已停在半個封包,其後之呼叫與 `clear()` 懸置,斷線時(含 broker 之 keep-alive 逾時,約 90 秒,使用端什麼都不做也會到)內部 Promise 未處理而行程結束.探測腳本須在該呼叫之後再做一次一般操作、再關連線,並以子行程看離開碼.
- **同一機制不限 topic**:本輪實測 `clientId`、`token`(CONNECT 之密碼欄)超長亦使行程結束;限長要逐欄查,不只查被回報之欄.
- **限長放在入口後,下游之同一檢查成為不可達**:`clientId` 於建構限 65523 後,`reqServiceFunc` 之收件 topic 檢查與 `replyTo` 之 `chkTopicPub` 皆不可能成立,留著只會在機械變異時存活;一併移除並把判定收在 `chkByteLen` 一處.
- **「行程不再崩潰」只能在子行程驗**(mocha 自行攔 `uncaughtException`):子行程不掛任何全域攔截,印一行 `RESULT <json>` 並以離開碼斷言;子行程只綁 127.0.0.1 之埠由 `listen(0)` 取.
- **陣列與物件引數於「檢查後、等待上線、才送出」之間可被呼叫端改寫**:檢查與送出須取同一份呼叫當下之副本,否則檢查形同虛設;測試以「呼叫後立刻 push 超長項、之後才啟動 broker」驗.`subscribe` 與 `unsubscribe` 各自傳送,兩者都要驗(只驗 `subscribe` 時把 `unsubscribe` 改送原引數仍全綠).
- **文件列公開函數接受之引數形式,須逐函數核對第三方碼或實測,不能由同類函數類推**:mqtt.js 之 `subscribe` 收 `{ 主題: { qos } }` 物件而 `unsubscribe` 不收——給物件時送出空清單,mqtt-packet 銷毀連線(該呼叫 reject `Connection closed`、隨後重連).
- **淺副本只固定主題清單**:物件形式之 `{ qos }` 值仍為原參考,文件寫「取副本」須寫明固定的是哪一層.

## `opt.token` 超長與 `unsubscribe` 引數型別(2026-12-12 ps1091)

- **超長 `token` 之崩潰在約 30 秒後,不在呼叫當下**:建構時 `new MqttClient` 已完成、CONNECT 於編碼途中拋同步 `TypeError`(呼叫端得到例外而以為已擋下),但 client 物件存活;broker 約 30 秒後因 `connectTimeout` 關閉連線,mqtt.js 之重連計時器再編碼同一 CONNECT 而拋出,位於計時器回呼內,成未捕捉例外使行程結束(探測腳本離開碼 11、真實 Node 為 1).外層 `try/catch` 擋不住.探測須等至少 35 秒再看離開碼.
- **修前版之超長 `token` 洩漏之用戶端會污染同一個 mocha 行程**:修前鏡像跑時,先前案例建出之半開 client 於後續案例執行期間觸發 `Uncaught TypeError`,被歸給無關之案例,甚至使 mocha 本身結束(api-opt、api-topic-limit 於合併跑時皆沒跑完).分類修前紅須**逐檔、必要時以 `--grep` 逐案**對鏡像跑並加 `--exit`;合併跑所見之紅不能全當成該案之紅.T-TOKEN-04(子行程)單獨以 `--grep` 才得乾淨之 3 紅.
- **修前之行為保持案與紅案要分開記**:同一檔內 T-TOKEN-02(65535 位元組邊界照常連線)、T-UNSUB-03(有效引數照常)、T-UNSUB-05(讀取即拋錯之引數)於修前即綠,是「有效輸入之行為與協定不變」之證據,不是鑑別力不足;變更表須各標「修前綠(行為保持)」.
- **mqtt.js 之 `unsubscribe` 之失敗形狀依型別分三種**:物件、數字、布林、bigint、symbol、包裝字串、類陣列、`Date`、`Map`、`''`(含陣列之 `''` 項)使連線被銷毀(reject `Connection closed` 且重連);`null`、`undefined`、陣列之非字串項為原生 `TypeError`(連線不中斷);`[]` 為 `Error('Invalid topic empty_topic_list')`.只修第一種之收嚴會留下訊息不一致,故以單一函數 `errTopicUnsub` 一次判定;`[]` 維持由 mqtt.js 回應(不送出、不中斷),不納入以免改動既有行為.
- **同類之 `subscribe` 缺陷更嚴重,本輪列範圍外**:`subscribe` 給 `''`、`new String`、類陣列物件、含 `''` 之陣列時連線被銷毀,且 session 重送訂閱使其**反覆重連**(實測 1.2 秒內 `close` 6 次);因需裁示(`subscribe` 之行為屬公開函數之嚴格化)而未動,列入狀態檔之已知缺口.
- **新增進入封包之字串欄位時,先列「進入封包之字串全集」表**(`clientId`、`token`→`username`、`password`、topic、payload、`will`、`properties`):以 `mqtt.connect` 之選項鍵為全集,本套件只有五個鍵、無 `will`,故只有 `token` 與 `clientId` 需限長;日後增加選項鍵須先併入表並限長(R-CLIENT-05).
- **子行程輔助抽出共用檔**:`childLongTopic`、`childLongToken` 皆需「只綁回送位址、`listen(0)` 取埠、安全逾時、單行 `RESULT` 輸出」,抽為 `test/tools/childCommon.mjs`;抽出後須單獨重跑原測試(T-TOPIC-08)確認行為保持.
- **以 Edit 改 CRLF 檔不需改行尾**:Edit 保留原檔行尾;改完以 node 計 `\r\n` 與 `\n` 數核對(本輪 `README.md`、`src/WPubsubClient.mjs` 全 CRLF,其餘 src、test、sgud 全 LF,無混雜);Git Bash 之 `grep -c $'\r'` 把 LF 檔誤報為全 CRLF(`sgud/` 三檔實測誤報),不可用(見 ps927b 條).
- **「不送出」類之斷言要走到上線之後**(外審指出):T-UNSUB-04 初版只驗離線時即 reject,標題卻宣稱「不於其後上線時送出」;無效引數若被排入上線後才送出,離線時之 reject 照綠.改為於同一埠起 broker 使之上線,再斷言無 `close`、server 無 `client-out`、訂閱與發布往返照常;並以鏡像根植入「reject 之外仍 `waitOnline().then(() => client.unsubscribe(tp))`」之變異驗鑑別力(該變異於上線時使連線被銷毀,上線後之訂閱 reject `Connection closed`,案轉紅).離線案之埠以 `listen(0)` 取得再關閉,其後由 `startServer` 於同一埠啟動(兩步之間之競爭只在他程序恰佔該埠時才會發生,測試內之 client 每 100 ms 重連,不依賴埠之「保持關閉」).
- **斷言「以原生拋出之錯誤 reject」不要用 `Error || string` 之寬鬆析取**:已撤銷之 `Proxy` 於 `Array.isArray` 即拋原生 `TypeError`、取值拋錯之 `Proxy` 陣列於 `slice` 拋該存取器之 `Error('boom')`,各自斷言(`instanceof TypeError`;訊息為 `boom`);寬鬆析取連本套件之固定訊息(字串)都會通過.
- **`token` 為 `undefined`、`null` 視同未給**(外審之「無法判斷」,以一次性探測核實):傳給 `mqtt.connect` 之 `username` 皆為 `''`,不拒絕;README、JSDoc 之「給了而非字串」不含此二者.

## `subscribe` 之引數型別(2026-12-12 ps1091b)

- **先探測全表再設計,表之列要涵蓋第三方碼之各條分支**:對 `subscribe` 以約 100 種引數形式(字串、陣列、物件、非字串、第 2 引數)逐一實呼並記錄「結果/拒絕值/`connect`／`close`／`offline` 計數/server 端 `client-out`」,得四種失敗形狀:連線被銷毀(`Connection closed` 且反覆重連)、原生 `TypeError`、`Error('Invalid topic empty_topic_list')`、靜默通過(`qos` 為 `3`、`-1`、`1.5`、`NaN` 者 broker 授予 0).只修第一種會留下訊息不一致,故以單一判定函數一次分流.探測腳本只匯入 `src`,**不可與機械變異同時跑**(變異期間 `src` 被改寫);等變異結束、確認雜湊相同後再探.
- **mqtt.js 之 `subscribe` 物件形式之內部細節決定檢查寫法**:鍵 `resubscribe` 是旗標(取後自物件刪除),不是主題(mqtt 5.18.1 起改為一般主題名,本套件隨之不再特別看待);`subOptions = subOptions || opts` 使「值為 falsy(`null`、`undefined`、`0`、`false`、`''`、`NaN`、`0n`)」改用第 2 引數,「值皆為非空物件」時第 2 引數不被讀取;故第 2 引數 `qos` 只對字串與陣列形式檢查,物件形式不檢查,以免拒絕原本可用之呼叫(`subscribe({ t: { qos: 1 } }, 3)`).
- **副本不可展開(spread)後再檢查型別**:初版 `snapTopic` 以展開複製,字串被拆成字元、物件之原型與型別資訊遺失,檢查全判為有效;改為只複製陣列與一般物件(`isPlainObj`),其餘原樣回傳,使「檢查之值即送出之值」且型別資訊保留.物件以 `Object.fromEntries(Object.entries(…))` 複製,鍵為 `__proto__` 時仍成自有屬性、不改副本之原型.
- **各主題之選項物件為原參考,要複製到第二層**:檢查 `v.qos` 後、等待上線期間呼叫端改寫該物件,送出者即改變;`snapTopic` 對值為一般物件者各複製一層(測試 T-SUB-07 於離線時改寫 `qos` 與增鍵)。
- **修前探測得「有效輸入之行為保持」之證據要與紅案分開記**:T-SUB-05(有效之字串、陣列、物件、無原型、`resubscribe` 旗標、萬用字元、`[]`／`{}` 維持 mqtt.js 之 Error)與 T-SUB-08(讀取即拋錯之引數)於修前鏡像即綠,其餘 6 案紅.
- **`reject` 輔助函數連 server 端一併斷言**:每個無效引數之案不只斷言 reject 訊息,另斷言連線計數 `1／0／0`、server 無 `client-out`、server 無新增之 SUBSCRIBE 事件、既有訂閱照常;只斷言訊息時,「reject 後仍排入上線後送出」之缺陷測不到(T-SUB-06 於同一埠上線後驗證).
- **機械變異之存活 4 項皆為 `return ''` → `undefined` 之等價**:`errTopicSub`(兩處合格回傳)、`errTopicUnsub`、`errSubQos` 之回傳值只被 `||` 與 `if (msgBad)` 做真假判斷,各只有一個呼叫點;處置欄寫可重跑之依據(Grep 呼叫點數)。變異編號依每次執行之位移而異,不引編號。`--base HEAD` 會連同前一輪(ps1091)尚未提交之改動行一併變異(本輪 109 項),`--test-files` 以逗號分隔(空白分隔會被當用法錯誤)。
- **`publish` 之 `qos` 引數之探測(15 種形式,範圍外,未改;ps1091b 當時之結論,ps1091c 已更正並處置,見下節)**:`3`、`-1`、`1.5`、`true`、`{}`、函數以原生 `TypeError: Cannot read properties of undefined (reading '0')` reject(不送出),字串、`NaN`、包裝數字、bigint、`null` 靜默收下;故嚴重度遠低於 `subscribe`,列需裁示.「無效值不中斷連線」與「字串一律靜默收下並送出」兩點不精確:字串 `'x'`、`'3'` 為原生 `TypeError`,`'0'`、`[0]`、`new Number(0)` 之封包畸形(下節).

## `publish` 之 `qos` 引數(2026-12-12 ps1091c)

- **主控裁示後才做**:ps1091b 探測列為範圍外,主控複審裁示 ③A(同 `subscribe` 之 `isQos` 檢查,無效即 reject 固定訊息);同批之①A(修前可用而改拒絕者維持拒絕)、②A(物件形式不檢查第 2 引數)亦照辦.dspec K3 草案(無效即改用預設)不適用於位置引數之 `qos`,已由裁示涵蓋.
- **每個無效形式一案(`for … it`),才得逐形式之修前紅表**:33 種無效值於修前鏡像根各自紅或綠一目了然(`null`、`''`、`NaN`、`false`、`0n` 為 `應reject卻resolve`,server 端收到 1 筆 QoS 0;`'1'`、`'2'`、`[1]`、`[2]`、`new Number(1)`、`new Number(2)`、`1n`、`2n` 同為 `應reject卻resolve`,server 端收到 1 筆且封包 qos 為該值;`'0'`、`[0]`、`new Number(0)` 於 4 秒內 server 端 0 筆〔原因:mqtt-packet `writeToStream.js:320,345,366` 以 `qos` 之真假決定長度含 2 位元組之 messageId、而寫出時以 `qos > 0` 決定寫不寫,字串 `'0'`、`[0]`、`new Number(0)` 為真而不大於 0;`mqtt-packet.generate` 實測 `qos: '0'` 得 `30 06 00 01 61 62`(剩餘長度 6,其後只有 4 位元組),封包畸形,broker 之解析會多等 2 位元組而吞掉其後封包之開頭——其後再發有效封包之實測見下兩條〕;`'x'`、`'3'`、`'00'`、`'10'`、`' 1'`、`3`、`-1`、`1.5`、`Infinity`、`-Infinity`、`true`、`{}`、`[]`、`[3]`、`[1,2]`、`3n`、`new Number(3)`、symbol、函數、含 `valueOf` 之物件為原生 `TypeError: Cannot read properties of undefined (reading '0')`;已撤銷之 Proxy 為 `Cannot perform 'get' on a proxy that has been revoked`).修前 1 passing(行為保持之 T-PUBQ-01)、37 failing;修後 38 passing.單案合併成一個大案時,第一個失敗即中止,看不出其餘形式之修前形狀.
- **修前鏡像根之行為保持案若紅,先查測試本身**:T-PUBQ-01 於首輪修前跑即紅,並非產品之差異,而是測試之同步缺陷——**QoS 0 發布時 broker 先分送給訂閱者、之後才發 `publish` 事件(`aedes.js` 之 `callPublished` 於 `emitPacket` 之後)**,訂閱者收到訊息時 server 端之 `publish` 事件紀錄尚無該筆(aedes `lib/handlers/publish.js`:QoS 0 直接 `broker.publish`;QoS 1 先寫 PUBACK 再 `broker.publish`〔`:92-97`〕,故用戶端之 resolve 亦可能早於事件;QoS 2 先 `incomingStorePacket` 持久化、再 `broker.publish`、最後才寫 PUBREC〔`:79-84`〕,事件早於確認但較 QoS 0／1 晚).改以 `servedPub`(先查紀錄、無才等 `publish` 事件;查與掛監聽之間無 `await`)取得,斷言「server 端收到」須以事件為閘門,不以「訂閱者已收到」推論.
- **更正 ps1091b 之探測(「無效值不中斷連線」)**:字串 `'0'`(及同形之 `[0]`、`new Number(0)`,實測各 1 次同)於**呼叫當下**不中斷,但其封包畸形(`30 06 00 01 61 62`,剩餘長度多 2 位元組),同一連線上下一個封包之開頭被併入,server 端先收到一筆 topic 正確而 payload 殘缺(解析為空)之 PUBLISH,其後之解析錯亂使 broker 切斷連線、用戶端重連(`client-out` 1、`connect` 2、`close` 1、`offline` 1;`'0'` 後接 QoS 1、QoS 0 各一個有效發布,修前鏡像 4 次皆同;修後 `'0'` 被拒,連線與其後兩筆發布皆正常).單發一筆再等 4 秒觀察不到,須「其後再發一個封包」才現形;探測無效引數對連線之影響時,於無效呼叫之後再發有效封包,不只看該呼叫之結果與計數.
- **「不送出」以 server 端之 PUBLISH 紀錄斷言,不以訂閱者之收件匣**:修前靜默送出者(`'1'`、`null` 等)之訊息可能晚於其後之有效訊息到達收件匣;`reject` 輔助函數於其後發一個 QoS 1 之有效發布並等其確認(同一連線之封包依序處理,此時先前封包之事件已記錄),再斷言自此 client 新增之 PUBLISH 恰為該有效發布一筆.**一筆 QoS 1 之往返不足以涵蓋以 QoS 2 誤送出者**:aedes 並行處理同一段 socket 資料內之封包(`lib/client.js` 之 `enqueue`),QoS 2 須先 `incomingStorePacket` 持久化才 `broker.publish`(`aedes.js` 之 `callPublished` 於 `emitPacket` 之後才發 `publish` 事件,各 QoS 皆然),其事件可晚於其後之 QoS 1;植入「送出後才 reject」之變異(外審所提)時,`'2'`、`[2]`、包裝數字 2、`2n` 於僅以 QoS 1 往返之版本存活.`reject` 輔助函數因此於 `intact`(QoS 1)之後再發一筆 QoS 2 之有效發布並等其完成(PUBCOMP,持久化操作依序完成)才數筆數,新增筆數應恰為該兩筆;補上後該變異於所有「mqtt.js 實際會送出」之形式(`null`、`'0'`、`'1'`、`'2'`、`''`、`NaN`、`false`、`[0]`、`[1]`、`[2]`、包裝數字 0／1／2、`0n`／`1n`／`2n`)皆被殺,存活者只剩 mqtt.js 本就以原生 `TypeError` 拒絕而不送出之形式(與正確實作無法區分,等價).
- **嚴格相等之判定對讀取即拋錯之值免疫**:`isQos` 為 `===`,不轉型、不讀屬性,已撤銷之 Proxy、各陷阱拋錯之 Proxy、`valueOf`／`toString`／`Symbol.toPrimitive` 拋錯之物件皆直接判為無效而 reject 固定訊息(T-PUBQ-03);斷言實際值可能不可讀時以 `assert.ok` 加固定訊息,標籤函數不 inspect 該值.
- **預設引數只對 `undefined` 生效**:`publish(t, m, undefined)` 與省略同為 2,`null` 不是未給而被拒;`-0 === 0` 為真,`-0` 視同 0(server 端收到 qos 0).
- **改規則帳本標題引用時要連同引用處一併改**:README 該節標題由 `token length, subscribe and unsubscribe arguments` 改為含 `publish`,規則帳本之變更紀錄與狀態檔之已處置列皆引了舊標題,漏改即成死連結;改標題前先 Grep 舊標題全文.
- **帳本之行號要跟著 JSDoc 增減**:類別 JSDoc 加 2 行使其後之 `subscribe`／`unsubscribe`／`publish` 與 `token` 讀取之行號全後移;R-CLIENT-05 之行號自 ps1091b 起即已過時(`:241-243` 實為 `:306-307`),本輪一併重核.行號只供導覽,可靠之索引為函數名與盤點指令.

## 延後確認(`opt.handleMessage`)之陷阱(2026-12-17 ps1282a;mqtt 5.17.0、aedes 1.2.0 實測)

- **確認只以 `messageId` 辨認,且送到「呼叫回呼當下」之連線**:舊連線之處理函數其後成功時直接回呼,mqtt.js 把 PUBACK／PUBCOMP 寫到新連線——aedes 每連線之 `messageId` 由隨機起點編號、重送沿用原 id,故該 id 可能正屬另一則尚未處理成功者(該則即遺失),或同一則送兩次確認而第二次刪掉沿用該 id 之另一則.現行規則:只送給「目前連線已交付而尚未確認」之同一則(R-HANDLE-01 第 10 點).
- **斷線空檔之確認會排入佇列、CONNACK 時送出**(`client.js` 之 `_storePacket`);重連瞬間送出之確認又可能正值 `aedes-persistence-level` 改寫重送紀錄(`#updateWithBrokerData` 先刪 by-id 鍵再寫)而被忽略.曾試以「離線期間成功者記號、重送時直接確認」處理,因此競態失敗,改為一律不送、由重送之呼叫確認.
- **佇列逐一處理使一切封包停下**:處理函數未了結前,本端發布／訂閱之確認、PINGRESP 皆不處理.keepalive 只於收到 PUBACK／PUBREC／PUBCOMP／SUBACK／UNSUBACK／PUBREL／AUTH／PINGRESP 時重排(送出與收到 PUBLISH 皆不重排,`handlers/index.js`),故預設 60 秒下單次呼叫逾約 30 秒即可能逾時斷線(不是「90 秒」);積壓累計亦然.
- **回呼 mqtt.js 後立即 `destroy()` 會丟掉剛送出的確認**:`mqtt-packet` 之 `writeToStream` 先 `cork()`、下一輪事件迴圈才 `uncork()`,同步銷毀 socket 即丟棄緩衝(不需寫入背壓).曾因此使「持續收訊達上限後斷線」那次呼叫之成功確認遺失、該則重做.現行:先停止交付本連線其後之 QoS 1/2、200 ms 後才斷(R-HANDLE-01 第 6 點,T-HM-17).
- **`done()`(回呼 mqtt.js)可能同步交付下一封包**:回呼函式返回前 mqtt.js 之 `Writable` 即處理下一段緩衝,下一次 `handleMessage` 已在執行;回呼之後的收尾(計時器、狀態)須先確認沒有新呼叫(曾因此在下一則處理中排定 200 ms 斷線).
- **計時器之決定性測試**:只攔截被測模組所建之 `setTimeout`／`clearTimeout`(以呼叫端堆疊辨認),由測試決定何時觸發;broker、mqtt.js 重連之計時器照舊(`test/api-handle-msg.test.mjs` `fakeClientTimers`).
- **`end(false)` 要 mqtt.js 續處理佇列**:有在途之本端發布或佇列積壓時,`clear()` 須先放行處理中之呼叫(不確認),否則永不返回.
- **探測手法**:`mqtt.connect` 是 ESM 命名空間之 getter 不可覆寫;要注入套件未開放之選項(如 keepalive),改包 `mqtt.MqttClient.prototype.connect` 並於其中改 `this.options`.
- **測試非同步輔助函式不可直接回傳「要保留為未了結」之 promise**:`return pSub` 於 async 函數內等同 `await pSub`,與閘門互等而死鎖;包成 `return { pSub }`.

## aedes 1.2.0 → 2.1.0 與 `clear()` 之修正(2026-12-17 ps1280;mqtt 5.17.0、aedes-persistence-level 9.2.0)

- **安全上限不可靠上游預設**:aedes 之 `maxSubscriptions` 預設 `0`(不限),`nonNegativeIntOr` 又把無效值靜默當成 `0`;本套件須自行以嚴格讀取給值,給了無效即拒絕建構.
- **升大版要列「新版開始接受什麼」**:2.1.0 起接受 MQTT 5 連線(1.x 拒絕),持久化層丟 v5 properties;不顯式拒絕即等於自行開放新協定.
- **保留訊息查詢沒有錯誤處理**(1.2.0 亦然):測試於有 SUBSCRIBE 進行中就 `clear()` server,會以 `uncaughtException: Database is not open` 紅在無關之案;測試以包裝 `persistence.createRetainedStreamCombi` 後 `stream/promises` 之 `finished` 等查詢完成再關.
- **mqtt.js 之 `end()` 兩個坑**:`end(false)` 於 `outgoing` 非空時只等 `outgoingEmpty`(僅收到確認時派發,斷線即永不派發);`offline` 事件派發**之後**才建重連計時器、`reconnect` 派發之後才 `connect()`,監聽器內同步 `end()` 清不到.修法見 R-CLIENT-09.
- **訂閱被拒(SUBACK 128)之錯誤沒有 `code`**:`ErrorWithSubackPacket`,以訊息 `Subscribe error: Unspecified error` 與 `err.packet.granted` 判定;因連線中斷而失敗者 mqtt.js 於重連時自動重送(驗授權錯誤路徑須讓錯誤只發生一次,否則反覆重連).
- **修前紅以鏡像根跑**:`src` 取修前版、測試取現行版,一次看出各案是否有鑑別力(本輪 T-CL-03 為行為保持、其餘 9 案紅).QoS 2 訊息於「換新用戶端實例」之重送情境會遺失(R-HANDLE-01 之已載限制),驗重送須用 QoS 1.
- **跨版本儲存相容須實際寫舊讀新**:以舊版 aedes 寫入離線之 QoS 1/2、新版原地開啟收取,比只讀遷移說明可靠.
- `npm i` 會一併把 lockfile 內落後之本套件版號同步,diff 多一行版號屬正常.
- **變異測試的「只有一案擊殺」要查是否偶發**:改錯誤訊息字樣一類的變異由與之無關的案擊殺,多半是假擊殺.本輪 `T-HM-04` 以發布順序斷言 QoS 1 送達順序,而 broker 回 PUBACK 後才發布、連線內封包併發處理(`aedes/lib/client.js` `enqueue`),下一則可超車;單獨跑 30 次全綠,接在其他檔之後連跑(`--no-parallel`)14 次紅 2 次.解法:每則待接收端收到後才發下一則,斷言不變.

## aedes 保留訊息串流之錯誤(2026-12-20 ps1290;aedes 2.1.0、aedes-persistence-level 9.2.0、Node 24.22.1)

- **函式庫以 `stream.pipe()` 取用自家持久化之串流而不監聽來源 `error`**:`pipe` 不轉送來源之錯誤,無監聽即 `uncaughtException`.接手法是包裝「產生串流」之函數掛監聽(R-BROKER-08),不改第三方原始碼;升級 aedes 時以 `\.pipe\(` 盤點新站點.
- **能否由遠端單獨觸發,本機隔離實測(只連 127.0.0.1)**:訂閱後即斷線 100 次、延後斷線 50 次、連發 CONNECT 與 SUBSCRIBE 後斷線 100 次、各種異常過濾式(`#` 在中段、超過 100 層、65535 長、NUL 等)、異常位元組之封包、101 層之 retain 發布與遺囑:`uncaughtException` 0、`broker-error` 0、其後照常服務.101 層之發布遭 aedes 拒收,不會寫入.故**僅靠遠端用戶端無法觸發**;觸發須有儲存層讀取失敗(紀錄損毀、他來源寫入之超層主題)或與 `clear()` 同時.
- **持久化有壞紀錄時,修前任一授權用戶端之任一 SUBSCRIBE 即使行程結束**:以直接寫入 `retained:` 鍵之 `[0xc1]`(msgpack 保留位元組)可決定性重現,測試用之.
- **同類之另一處**(2026-12-20 ps1290b 已處置,R-BROKER-09):`connect.js` `storeWill` 之 `delWill(client).finally(...)` 無 `catch`,實測可重現(扣住 `subscriptions:w:` 前綴之讀取,連線中 `clear()`)為 `unhandledRejection`.做閘門扣讀取時前綴要收窄:扣住全部 `subscriptions:` 會連 broker 啟動之 `loadSubscriptions` 一起扣,得到誤導之錯誤.
- **「持久化方法回 promise 而 aedes 未接 reject」逐處核對**(2.1.0,`aedes.js`、`lib/`):只有 `storeWill` 之 `delWill` 一處未接;其餘皆以 `.then(ok, err)`、外層 `.catch` 或 `pipeline` 接住.接住的不代表安全:`_clearWills` 以 `utils.batch` 先收集 promise、整批讀完才 `Promise.all`,其中任一先行 reject 仍成 `unhandledRejection`(本套件已於 ps1290c 處置,R-BROKER-10).盤點「未接 reject」時須另查「promise 建立與掛 handler 之間有沒有非同步間隔」.
- **以守門取代「讓第三方函式吞不吞得下」**(ps1290c):第三方之清理迴圈把多個步驟(授權、發布、保留訊息寫入)串成不可插手之 promise 時,只能在它讀取資料之入口(`streamWill`)先判定、在它呼叫之出口(`authorizePublish`、`publish`)把失敗改為回呼成功;只擋一種拒絕來源(如只擋授權)不足,發布之參數檢查與寫入是另外兩個來源.
- **包裝回傳值**:包裝持久化方法接住 reject 時,回傳值依呼叫處實際取用與否決定(逐一 Grep 呼叫處);`delWill` 各處皆不取用,故回 `undefined`.
- **變異存活先直跑核實**:變異使伺服端程式於測試行程內拋未捕捉例外時,mocha 平行模式可能因 `done()` 重入而整個崩潰、json 報告沒有失敗紀錄,變異工具記為存活.判「存活」前看其耗時(遠大於基準即可疑),手動套用變異直跑該測試檔,或以 `--rerun --bail`(序列)重跑.
- **子行程才驗得到「行程不結束」**:mocha 行程自己掛有 `uncaughtException` 處理,同行程之案看不出行程會不會結束;以不掛任何處理器之子行程跑,斷言離開碼與 `RESULT` 行(`test/tools/childRetained.mjs`).

## `clear()` 後殘留之等待上線計時器(2026-12-17 ps1300;Node 24.22.1、mqtt 5.17.0、wsemi 1.9.116)

- **先讀 HEAD 版與帳本,再信任務書之前提**:任務書寫「`clear()` 中止等待者」,實況是 HEAD 之 `clear()` 不喚醒等待者——promise 懸置約 201 秒才 reject,`waitOnline` 之 201000 ms 計時器同時使行程多活;而規則帳本(R-CLIENT-02、R-CLIENT-09)與本檔舊註記明文把「`clear()` 後仍在等待者等到逾時才 reject」記為刻意.處置:改為立即 reject(行為變更,R-CLIENT-10),舊註記改指向新條目,不悄悄覆寫.
- **現象只在「行程自然結束」時看得到**:修前離線用戶端 `subscribe` 後 `clear()`:`clear()` 於 394 ms 返回,等待者於 201087 ms 才 reject,行程於 201088 ms 結束;只 `clear()`、無等待者者 355 ms 即結束.本套件自身之全套(序列 `--no-parallel`)於修前與修後「最後一案後到行程結束」皆約 0.01 秒,因既有案沒有讓等待者在 `clear()` 後懸置,故「全套於最後一案後 5 秒內結束」**證明不了**此缺陷已修;只有「子行程不呼叫 `process.exit`、量 `clear()` 返回後到結束之時間」(`test/tools/childClearExit.mjs`、T-CW-05~07)能現形.mocha 本身不帶 `--exit` 時,行程自然結束之症狀會顯在使用端之全套尾端.
- **定位法**:`process.getActiveResourcesInfo()` 列殘留之 `Timeout` 個數;另包裝 `globalThis.setTimeout`／`clearTimeout`,記錄 ≥ 100000 ms 之計時器與其呼叫堆疊,斷言 `clear()` 後每個長計時器皆被 `clearTimeout`.盤點 17 個探測場景(其中伺服器 11 個;其餘為用戶端／服務調用端 × 上線／離線／broker 停止、`handleMessage` 失敗後 `clear()`):殘留皆同一成因(`waitOnline`)——離線用戶端之 `subscribe`／`publish` 等待者各 1 個、離線之服務調用端 2 個(收件 topic 之訂閱與第一個 func 之訂閱);上線者與 `handleMessage` 失敗後 `clear()`(8 個計時器 → `{}`)皆乾淨.wsemi 之 `pmTimeout` 會清自己之計時器,不是成因.
- **為何不只 `unref`**:`unref` 只讓行程不被拖住,等待者仍懸置至 201 秒、其 `__online__` 監聽仍掛著;使用端等該 promise 者(`await subscribe()`)照樣卡.故改為 `clear()` 時同步 reject 並清計時器與監聽.abort 須在 `clear()` 一開始同步執行,不隨 `bBeforeReconnect` 之延後.`bCleared` 須在 `waitOnline` 之上宣告,`clear()` 之後才呼叫者立即 reject(否則會再掛一個 201 秒計時器).
- **reject 值不變、語意稍怪**:仍為字串 `'exceeded attemptNum'`(「逾時」字樣,非「已清除」);改為 `Error('Connection closed')`(同 ps1280 之在途發布)屬 reject 值變更,本輪不做,列待裁示.連帶之風險:未接 `.catch` 之即發即忘呼叫於 `clear()` 時得 `unhandledRejection`(修前約 201 秒後得);子行程場景之每個呼叫須立即掛處理器(`settle`)並設保險計時(3000 ms),否則子行程自己就因 `unhandledRejection` 結束而掩蓋結果.
- **服務調用端之雜訊**:已 `clear()` 之離線 `WPubsubClientComu`,其 `procSubscribe` 之 `.catch` 會印 `subscribe topic[...] catch`;`bCleared` 時不印(T-CW-07 以 `console.log` 紀錄為 `[]` 斷言),上線者之失敗仍印.
- **`WPubsubServer.clear()` 於啟動失敗(`listen(0)` 之外占埠)後「久不返回」未能重現**:11 種變體(占用者為一般 TCP 伺服器或另一個 `WPubsubServer`;有／無 `host`、有／無 `error` 監聽器、立即／延後 `clear()`、storage 被占用、storage 路徑為檔案下之路徑、占埠加無效 storage、兩伺服器同埠、占埠後有用戶端連入占用者)`clear()` 皆 1~76 ms 返回、行程立即結束.疑似誤判:用戶端連至被占用之埠,其 `subscribe` 之等待者使行程多活約 201 秒(已由 R-CLIENT-10 處置).自己之量測腳本若以 `sleep`／`Promise.race` 之計時器收尾,這些計時器本身也拖住行程(探測中有兩個場景曾因此顯示 5 秒之「延遲」),量行程結束時間前先排除自己之計時器(`unref` 或以子行程之結束時刻為準).
- **修前基準複本不建連結**:`git archive HEAD src test package.json` 解到 `tmp/ps1300/pre`,Node 向上解析父層 `node_modules`;新測試檔複入後跑得 5 passing／6 failing(T-CW-01、02、03、05、06、07),行為保持者(T-CW-04、08、09、10)修前即綠.修前版之 mocha 本身因殘留計時器多活 3 分 27 秒,即症狀之直接證據.
- **MQTT 語意之文件化(T-CW-10)**:QoS 1/2 之訊息於訂閱者「第一次訂閱」之前發布者不送達(任何 QoS);須先以固定 `clientId` 訂閱一次,其後離線期間之訊息才於同 `clientId` 重連後送達.README〈何時用／不適用〉已載.
- **文件寫「`clear()` 之後才呼叫者」須先列出「之後」之全部時點並逐一實測**:外審(唯讀,讀碼)指出 README 與 JSDoc 之「`clear()` 之後才呼叫者立即 reject 同一字串」未涵蓋「連線仍為上線」之窗口.實測(修前 HEAD 之複本與修後皆同):已連線時 `clear()` 之後、`close` 之前呼叫三種操作,與於 `connect` 監聽器內同步 `clear()` 時已被上線喚醒之等待者,皆 0 ms 由 mqtt.js 以 `Error('client disconnecting')` reject,不懸置、不掛計時器;只有 `clear()` 時尚未上線者得 `'exceeded attemptNum'`.處置:文件依上線狀態分述,補 T-CW-11、13(修前即綠之行為保持案);**不改 `waitOnline` 先判 `online` 之順序**——先判 `bCleared` 會把該窗口之 reject 值由 `Error` 變為字串(reject 值變更,任務書禁止).
- **帳本寫下之設計性主張要有可觀察之案**:規則帳本寫「中止在 `clear()` 當下同步執行,不待延後之 `run`」,外審指出新檔無案把關.該性質之可觀察結果是「`offline` 監聽器內呼叫 `clear()` 時,離線期間之等待者皆被 reject、計時器與監聽皆清、不再重連」(T-CW-12,修前紅);「同步／延後一個 microtask」本身外部不可觀察,不寫成須測之規則.
- **讀碼審查者之「測試鑑別力」推論要以修前複本核實**:外審把 T-CW-04 判為「非鑑別新修正之案」(屬實,為行為保持),並依讀碼推論 T-CW-01~03、05~07 修前皆紅(屬實,與修前複本實跑之 7 failing 相符).mutcheck 存活之 `sWaiter.delete(abort)` 之可觀察點是被攔截之 `clearTimeout` 呼叫次數(已了結之等待者於 `clear()` 後不得再被清第二次),補於 T-CW-04.
- **計時門檻類之案以負載試驗訂裕度**:子行程自然結束之門檻(RESULT 後 5000 ms、`clear()` 返回 3000 ms)對修前缺陷之 201000 ms 有 40 倍以上之餘裕;另以低於標準優先權之 CPU 燃燒行程(數量等於邏輯處理器數 8)佔滿全機,期間新檔連跑 6 次皆全綠(每次 7~8 秒).

## 遺囑主題之檢查與清理端移除失敗(2026-12-20,pb1423)

- **空字串之遺囑主題要手組 CONNECT 封包**:`mqtt`／`mqtt-packet` 之 `generate` 以 `!will.topic` 拒絕產生(訊息 `Invalid will topic`),用本套件或 mqtt.js 之用戶端造不出空主題案;以 `net` 直送位元組並讀 CONNACK 第 4 位元組為回碼(`test/api-will-sweep.test.mjs` 之 `rawConnect`).
- **收嚴 CONNECT 會牽動用線上用戶端造清理端夾具之舊案**:T-SWEEP-01 之 `default` 場景原以線上用戶端帶 101 層遺囑寫入紀錄,收嚴後該用戶端連不上而子行程離開碼 1;夾具改以 `persistence.putWill`(本 broker 之紀錄)直接寫入.
- **清理端要分辨移除成敗,不可經吞錯之包裝**:R-BROKER-09 之 `delWill` 包裝把拒絕吞掉並回 `undefined`,清理端照舊呼叫即把失敗當成功回報;改持包裝前之原函數.注入故障掛在 `persistence.asyncPersistence.delWill`(產品所持之函數經此轉呼叫).


## mqtt 5.17.0 → 5.18.0(2026-12-22,主控)

- 升版判斷以新舊發布包之 `build/lib` 逐檔比對為準:只改 `client.js`(逾 65535 位元組之欄位改以回呼或 `error` 回報、不再同步拋錯)、`handlers/connack.js`(重複或截斷之屬性視為協定錯誤)、`handlers/publish.js`(QoS 1 給非 0 原因碼時直接回 PUBACK);`mqtt-packet` 仍為 9.0.2,`pubrel.js`、`ack.js`、`end()`、預設 `customHandleAcks`、`nextTickWork`、keepalive 重排皆未動,故規則帳本內依賴 mqtt 內部行為之各條仍成立.
- 修正三則公告(GHSA-8x5f-r7g6-h43w、GHSA-pvrg-p9m2-7qv5 為高,GHSA-6449-rfpg-vr59 為中);本套件原已於更早處擋下超長值.

## 收取量上限與提供服務端之等待(2026-12-24;aedes 2.1.0、mqtt 5.18.0、wsemi 1.9.125、Node 26)

- **aedes `maximumPacketSize` 之行為(實測)**:以線上大小(固定標頭加其後全部)計,恰等於上限者照收;於解出宣告長度時即判定,不待收完.MQTT 3.x 亦生效,但無對應之回覆碼,只能中斷連線.已登入者經 aedes `clientError`(本套件之 `client-error`)得 `packet too large`;CONNECT 超過者走 `connectionError`,本套件未轉發,伺服端看不到事件.
- **超過上限之 QoS 1、2 訊息會使用戶端反覆重連**:mqtt.js 於每次重連後重送未確認之訊息,每次皆再被中斷,`publish()` 至 `clear()` 才了結.排查「反覆 `client-in`／`client-out`」時先看伺服端之 `client-error`.
- **限制通過驗證前之收取量不能只看 `data` 事件**:aedes 以 `conn.read(null)` 取資料而非 `data` 事件,另掛 `data` 監聽會改變串流模式;改為包裝該 socket 實例之 `read` 並比對 `socket.bytesRead`,通過後 `delete socket.read` 即還原為原型之方法.
- **`evEmit` 帶 `funSettle` 時回傳 `false` 有兩義**:沒有監聽器,或監聽器同步拋錯(此時已呼叫 `funSettle`).要判定「沒有監聽器」須兩者合看;使用端覆寫 `emit` 而不回傳值者得 `undefined`,故只認 `false`.
- **`pmTimeout` 之計時器不 `unref`**:等待對象未了結則行程活到逾時.凡以它等使用端之 Promise 者,`clear()` 須能使該等待提早結束(本套件以 `Promise.race` 加一個由 `clear()` 了結之 Promise).
- **轉交整份 opt 而兩層皆有 `known` 時會重複或誤報**:下層不認得上層獨有之鍵.以套件內部之 `WeakSet` 於建立期間登記該物件,下層見之即不提示;不可改以展開複本或加標記鍵,前者改變「只讀自有屬性、每鍵一次」之讀取語意,後者會改動使用端之物件.
- **「通過驗證前」之界線是 CONNECT 收齊,不是驗證完成**:aedes 解出 CONNECT 後經 `setImmediate` 才開始驗證並停讀,其間仍讀入後續資料.任何以「驗證完成」為界之計數都會把不等 CONNACK 之合法用戶端算進去;須於 `preConnect` 即停讀.測試須含「CONNECT 與大訊息同一次送出」,且因屬時序問題,同一大小要多送幾次才看得出.
- **限制收取量須同時限制段數**:Node 之 socket 每次讀取配一個 Buffer,1 位元組小段之實際占用約為其內容之 540 倍.

## 編碼、快照與伺服端 `clear()`(2026-12-29 ps1765;aedes 2.1.0、mqtt 5.18.0、wsemi 1.9.129、Node 26.15.1)

- **`JSON.stringify` 之 replacer 攔不到 `toJSON`**:次序為取值 → `toJSON` → replacer,等 replacer 看到 Error 時其 `toJSON` 已執行.要「不呼叫」只能在處理父層時先換掉子層.換掉之作法(回傳父層之淺層副本)會使 `JSON.stringify` 自身之循環偵測失效(每層皆為新物件),須自行以祖先對應到同一份副本.
- **改寫編碼函數後之對拍**:以固定種子產生巢狀、共用參考、`Date`、自訂 `toJSON`、`undefined`、空洞、包裝值、`__proto__` 鍵之隨機值,新舊兩版比對輸出字串與是否拋錯(2 萬案);對拍工具先植入 5 種差異確認驗得出,才採信「0 處不同」.「共用參考各自複製」之植入對輸出無影響,不能用來驗工具.
- **對拍之 0 處不同只涵蓋產生器造得出之值**:上項之產生器沒有自訂 `Symbol.toStringTag` 之值,「包裝值自稱 `Object`」之差異漏掉;由機械變異之存活項(把標籤之引數改成 `undefined` 而結果不變)逐一推演才發現.判斷一項存活為等價前,先把「哪些輸入會使兩者不同」寫成格表實跑,不只憑推論.格表亦會漏軸:修正後以 268 格驗過而填為等價,次輪同一行之存活項再推演,才發現格表沒有「BigInt 包裝值而無字串標籤」(內建標籤仍為 `Object`),故寫等價前另逐一列出該判定所依賴之每個性質(此處為標籤之來源)各有哪些取值.
- **同一份 opt 由兩層各讀一次,只有存取器才看得出**:一般物件兩次讀得之值相同,測試恆綠;須以每次回不同值之存取器驗.
- **`server.listen(port, host)` 之後立即 `server.close()` 關不到**:位址解析未完成時 `server.listening` 為假,而解析完成後仍會開始監聽.
- **攔下 `listen` 或 `dns.lookup` 之測試替身,須仿真實之完成通知與引數形式**:前者不派發 `listening`／`error` 時 `clear()` 一直等待;後者於 Node 26 不依 `{ all: true }` 回陣列時,伺服器改聽全部介面而測試照過.本輪兩者皆踩到.
- **封包大小之界線值不連續**:剩餘長度欄由 1 增為 2、3、4 位元組處,線上大小各跳過一個值(如 2097156 不存在),寫界線案時先算出可達之值.
- **斷言選項警告之測試須先 `getOptReader.resetWarned()`**:同一警告於一個行程只輸出一次.`npm test` 各檔分屬不同行程而恆綠,變異檢查(`--bail` 即 `--no-parallel`)之單一行程模式才現形:他檔先觸發同一則者,後面之案收不到.
- **讀 mqtt.js 之回呼不足以知道 `clear()` 後之結果**:`end(true)` 之後不再呼叫未了結之發布回呼;`disconnecting` 為真時各方法以 `Error('client disconnecting')` 立即回錯.本套件於呼叫前先判斷,使外部只見固定字串.

## 請求之了結與 mqtt.js 之暫存(2026-12-29 ps1925;aedes 2.1.0、mqtt 5.18.0、Node 26.15.1)

- **mqtt.js 重連之先後**:收到 CONNACK 後依序為派發 `packetreceive` → 重送暫存內未獲確認之封包 → 全部獲確認後才派發 `connect`.要在重送之前處置者只能掛在 `packetreceive`;掛在 `connect` 已太遲.
- **取得一則發布之封包識別碼**:`client.publish` 之選項 `cbStorePut` 於配置識別碼並存入暫存之當下同步呼叫,此時 `client.getLastMessageId()` 即該則者.`removeOutgoingMessage(mid)` 同步移除並以 `Error('Message removed')` 回呼;識別碼不在暫存內時無動作.
- **broker 保留 session 時不可自行移除未獲確認之 QoS 2**:broker 可能已記下該識別碼,其後同識別碼之另一則會被視為重複,發布端照得成功而訂閱端收不到.只能於 `sessionPresent` 為 `false` 時移除.
- **斷線時 `offline` 先於 `close`**:狀態只在 `close` 更新者,於 `offline` 監聽器內發出之呼叫會被算成斷線前者.
- **造出「喚醒後、判定前」之空檔**:對真實連線加壓不穩定;於 `connect` 之下一個同步點派發 `client.stream` 之 `close`,即可使已喚醒之等待者在接續執行前又回到離線,每次皆重現.
- **以轉送使連線停在指定階段**(`test/tools/cutProxy.mjs`):依封包類型決定放行或丟棄,再中斷,較「等 N 毫秒後斷線」穩定;每格之結果以伺服器端收到之內容為準,並以同一連線上之後續請求為屏障,不以固定時間等待.
- **攔公開方法之測試會失去鑑別力而照綠**:服務調用改走內部之 `deliver` 後,覆寫回傳物件之 `publish` 以計次之案攔不到任何一則,「沒有送出」之斷言恆成立.改攔 `mqtt.MqttClient.prototype.publish`,並加一則一定會送出之對照.
- **新舊對拍不可比較跨連線之先後**:同一則訊息送往兩個連線,誰先收到協定未保證,逐列比較全域次序會得到假差異,且與真差異混在一起看不出.改為逐觀察者各自比較次序,並加「改前對改前」為 0 之對照;植入之差異除離開碼非 0 外,須確認落在應有之觀察者(離開碼非 0 亦可能只是植入之碼有語法錯誤).
- **以會重複使用之識別碼作處置對象者,須測「識別碼換人之後」**:已獲確認之請求若未自清單移除,當次之結果完全正確,要等該識別碼其後由另一則發布使用、又逢無 session 之重連,才會誤移除他人之發布.測法:設定 mqtt.js 之 `messageIdProvider.nextId` 使兩則取得同一識別碼(變異「不自 `sHeld` 移除」原存活,由 T-SET-10 判殺).
- **大小上限之測試須逐站點取恰等之界線值**:只給「遠大於上限」之案時,把主題或 QoS 漏傳給大小判定(各差數個至數十個位元組)仍全綠.以替身量得實際送出者之線上大小,再反推使其恰等於上限之內容長度,三個站點(請求、回應、固定訊息)各測恰等與多 1(T-PG-19).
