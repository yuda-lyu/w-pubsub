# 規則帳本:服務調用、session 與訊息處理

本檔為 `rulebook.md` 之分冊(2026-12-26 起,只搬移),總說明與〈分冊索引〉見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依〈分冊索引〉找到所在之檔.

### R-COMU-01 `reqServiceFunc` 須於發布前登記等待者(2026-12-02 新增)

- 規則:服務端之回應可能先於請求之 `publish` 確認(QoS 2 之 PUBCOMP)到達(負載下 LevelDB 寫入變慢,或被調用之服務即為自己),`procOutput` 以 `waits.get(id)` 找等待者;若等 `publish` 完成後才登記,該回應被視為無等待者而丟棄,請求永不返回.故 `waits.set(id, settle)` 須在 `send()` 呼叫**之前**;送出失敗經 `settle(false, err)` 傳遞(R-COMU-10).**不另掛空 `catch`**(2026-12-06 移除原 `pmm.catch(() => {})`,其註解所稱之 `await pmm` 已不存在):`pmm` 之處理者(`pmTimeout` 內之 `Promise.race`,或 `timeout=0` 時之呼叫端)皆於 `reqServiceFunc` 同一次同步執行內掛上(函式內無 `await`),而 `pmm` 最早之 reject 來自 `send()` 之 `catch` 或 message 事件,皆晚於此;證據:移除後全套 123 passing,`R-COMU-06p`(含 `timeout` 為 `0` 與 `8000`、自己提供之服務立即 reject)無未處理之拒絕,且植入 `pmm.then(() => {})`(派生 Promise 無處理)之對照變異使 `R-COMU-06p` 轉紅(測試有鑑別力).
- why:修前於 `.then` 內才登記,實測(PUBCOMP 延後 500 ms)5 秒內 `reqServiceFunc` 無結果,為高負載下之偶發懸置.
- 盤點:Grep `waits\.set\(` 於 `src/`,須恰 1 處且位於 `send` 之定義與呼叫之前.
- 站點:`src/WPubsubClientComu.mjs` 之 `reqServiceFunc`(`settle`、`waits.set`、`send`);登記在等待上線、`ensureInbox`(R-COMU-08)與送出之前.
- 測試:`test/api-comu.test.mjs` R-COMU-01a(成功回應)、R-COMU-01b(失敗回應且無未處理之拒絕);以事件閘門扣住請求端之 PUBCOMP 直到回應已送達並被處理,修前紅(10 秒防懸置逾時)、修後綠.

### R-COMU-02 `funcs` 為空時不訂閱任何主題

- 規則:`procSubscribe` 以 `Array.isArray` 判是否為陣列(不得用 wsemi `isearr`:空陣列之 `isearr` 為 false,會包成 `[[]]` 而呼叫 `subscribe([])`,印出 `Invalid topic empty_topic_list`).`funcs` 入口之 `isearr` 判定無此問題(`[]`、`['']` 皆得 `[]`),維持.
- 盤點:Grep `Array.isArray` 於 `src/WPubsubClientComu.mjs`(須 1,位於 `procSubscribe`).
- 測試:`test/api-opt.test.mjs` R-COMU-02(`[]`、`['']`、未給、字串;記錄 `MqttClient.prototype.subscribe` 之引數只見探針、server 端只見探針訂閱,仍可調用他人服務).

### R-COMU-03 服務端之 resolve／reject 值以 JSON 可表示者原樣傳回(Error 轉一般物件、憑證遮罩;`pmConvertResolve` 刻意不套)

- 規則:`procInput` 以 `.then`/`.catch` 組 `{ state: 'success' | 'error', msg }`,**不改用** wsemi `pmConvertResolve`:該函數會把形似 `{ reason: 'cancelled' }` 者改判 `state: 'cancelled'`、`msg: ''`(其說明亦明載外部值勿以它分類),而調用端 `procOutput` 只認 `success`/`error`,將落入 `invalid response`／懸置.字串、`0`、`null`、一般物件等 JSON 可表示者原樣;任何深度之 Error 依 R-COMU-04 轉一般物件;拒絕值依 R-COMU-04 遮憑證.線上格式仍為 `{ state, msg }`,新舊版互通.
- 測試:`test/api-opt.test.mjs` R-COMU-03(含 `{ reason: 'cancelled', code: 7 }`、字串、`0`、`null`);直接套 `pmConvertResolve` 之變異此案紅(10 秒防懸置).`test/api-comu-rpc.test.mjs` R-COMU-04a~l、R-COMU-05i.

### R-COMU-04 傳輸值之編碼與憑證遮罩(2026-12-05 新增,排程第 901 項)

