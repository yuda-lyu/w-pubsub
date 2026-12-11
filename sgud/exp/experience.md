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
- **逾時語意以單一計時器還原**:`waitFun` 預設 attemptNum 200、週期 1000 ms,第 201 個週期仍未成立才 reject 字串 `'exceeded attemptNum'`,即 201000 ms;新實作一個 `setTimeout(201000)`.逾時處不需再查 `online`(等待者只存在於 offline 期間,任何上線已喚醒並清除計時器,該分支不可達,已刪).`clear()` 後仍在等待者與修前相同,等到逾時才 reject,計時器仍拖住行程至多 201 秒(修前之 `setInterval` 亦然).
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