- 規則(2026-12-29 ps1765 補):`toWire(v, secrets)` 移至 `src/toWire.mjs`;**Error 之 `toJSON` 一律不呼叫**(不論深度,含 `toJSON` 所回傳之值內者):`JSON.stringify` 於呼叫 replacer 之前即對各值呼叫 `toJSON`,故 replacer 處理父層時回傳其淺層副本(`copyLevel`,每鍵只讀一次),副本內之 Error 已換成一般物件;祖先與其副本以 `path`、`copies` 對應,指回祖先之循環仍由 `JSON.stringify` 偵測而拋 `TypeError`,離開之層即移除.包裝值與 `JSON.rawJSON()` 所得者(`isWhole`)原樣交回,不取副本;`Object.prototype.toString` 之標籤可由值自訂,有自訂字串標籤者不得以標籤判定,須逐型別確認.自有鍵一律以 wsemi `setOwnKey` 寫入,鍵為 `__proto__` 者照一般自有鍵送達、不改動物件之原型.不含 Error 之值,輸出與直接 `JSON.stringify` 相同(新舊對拍 2 萬案,另帶自訂型別標籤者 2 萬案,皆 0 處不同;已知例外一種,見下列限制〔BigInt 包裝值〕).以下為原條文,站點與盤點以本輪重核者為準.
- 規則:`input`、resolve 值與 reject 值共用同一份 `toWire`:以 `JSON.stringify` 之 replacer,凡任何深度之 Error 先經 wsemi `maskDiagErr(e, getDiagSecrets({ values: [token] }))` 再轉一般物件.一般物件為「自有可列舉屬性(排除 `stack`)＋ `name`、`message`、`code`、`cause`、`errors`」;不傳 `stack`,呼叫端不重建 Error 實例.Error 之自定義 `toJSON`(如 AxiosError,回傳含 `stack` 與設定)一律不採用亦不呼叫(主控 2026-12-05 裁定維持:自有屬性含循環者,拒絕時退基本欄位、放在成功值內回 `invalid result`).**Error 之判定只有 `isRealError`**(`instanceof Error`,或內部標籤為 `[object Error]`／`[object DOMException]`,含跨 realm;主控 2026-12-05 裁定):只具字串 `name`、`message` 之一般物件或類別實例不是 Error,依 JSON 語意傳輸、放在成功值內不遮,放在拒絕值內仍受拒絕值之整份遮罩;不得改用 lodash `isError`(其鴨子型別使成功值內之類別實例之密碼類鍵被遮成 `***`).`maskDiagErr` 之遮罩副本仍為真正之 Error(wsemi 1.9.103 實測:一般、子類別、`AggregateError`、原型為 null、跨 realm、深層改走 `maskDiagCopy` 者皆是),故判定可對副本施行.同一 Error 於一次編碼內回同一個一般物件(`seen`),使指回祖先之循環(自指、互指、經一般物件指回)由 `JSON.stringify` 偵測而拋錯(依 R-COMU-05 退回基本欄位);不得靠遞迴到堆疊溢位——溢位可能發生於 `maskDiagErr` 內部而被其吞掉,送出截斷之巢狀內容,結果隨堆疊深度而異.拒絕值之頂層另整份經 `maskDiagErr`(含字串與非 Error 物件);input 與成功值之一般資料不遮,僅其中之 Error 走同一轉換.其餘值依 JSON 語意(`undefined`／函數／`NaN` → `null`、`Date` → ISO 字串、`Map` → `{}`).「Error → 一般物件」與遮罩為本套件自有之傳輸規則,不收進 wsemi.
- why:修前 Error 經 JSON 後成 `{}`(帶 `code` 者只剩 `code`),Error 之 message 與 `cause` 遺失;新規則使兩端一致且不傳 stack.憑證遮罩讓 Error 之 message 首次真正到達對方時不再帶出網址帳密與 broker token.自定義 `toJSON` 若採用,`stack` 照樣送出且 input／成功值內之 Error 完全不遮(ds901w 之初版即如此,2026-12-05 審計實測).
- 限制:自有屬性含不可序列化者之 Error(如帶循環之 `request` 屬性)依 R-COMU-05 處置.**`maskDiagErr` 不以只在類別原型存取器上之 `code`、`cause`、`errors` 判定需否遮罩**(wsemi 1.9.110;2026-12-09 經 RPC 實測):`name`、`message`、自有屬性皆無可遮者回原物件,`errToObj` 直接讀原型 getter,字串 `code`、非 Error 之 `cause`／`errors` 原樣傳出(其中之 Error 由 replacer 另行遮罩);任一處需遮而建副本時,該三者於副本上遮罩.屬 wsemi 之限制(其 JSDoc 已載),記於回饋,不在本套件繞過.訊息含憑證之 `DOMException`(1.9.108 時整個值傳不過去)自 wsemi 1.9.109 起遮罩後照傳 `name`、`message`、`code`(R-COMU-04o).跨 realm 之 `DOMException` 分支於 Node 無法構造,未測.
- 限制(2026-12-29 讀 wsemi 1.9.129 並實測):拒絕值之頂層遮罩由 `maskDiagErr` 進行,它不以 Error 之 `toJSON` 取值,但檢查「一般物件之 `toJSON`／`toString` 所回傳之內容」是否含憑證時,會呼叫該內容內 Error 之 `toJSON`(只作檢查,回傳值不送出);又逾其逐層處理深度者以複本代替,複本內之函數為字串 `'[Function]'`(故深層 Error 自有之 `toJSON` 鍵以該字串送達).屬 wsemi 之行為,記於回饋,不在本套件繞過.
- 限制(2026-12-29 實測,改前改後相同):循環經過一般物件而回到 Error(如 `e.cause = { x: e }`),且該 Error 含應遮罩之內容者,`maskDiagErr` 之遮罩副本以 `'[Circular]'` 取代循環處,故該值照常送達而非依 R-COMU-05 回固定訊息;不含應遮罩之內容者仍為固定訊息.深層而多重之此類循環,副本展開之層數隨當下可用之堆疊而異,同一輸入重複執行可能時而送達、時而為固定訊息.屬 wsemi 之行為,記於回饋.
- 限制(2026-12-29 實測,本套件自身,晚於 1.0.118 起):BigInt 之包裝值而沒有字串型別標籤者(`Object(1n)` 之原型被改換,或自有之 `Symbol.toStringTag` 為 `undefined`),其內建標籤與一般物件同為 `Object`,`isWhole` 認不出而送出 `{}`;直接 `JSON.stringify` 為拋錯(即應回固定訊息).一般之 BigInt 與 `Object(1n)` 不受影響.要精確判定,須對每個一般物件多試一次 `BigInt.prototype.valueOf`(非包裝值者拋錯),編碼耗時約為 3.5 倍(1 MB)至 7 倍(5 MB),故未採用.
- 讀遮罩結果之原型欄位者(升 wsemi 時逐一核對):`errToObj`(`Object.keys`、`name`、`message`、`code`、`cause`、`errors`)、`pickErrBase`(`name`、`message`、`code`)、`isRealError`(`instanceof`、內部標籤);盤點:Grep `maskDiagErr\(` 於 `src/`(須 3:`toWire.mjs` 1、`WPubsubClientComu.mjs` 2〔拒絕值頂層、不可序列化退路〕,結果只交給此三者與 `toWire`).
- 盤點(2026-12-29 重核):Grep `^function (isRealError|errToObj|isWhole|copyLevel|toWire)\(` 於 `src/toWire.mjs`(各 1);Grep `let pickErrBase|let encodeOutput` 於 `src/WPubsubClientComu.mjs`(各 1);Grep `getDiagSecrets\(` 於 `src/`,去除註解後須 1;Grep `isError\b` 於 `src/`(須 0);Grep `isRealError\(` 於 `src/`(須 3:定義、`toWire` 之 `conv`、不可序列化退路);Grep `setOwnKey\(` 於 `src/`(須 2:`errToObj`、`copyLevel`);以外來之鍵寫入一般物件者不得用 `o[k] = v`;`Array.isArray` 於 `src/WPubsubClientComu.mjs` 仍須恰 1(R-COMU-02).
- 以變數為鍵之寫入站點(2026-12-29 全 `src/` 盤點,Grep `\[[a-zA-Z.]+\] = `):`snapOptClient` 之 `r[k]`(k 為固定之宣告鍵)、`kpTopic[topic]`(鍵必含 `:`)、`WPubsubServer` 之 `persistenceInstance[name]`、`client[name]`(固定之方法名)與 `kpSeen[brokerId]`(`Object.create(null)`)、`client.duplicates[brokerId]`(aedes 之物件,鍵為 broker 之 id)——共 6 處,皆刻意不套:鍵非由對方決定,或物件無原型.
- 站點:`src/toWire.mjs`(`isRealError`、`errToObj`、`isWhole`、`copyLevel`、`toWire`)、`src/WPubsubClientComu.mjs`(`pickErrBase`、`encodeOutput`、`waitProc` 之成功與失敗、`reqServiceFunc` 之 `input`).
- 測試(2026-12-29 新增):`test/api-comu-wire.test.mjs`(埠 `listen(0)`)T-WIRE-01、02(`toJSON` 為自有屬性或在原型上,各於 8 種位置與 6 種位置:計次為 0、原 Error 不被改寫)、03(`toJSON` 會拋錯者與跨 realm 者照常)、04、05(`__proto__` 鍵)、06(循環仍得固定訊息)、07(不含 Error 者依 JSON 語意,含 `JSON.rawJSON()` 所得者與自訂型別標籤之包裝值)、08(每鍵只讀一次;同一物件於多處者每處各讀一次)、09(未配對之代理碼元往返相同)、10(自訂型別標籤之物件與 `Map` 等內建物件,其自有屬性內之 Error 亦同).
- 測試:`test/api-comu-rpc.test.mjs` R-COMU-04a(Error→`{name,message}`)、04b(TypeError＋code)、04c(AggregateError＋cause)、04d(resolve 內 Error)、04e(input 內 Error)、04f(監聽器同步拋 Error)、04g(拒絕值之字串、物件、Error 遮憑證,逐字比對)、04h(無 stack)、04i(Date／Map／undefined／NaN 之 JSON 語意)、04j(input 與成功值內之 Error 遮憑證、一般資料不遮)、04k(其他自有屬性保留)、04l(自定義 `toJSON` 之 Error)、04m(只具字串 name、message 之類別實例與一般物件不算 Error:input 與成功值逐字原值、拒絕值整份遮罩、不可序列化者回 `invalid reason`)、04n(跨 realm Error 與 `DOMException`)、04o(訊息含 token、網址帳密之 `DOMException` 於拒絕值、成功值、input、`cause` 與不可序列化退路皆遮罩後照傳含 `code`)、05f/05g(不可序列化與循環之 Error 退回 name/message;同一 Error 多次引用非循環者照常)、05l(一次編碼內同一 Error 只轉換一次、循環不靠堆疊溢位.**計次前提**(2026-12-08 起):只計本套件自身之呼叫(呼叫端為 `src/WPubsubClientComu.mjs`),不以屬性讀取次數推本套件之行為——相依之遮罩讀哪些屬性、讀幾次非本套件之規格.轉換以 `errToObj` 對 Error 之 `Object.keys` 計,逐一列出被轉換之 Error(每個恰一次;`errToObj` 改用他法列舉時單一 Error 案即紅,須同步改本案之計法);循環以本套件呼叫之 `JSON.stringify` 所拋為 `TypeError`(偵測到循環)而非 `RangeError`(堆疊溢位)驗.`seen` 之兩條登記〔原值、遮罩副本〕各有只有它抓得到之案——重複引用之**成功值**須有 message 含 token 之 Error〔遮罩副本與原值不同一〕,否則兩條登記同一鍵而分不出;成功值內之自指與互指亦各一案).

### R-COMU-05 不可序列化之 input／resolve／reject 以固定字串 reject(2026-12-05 新增)

- 規則:編碼失敗(BigInt、循環、`toJSON` 拋錯、讀取拋錯)不得懸置.`input` 於訂閱與發布前 reject `'invalid input: must be serializable to JSON'`(原為原生 `TypeError`);resolve 值改回報失敗 `'invalid result: must be serializable to JSON'`;reject 值為 `'invalid reason: must be serializable to JSON'`(詞彙依 dspec〈輸入參數之檢測機制〉§6 之序列化類 `serializable to JSON`).reject 值為 Error 而僅其屬性不可序列化者,退回 `{ name, message, code }`(只取字串或有限數).console 只印固定詞彙與本地 func 名(由 topic 查 `kpTopic`,不得用線上傳入之 `func`),不含值(V19、V20).
- 盤點:Grep `(Promise\.reject\(|msg: )'invalid (input|result|reason): must be serializable to JSON'` 於 `src/WPubsubClientComu.mjs`(須 3);Grep `is not serializable to JSON`(須 1,固定詞彙);Grep `encodeOutput\('(success|error)', (r|err), func\)`(須 2).
- 站點:`src/WPubsubClientComu.mjs` 之 `encodeOutput`(退路)、`core` 之 `func`(由 topic 查得)、`reqServiceFunc` 之 `input` 編碼.
- 退回基本欄位之 `code` 只取字串(含空字串)或有限數(含 `0`、負數、小數);`NaN`、`±Infinity`、物件、陣列、布林、`null`、BigInt、Symbol 與未給者不留(`pickErrBase`).
- 測試:`test/api-comu-rpc.test.mjs` R-COMU-05a~c(resolve)、05d~e(reject)、05f~g(Error 屬性不可序列化)、05h(input 且無 subscribe/publish)、05i(之後正常呼叫)、05j(console 只含本地 func 名)、05k(退回基本欄位時 `code` 之 15 種值:留與不留)、05l(同一 Error 只轉換一次,見 R-COMU-04).

### R-COMU-06 請求逾時、單一結局與清理(2026-12-05 新增)

- 規則:建構 `opt.timeout`(毫秒,`rd.int` `{use:'timer'}`)預設 `300000`,`0` 表不逾時;每次呼叫之 `optReq.timeout` 覆蓋,無效值依 K3 改用預設(`opt.debug` 時警告).起算於呼叫當下(涵蓋等上線、訂閱、發布、等回應),計時一律用 wsemi `pmTimeout`(不自寫 `setTimeout`／`Promise.race` 計時器),`timeout=0` 不包.逾時 reject 固定字串 `'request timeout'`(不傳 pmTimeout 之 Error,以免與服務端之 `code:'TIMEOUT'` 混淆).了結一律經 `settle`(R-COMU-10):當下即移除等待者、釋放等待上線之登記,其後不再送出,不自 unsubscribe.逾時由 `trace` 收到 `timeout` 事件時 `settle(false, 'request timeout')`,先於 `pmTimeout` 自身之 reject,亦先於使用端之 `onTrace`.`send()` 先 `await inner.waitOnline(job)`,上線且未了結才訂閱收件主題並送出(各請求自行等待,不由共用之訂閱代為等待,其登記才能隨該請求了結而釋放).`clear()` 先設 `bCleared` 並把 `waits` 內全部等待者 `settle(false, 'client cleared')`,並中止提供服務端之等待(R-COMU-09),再呼叫原 `clear`;其後呼叫立即 reject 同字串(常數 `msgCleared`),且此判定為 `reqServiceFunc` 之第一步(先於引數檢查、讀 `optReq` 與編碼;2026-12-29 ps1765),編碼期間(存取器、`toJSON` 內)才呼叫 `clear()` 者於編碼後再判一次.`optReq.onTrace` 觀察 `pmTimeout` 之 `start`／`timeout`／`settle` 事件(轉交使用者,事件物件凍結);包裝函數須把使用端回調之回傳值交還 wsemi `getTrace`,其 rejection 才會被忽略(不交還即成未處理之拒絕,Node 預設結束行程);`timeout=0` 時不呼叫.本次呼叫之無效值警告依 `optReq.debug`／`optReq.funLog`.
- 限制:逾時只代表呼叫端不再等,**不取消**服務端之執行;逾時當下已送出而未獲確認之請求,於 broker 保留本端 session 之重連後仍會送達(R-COMU-10 第 5 點).
- 盤點:Grep `pmTimeout\(` 於 `src/`(須 2,皆於 `WPubsubClientComu`:`reqServiceFunc` 與提供服務端之 `waitProc`);Grep `settle\(false, 'request timeout'\)`(須 1);Grep `(settle\(false, |Promise\.reject\()msgCleared\)` 於 `src/WPubsubClientComu.mjs`(須 3:`clear` 之了結、`reqServiceFunc` 之入口與編碼後);Grep `inner\.waitOnline\(job\)`(須 1,其後緊接 `job.done` 之判定);Grep `return onTrace \? onTrace\(e\) : undefined`(須 1).
- 站點:`src/WPubsubClientComu.mjs` 之 `timeoutDefault`(建構預設)、`reqServiceFunc`(每次呼叫之讀取、已 `clear` 者、`send`、`trace`、`pmTimeout`)、`wpc.clear` 之包裝.
- 測試:`test/api-comu-rpc.test.mjs` R-COMU-06a(200ms 逾時與事件序)、06b(每次呼叫覆蓋與 `0`)、06c(預設 300000 以假時鐘驗)、06d(無效值改用 300000)、06e(逾時後服務端才 resolve)、06f(無 broker 逾時後上線不發布)、06g(300000 計時器皆清除)、06h(等回應中 `clear()`)、06i(`clear()` 後呼叫)、06j(了結後不留等待者:以同 id 之到回應走無等待者路徑為證)、06k(多筆等待中 `clear()`)、06l(建構之 `timeout` 無效／`0`／數字字串與警告)、06m(`onTrace` 拋錯與 rejection)、06n(請求與回應之發布、兩端之訂閱皆 QoS 2)、06o(`timeout:1` 以 1 ms 啟動並 reject 固定字串;`timeout:0` 於服務端扣住回應期間不逾時、回應到即成功)、06p(自己提供之服務立即 reject／resolve、訂閱失敗、發布失敗、等回應中 `clear()`、逾時,`timeout` 為 `0` 與 `8000` 皆無未處理之拒絕;含自行收集 `unhandledRejection`,植入 `pmm.then(() => {})` 之對照變異轉紅);`test/api-publish-guard.test.mjs` T-PG-04(`clear()` 之後不論引數皆同一字串,不讀 `optReq`、不編碼)、05(編碼時 `clear()`)、16(收件主題已訂閱而離線:逾時者上線後不發布、未逾時者照常).

### R-COMU-07 必須參數、訂閱失敗與未知回應(2026-12-05 新增)

- 規則:`reqServiceFunc` 之 `serviceName`、`func` 須為非空字串且不含 `+`／`#`,組出之 topic 須 ≤ 65535 位元組;無效時於任何副作用前 reject,訊息固定、不回顯值:`invalid serviceName: must be a non-empty string without + or #`、`invalid func: must be a non-empty string without + or #`、`invalid topic: must be a non-empty string without + or # of at most 65535 bytes`;`serviceName` 以 `wpubsub/` 開頭另 reject `invalid serviceName: must be a string not starting with wpubsub/`(R-COMU-08).收件 topic 之訂閱失敗即 reject 該錯誤、不發布(2026-12-11 前為請求 topic 之訂閱).`procOutput` 先以 `id` 查 `kpPm`:有等待者且 `mode` 不為 `input` 時,凡 `func` 非字串、`mode` 不為 `output`、或 `output.state` 不為 `success`／`error`,一律 `pm.reject('invalid response')`(三種情形同一字串),不 console 回應內容、不 throw;`mode` 為 `input` 者照舊忽略,不得因此 reject 等待者(修前為自己請求之回送;2026-12-11 依 topic 分派後,只可能是他人直接發至收件 topic 之訊息);無等待者時維持原處理(驗證後非 output 者忽略、無效訊息由 message 處理端記錄:`func` 缺漏、空字串或非字串記錄 `invalid func`,`mode` 無效記錄 `invalid mode`).提供該 topic 之服務端(`procInput`)收到 `mode` 無效之訊息亦記錄 `invalid mode`.**2026-12-11 起訊息依 topic 分派**(R-COMU-08):收件 topic 上者只交 `procOutput`,其餘(請求 topic)只交 `procInput`(修前每則訊息皆交兩者,以「有無等待者／是否為服務端」區分記錄處);故 `procInput`(`:362`)只記錄請求 topic 上之 `invalid mode`,`procOutput`(`:490`)只記錄收件 topic 上無等待者之 `invalid mode`,兩處各管一種 topic、不互為備援.`invalid mode[${mode}]` 一律改為 `invalid mode`.
- 2026-12-29 ps1765 補:組出之 topic 格式不正確者 reject `invalid topic: must be a well-formed string`(R-CLIENT-13,次於長度);請求、回應之封包逾上限者依 R-CLIENT-12.
- 盤點:Grep `pm\.reject\('invalid response'\)` 於 `src/`(須 1);Grep `return Promise\.reject\('invalid (serviceName|func|topic):` 於 `src/WPubsubClientComu.mjs`(須 4:`serviceName`、`func`、`topic` 之長度與格式);Grep `invalid mode\[` 於 `src/`(須 0).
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

### R-COMU-10 已了結之請求不得再送出(2026-12-29 新增,ps1925)

- 規則:
  1. `reqServiceFunc` 每次呼叫只有一個了結點 `settle(ok, v)`(回應、逾時、`'connection lost'`、`clear()`、訂閱或發布失敗),先到者為準.了結當下**同步**設 `job.done`、自 `waits` 移除、呼叫 `job.release()`(移除該次等待上線之登記與約 201 秒之計時器),不經 `.finally` 等微任務.
  2. 交給 mqtt.js 前之最後判定只有 `deliver` 一處:等待上線(`waitOnlineJob`:喚醒後又已離線者續等,已了結者不等) → 判 `bCleared` → 判 `job.done` → `client.publish`,判定與交出之間沒有 `await`.故交出時必為上線,不會由 mqtt.js 之暫存代為等待上線.
  3. 已交出而未獲確認者記於 `sHeld`.重連之 CONNACK 為接受(`returnCode` 0)而 `sessionPresent` 為 `false` 時,先了結斷線前之等待者(R-SESS-01),再逐一 `client.removeOutgoingMessage(mid)`,不重送.`mid` 以 `client.publish` 之 `cbStorePut`(配置識別碼並存入暫存當下同步呼叫)取得.處置須在 mqtt.js 之 `packetreceive` 事件:mqtt.js 於該事件之後才重送暫存,全部重送並獲確認後才派發 `connect`.
  4. 一般 `publish` 與提供者之回應不在 `sHeld` 內,照常由 mqtt.js 重送.
  5. broker 保留 session 者**不移除**:broker 可能已記下該 QoS 2 識別碼,移除後該識別碼用於另一則時會被視為重複而不送達(aedes 2.1.0 實測:2 則只送達 1 則;無 session 者與不移除者皆 2 則).故此時逾時之請求仍會送達並執行一次;README 與 JSDoc 寫明「拒絕不代表沒有執行」.
- 時序(請求所處階段 × 重連後有無 session × 了結原因;欄為伺服器端收到該請求之次數,`前` 為斷線前已收到者):

| 斷線時之階段 | 無 session:等待中 | 無 session:逾時 | 有 session:等待中 | 有 session:逾時 | `clear()` |
|---|---|---|---|---|---|
| 斷線後才呼叫 | 1(取得回應) | 0 | 1(取得回應) | 0 | 0 |
| 收件主題訂閱中 | 0(reject 訂閱之錯誤) | 0 | 0(同左) | 0 | 0 |
| 尚未交給 mqtt.js | 0(`'connection lost'`) | 0 | 1(取得回應) | 0 | 0 |
| 已交出,PUBLISH 未到達 | 0(`'connection lost'`) | 0 | 1(取得回應) | **1**(第 5 點) | 0 |
| PUBLISH 已到達而未完成確認,或等待回應中 | 前 1(`'connection lost'`) | 前 1 | 前 1(取得回應) | 前 1 | 前 1 |

- 盤點(2026-12-29):Grep `job\.done = true` 於 `src/`(須 1:`settle`);Grep `client\.publish\(` 於 `src/`(須 1:`deliver`,其前最近之 `await` 為等待上線,其後有 `bCleared`、`job.done` 二判定);Grep `inner\.deliver\(` 於 `src/`(呼叫須 2:請求帶 `job`、回應不帶);Grep `await wpc\.publish\(` 於 `src/`,去除 JSDoc 範例後須 0;Grep `removeOutgoingMessage\(` 於 `src/`(須 1);Grep `waits\.(set|delete)\(`(各 1).
- 同形站點:`subscribe`、`unsubscribe`、一般 `publish` 與提供者之回應——**刻意不套**:沒有逾時等「先了結、後送出」之路徑,只由上線、`clear()` 或約 201 秒之上限了結(R-CLIENT-10),了結後不再繼續.
- 站點:`src/WPubsubClient.mjs`(`waitOnline`、`waitOnlineJob`、`sHeld`、`packetreceive`、`deliver`)、`src/WPubsubClientComu.mjs`(`waits`、`reqServiceFunc` 之 `job`、`settle`、`send`)、`src/clientInner.mjs`(`job` 之形狀).升級 mqtt 時須跑本規則之測試(依賴 `packetreceive` 之先後、`cbStorePut`、`getLastMessageId`、`removeOutgoingMessage`).
- 測試:`test/api-comu-settled.test.mjs`(埠 `listen(0)`)T-SET-01(上表全部 66 格,各格一案;經 `test/tools/cutProxy.mjs` 之轉送使連線停在指定階段後中斷,以伺服器端收到之內容為準、以後續請求為屏障)、02(有給 `clientId` 而 broker 已無其 session:請求不送往新伺服器端,同時未獲確認之一般發布照常重送)、03(CONNACK 被拒者不視為遺失 session)、04(於 `offline`、`close` 監聽器內呼叫者屬斷線期間才發出)、05(上線當下 `clear()`)、06(喚醒後隨即又斷線)、07(離線 100 筆逾時後登記與計時器皆已釋放)、08(了結當下即同步釋放)、09(逾時後才到之回應)、10(已獲確認之請求自 `sHeld` 移除:其識別碼其後由一般發布使用時,該發布照常重送).

### R-SESS-01 session 依 clientId 之有無而定;無 session 之重連使等待中之請求 reject(2026-12-11 新增,ps927b,主控裁示 R3a、R4b、R5a)

- 規則:
  - `WPubsubClient`(含 `WPubsubClientComu`)未給 `clientId`(未給／`undefined`／`null`)者以 `clean: true` 連線(自動產生 `cl-<id>`,短暫斷線期間之訊息不補收);給了有效 `clientId` 者 `clean: false`(持久 session,離線補收,R-PERSIST-01 不變).
  - `WPubsubClientComu` 於斷線當下(mqtt.js 之 `offline` 或 `close`,先到者;只在原為上線時記一次,先於對外事件)記下當時之等待者 id;其後重連之 connack 為接受而 `sessionPresent` 為 `false` 時,該等請求 reject 固定字串 `'connection lost'`(不待逾時,`timeout` 為 `0` 亦然);`sessionPresent` 為 `true` 者照常等待補收.斷線期間才發出之請求(含於 `offline`、`close` 監聽器內呼叫者)不在其內.判定依 `sessionPresent`,故**指定 clientId 而 broker 遺失 session**(如換 storage 重啟)者同樣 reject——為裁示 R4b 之一般化(以 broker 實際是否保留 session 為準,而非以有無 clientId 推論).
  - 內部掛鉤:`WPubsubClient` 於 mqtt.js 之 `packetreceive`(CONNACK 為接受而 `sessionPresent` 為 `false`)呼叫 `inner.onSessionNone()`(先於 mqtt.js 重送暫存,R-COMU-10)、於 `setOffline`(`offline`、`close` 監聽內)呼叫 `inner.onOffline()`,皆早於對外事件之派發;`inner` 經 `src/clientInner.mjs` 之 `WeakMap` 取得,不屬公開介面.
- why:修前一律 `clean: false`,未給 clientId 者每次產生新 id,結束後之 session 永不回來,broker 持續替其排隊他人之請求與回應(死 session 成長);改 clean session 後,自動 id 者斷線期間之回應不會再送達,等待者若不了結即懸至逾時(`timeout` 為 `0` 則永久).
- 風險(README 載明):`'connection lost'` 之請求可能已被服務端執行;重試非冪等之服務可能重複執行.
- 不做(主控裁示):不清理既有 storage 內之舊 session(R8a;README 建議升版時清空 storage);指定 clientId 而永不回來之死 session(R7a,state〈已知缺口〉).
- 盤點:Grep `clean: bAutoId` 於 `src/WPubsubClient.mjs`(須 1);Grep `inner\.onSessionNone\(|inner\.onOffline\(`(各 1,分別在 `packetreceive` 監聽、`setOffline` 內);Grep `setOffline\(\)` 於 `src/WPubsubClient.mjs`(須 2:`offline`、`close` 監聽之第一步);Grep `settle\(false, 'connection lost'\)` 於 `src/WPubsubClientComu.mjs`(須 1).
- 站點:`src/WPubsubClient.mjs`(`clientId` 之讀取與 `clean`、`packetreceive`、`setOffline`)、`src/WPubsubClientComu.mjs`(`idsLost`、`inner.onOffline`、`inner.onSessionNone`).
- 測試:`test/api-session.test.mjs`(埠 8777;以 `captureBroker` 讀 broker 之 client 與持久化之訂閱、`capturePersistence` 數排隊)T-SESS-01(未給者 `clean`、結束後不留訂閱;對照有給者保留)、02(未給之呼叫端結束後不被排入他人之請求與回應)、03(有給之呼叫端結束後只留收件 topic 之訂閱、不隨他人流量成長)、04(未給者短暫斷線期間之訊息不補收)、05(無 session 之重連使斷線前之等待者 reject `'connection lost'`,`timeout:0` 亦然;斷線期間發出者照常;對照有給者補收而不 reject)、07(有給 clientId 而 broker 已無其 session〔斷線期間移除其持久訂閱,重連之 connack `sessionPresent` 為 `false`〕:斷線前之等待者亦 reject `'connection lost'`,其後調用照常;殺「以有無給 clientId 推論」之變異)、08(未給 clientId 之提供者以 clean session 連線,結束後不留請求 topic 之持久訂閱、不被排入他人之請求;對照有給者保留).07、08 為 2026-12-11 外審補案;06 見 R-COMU-08.

### R-HANDLE-01 `opt.handleMessage`:處理函數了結且成功後才向 broker 確認(2026-12-16 新增,排程第 1282 項)

- 規則(需求:使用端把訊息處理完〔如寫入收件匣〕才確認,處理中當掉、斷線或處理失敗者由 broker 重送):
  1. 讀取見 R-OPT-02.未給、`undefined`、`null` 時不掛任何覆寫,收訊與確認時點(收到即確認)與前版相同.
  2. 給了才覆寫 mqtt.js 兩處掛點:`client.handleMessage`(呼叫處理函數,回呼後才確認)與 `client.options.customHandleAcks`(該封包須跳過者,於送 PUBREC、派發 `message` 前以錯誤回呼).依賴 mqtt 5.17.0 起之結構(5.18.0、5.18.1 核對仍成立〔後者之 `handlers/` 與前者逐檔相同〕;5.18.0 只改 QoS 1 給非 0 原因碼時直接回 PUBACK 而不派發,本套件以錯誤回呼跳過、不給原因碼,不受影響):`handlers/publish.js`(QoS 1:`customHandleAcks` → `message` → `handleMessage` → PUBACK;QoS 2:`customHandleAcks` → 記入 `incomingStore` → PUBREC;QoS 0:`message` → `handleMessage`)、`handlers/pubrel.js`(`message` → `handleMessage` → 刪記錄、PUBCOMP)、`client.js` 之封包佇列(前一封包回呼後才取下一個).升級 mqtt 時須跑本規則之測試.
  3. 引數與同一則 `message` 事件之值相同:`message` 監聽器以 `WeakMap`(封包 → `{ topic, message }`,非本套件格式者另有 `raw`〔R-MSG-01〕)記下,`handleMessage` 取用;取不到(該則被跳過)即回呼跳過標記.事件與處理函數各給一份副本:物件各一份(改寫事件物件之鍵不影響處理函數所得),`raw` 之位元組亦各一份(2026-12-29 ps1925;就地改寫互不影響),後者只在 `message` 監聽器與處理函數並存時多複製一次.`message` 為物件者仍為同一參照;同一事件之各監聽器共用同一物件.
  4. 回呼 mqtt.js 至多一次:成功且未 `clear()` 送確認;失敗或 `clear()` 後不確認、續處理下一封包(跳過標記 `errSkip` 以同一參照辨識,不對外派 `error`).失敗值經 `genReportListenerError`(R-EVENT-03)交出.
  5. 「呼叫開始時之連線仍是目前之連線」以呼叫開始時取得之 `client.stream` 比對(重連即換新物件).只有同一 stream、未 `clear()`、未銷毀之 QoS 1/2 失敗才排定斷線;QoS 0 只通報.
  6. 斷線時機(`planDrop`):**不立即**斷開.立即斷開時 broker 依原順序重送,恆失敗之則排在前面者,其後各則每次都隨連線被捨棄而永不處理(實測,T-HM-10 之 m1／m2 恆失敗案於立即斷線版紅).作法:該連線之處理函數了結後 200 ms 內沒有下一次呼叫即斷(`done()` 可能於 `callback` 內同步交付下一封包,已有呼叫進行中者不排定);持續收訊時自失敗起 `max(1000, 5×timeReconnect)` ms(上限 2147483647)後,於目前呼叫了結時(當下無呼叫者立即)**停止交付本連線其後之 QoS 1/2**(`endDrop`),200 ms 後才斷開——PUBACK 由 mqtt-packet 以 `cork`、次一輪 `uncork` 寫出,於 `callback` 之後同步 `destroy()` 會丟掉已成功者之確認(T-HM-17 於修前版紅);`close`、`clear()` 撤銷.
  10. 確認只送給「**目前連線已交付而尚未確認**」之同一則(`wmIds`:stream → messageId → 封包;同一則＝qos、topic、payload 皆同),且每一則至多一次;其他情形(連線已斷含尚未重連、目前連線尚未交付該則、已確認)一律不送,由 broker 重送後之呼叫確認.理由:前次(舊連線)呼叫其後成功時,mqtt.js 把確認送到目前連線而 broker 只認 messageId——(a) 同一 id 可能已用於另一則(aedes 1.2.0 每連線由隨機起點編號),確認即把未處理成功之訊息刪掉(T-HM-14 實測遺失);(b) 同一則送兩次確認,第二次同樣可能刪掉沿用該 id 之另一則;(c) 重連瞬間送出之確認可能正值 aedes 改寫重送紀錄(`aedes-persistence-level` 之 `#updateWithBrokerData` 先刪 by-id 鍵再寫)而被忽略.重送之呼叫正在處理中者,前次之成功仍確認之(處理時間逾連線存續者不致一再重送).確認後即自 `wmIds` 刪除該筆(2026-12-29 ps1765;原記為「已確認」之標記而留至連線結束,長時間之連線上隨訊息數增加).讀取處僅 `finish` 內一處:「無該筆」與「已確認」兩者皆判為不送,結果相同;該筆之封包與欲確認者不同一則時亦不送.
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
| T-HM-24 | H-07、H-08 | 確認後即刪除該則之紀錄(以攔截 `WeakMap` 取得紀錄表:處理中 1 筆、確認後 0 筆) |

- 刻意不測:keepalive 逾時(H-08 之一支):本套件未開放 keepalive,預設 60 秒,實測須逾 30～90 秒;以前置實測(keepalive 2 秒,逾時斷線、重連後本則再呼叫)與上列注入 keepalive 4 秒之實測為證,重送與確認之機制同 T-HM-11.worker 版(H-11)不入測試,以試建實測(函數無法結構化複製).
