# 規則帳本:選項、日誌與事件

本檔為 `rulebook.md` 之分冊(2026-12-26 起,只搬移),總說明與〈分冊索引〉見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依〈分冊索引〉找到所在之檔.

### R-OPT-01 `WPubsubServer` 之安全相關與寫入目標 opt 給了而無效即拒絕建構

- 規則:opt 一律經 wsemi `getOptReader` 讀(須一般物件、只讀自有屬性、每鍵一次),全部檢測先於任何副作用(`new Level`、`listen`).`port`(監聽埠,`rd.strictInt` `{ use: 'port' }`)、`tokens`(安全:空陣列＝不驗證)、`storage`(持久化寫入目標)、`host`(R-OPT-06)、`maxSubscriptions`(R-BROKER-06)與 `maxMessageBytes`(R-BROKER-11)用嚴格讀取,給了而無效即同步 `throw`(非一般物件之 opt 亦拒).`tokens` 之元素由 `copyTokens`(wsemi `chkValues` 種類 `S1`)逐一驗(非空原始字串;稀疏位置不合;存取器元素不呼叫而拒),集合 `stTokens` 取檢測當下之副本,`authenticate` 之「是否驗證」(`stTokens.size === 0`)與查詢皆只用此副本,不得讀呼叫端之陣列.**不得**改回「讀不到／型別不對即當成未給」——預設 `[]` 代表全部放行(修前 `tokens: 'abc'`、`['']`、`[undefined]`、`123` 皆全部放行,實測).
- 維持之行為(不得改變):`tokens` 未給、`undefined`、`null`、`[]` 皆允許所有連線(2026-12-24 起啟動時另提示一次,R-AUTH-02);建構時白名單為空者其後呼叫端改寫該陣列亦不影響.
- 2026-12-04 收嚴:建構時非空者其後清空該陣列仍須驗證(修前 `tokens.length = 0` 即全部放行;外審指出,實測屬實).
- 訊息(固定詞彙、不帶值):`invalid opt: must be a readable object`、`invalid opt.tokens: must be an array of non-empty strings`、`invalid opt.tokens[i]: must be a non-empty string`、`invalid opt.tokens[i]: must be a readable value`(存取器元素)、`invalid opt.tokens: must be a readable array`(`length` 不可信)、`invalid opt.storage: must be a non-empty string`、`invalid opt.storage: must not contain a NUL character`、`invalid opt.tokens[i]: must be a well-formed string`(R-CLIENT-13).
- 盤點(2027-01-02 重核):Grep `get\(opt` 於 `src/`(須 0);Grep `rd\.strict\(` 於 `src/`(須 8:server 2 處 `host`、`tokens`;client 6 處 `url`、`token`×2、`clientId`×2〔第 2 次為字串格式之檢查,值取自同一快照〕、`handleMessage`);Grep `rd\.strictPath\(` 於 `src/`(須 1:server `storage`);Grep `rd\.strictInt\(` 於 `src/`(須 6:兩處 `port`、兩處 `maxMessageBytes`、server `maxSubscriptions`、`stallTimeoutMs`);Grep `getOptReader\(` 於 `src/`(須 4:server 1、client 1、`WPubsubClientComu` 2(建構與每次呼叫)).
- 站點:`src/WPubsubServer.mjs` `copyTokens`、`getOptReader`/`rd.strict` 段、`authenticate`.
- 測試:`test/api-opt.test.mjs` R-OPT-01a(21 種無效 `tokens`,含不拋錯之存取器元素〔斷言呼叫 0 次〕)、01b(opt 非一般物件、`tokens` 存取器拋錯)、01c(未給/`undefined`/`null`/`[]` 放行)、01d(白名單)、01e(建構時 `[]` 其後改寫)、01f(建構時非空、其後清空)、02a(`storage`);無效案另斷言不開啟資料庫(攔 `Level.prototype.open`)、不監聽.

### R-OPT-02 全部 opt 鍵之讀法(全集與判定)

| 入口 | 鍵 | 讀法 | 無效時 | 判定 |
|---|---|---|---|---|
| server | `tokens` | `rd.strict`＋`copyTokens` | 拒絕建構 | 安全相關(已套) |
| server | `storage` | `rd.strictPath`,`abs: true`:非空字串且不含 NUL 字元,檢測後轉為絕對路徑(R-ARCH-06) | 拒絕建構 | 寫入目標(已套) |
| server | `port` | `rd.strictInt` `use:'port'` | 拒絕建構 | 決定服務開在何處(主控 2026-12-04 裁示,K3 例外;已套) |
| server | `maxSubscriptions` | `rd.strictInt`,`min: 0`,預設 1000(可為數字字串) | 拒絕建構(`invalid opt.maxSubscriptions: must be a non-negative integer`);未給／`undefined`／`null` 取 1000,`0` 不限 | 已套(2026-12-17 ps1280,R-BROKER-06):安全相關(GHSA-7rcr-g932-x8pv),改預設或靜默改不限即失去防護 |
| server | `maxMessageBytes` | `rd.strictInt`,`min: 1`、`max: 2147483647`,預設 104857600(可為數字字串) | 拒絕建構(`invalid opt.maxMessageBytes: must be an integer from 1 to 2147483647`);未給／`undefined`／`null` 取預設,無「不限」 | 已套(2026-12-24,R-BROKER-11):安全相關,靜默改預設會使使用端以為較小之上限已生效 |
| server | `stallTimeoutMs` | `rd.strictInt`,`min: 1`、`max: 2147483647`,預設 20000(可為數字字串) | 拒絕建構(`invalid opt.stallTimeoutMs: must be an integer from 1 to 2147483647`);未給／`undefined`／`null` 取預設,無「不檢查」之值 | 已套(2027-01-02,R-BROKER-15):處置同本套件其他上限類選項 |
| client | `url` | `rd.strict`＋`chkUrl`(R-OPT-04) | 拒絕建構 | 安全相關:憑證與訊息送往處;改預設會靜默改連 localhost(已套) |
| client | `token` | `rd.strict`,字串且 UTF-8 ≤ 65535 位元組(`''` 有效;`isstr`＋`chkByteLen`) | 拒絕建構(`invalid opt.token: must be a string of at most 65535 bytes`,非字串與超長同一訊息、不含值) | 安全相關:憑證(已套);長度上限 2026-12-12 ps1091(R-CLIENT-05):`token` 進 CONNECT 封包之 username 欄,超長者無法編碼 |
| client | `port` | `rd.strictInt` `use:'port'` | 拒絕建構 | 決定憑證送往何處(主控裁示;已套) |
| client | `clientId` | `rd.strict`＋`chkClientId`(非空字串、不含 `+`／`#`／`/`、UTF-8 ≤ 65523 位元組) | 拒絕建構(`invalid opt.clientId: must be a non-empty string without +, # or / of at most 65523 bytes`);未給／`undefined`／`null` 自動產生 `cl-<id>` | 已套(2026-12-11 ps927b,主控裁示 R5a;長度上限 2026-12-12 ps1082,理由見 R-CLIENT-04):clientId 決定收件 topic `wpubsub/res/<clientId>`(R-COMU-08)與持久 session(R-SESS-01),寬鬆讀取會靜默改用隨機 id 而失去離線補收;修前為 `rd` 寬鬆讀取、無效者自動產生 |
| server | `host` | `rd.strict`,非空字串 | 拒絕建構(`invalid opt.host: must be a non-empty string`) | 已套(R-OPT-06):決定服務開在何處;未給／`undefined`／`null` 監聽全部介面 |
| client | `handleMessage` | `rd.strict`,函數(`isfun`;次於 `url`、`port`、`token`、`clientId`) | 拒絕建構(`invalid opt.handleMessage: must be a function`;給了而未給 `clientId` 者 `invalid opt.handleMessage: must be used with opt.clientId`) | 已套(2026-12-16,R-HANDLE-01):決定確認時點,寬鬆讀取(無效改「收到即確認」)使訊息於處理中靜默遺失 |
| `WPubsubClientComu` | `handleMessage` | `rd.status(...) !== 'absent'`(先於建立 `WPubsubClient`) | 給了即拒絕建構(`invalid opt.handleMessage: must not be given to WPubsubClientComu`;含函數與讀取拋錯) | 已套(2026-12-16,R-HANDLE-01) |
| client | `maxMessageBytes` | `rd.strictInt`,`min: 1`、`max: 2147483647`,預設 104857600(可為數字字串) | 拒絕建構(`invalid opt.maxMessageBytes: must be an integer from 1 to 2147483647`);未給／`undefined`／`null` 取預設 | 已套(2026-12-29,R-CLIENT-12):與伺服器端同鍵同規則 |
| server、client | `tokens` 各元素、`token`、`clientId` 之字串格式 | `chkWellFormed`(次於各鍵原有之檢查) | 拒絕建構(`… must be a well-formed string`) | 已套(2026-12-29,R-CLIENT-13) |
| client | `timeReconnect` | `rd.int` 1~2147483647 | 改 2000 | 刻意不套:只影響重連間隔(超過上限者 Node 以 1 ms 重連,故設上限) |
| server、client | `debug`、`funLog` | `getOptReader` 內建 | 視為未給 | 警告出口,固定詞彙不帶值;server 無寬鬆鍵,`debug` 只供未宣告鍵之提示(R-OPT-07),`funLog` 另為啟動提示之出口(R-AUTH-02) |
| `WPubsubClientComu` | 入口以 `getOptReader` 取一次快照(每鍵只讀一次),`rd.pick(keysOptClient)` 由快照組出只含 `keysOptClient` 之新物件交給 `WPubsubClient`;本層另由同一快照讀 `timeout`、`token` | `rd.int`(timeout,預設 300000)、`rd`(token,字串) | timeout 無效改預設;其餘由 `WPubsubClient` 依各鍵規則處置(讀取拋錯之鍵以同樣拋錯之存取器表示) | 已套(2026-12-29):兩層各讀一次者,存取器每次給不同值時,連線所用之 `token` 與遮罩所用者不同;`timeout` 為執行參數(K3) |
| `WPubsubClientComu` | `optReq`(第 4 參數) | `getOptReader` 讀 `timeout`、`onTrace` | timeout 無效改用建構值;onTrace 非函數視為未給 | 每次呼叫覆蓋建構 `opt.timeout` |
| `WPubsubClientComu` | 建構 `serviceName`、`funcs`(位置參數,非 opt) | `isestr`/`isearr` | `'[empty]'`/`[]` | 刻意不套:設計為「允許只當 client 調用」,與驗證無關;唯 `serviceName` 以 `wpubsub/` 開頭者同步拋 `invalid serviceName: must be a string not starting with wpubsub/`(R-COMU-08,2026-12-11) |
| `WPubsubClientComu` | `reqServiceFunc` 之 `serviceName`、`func`(必須參數,非 opt) | `isestr`＋不含 `+`／`#`;`serviceName` 另不得以 `wpubsub/` 開頭 | reject 固定訊息 | 已套(R-COMU-07、R-COMU-08):無效會使 topic 被 broker 拒收並無限重連;保留前綴者可組出他人之收件 topic |

- 非一般物件之 `opt`(類別實例、原型帶設定、`Map` 等)自 2026-12-04 起於兩建構子一律拒絕(因各有 strict 鍵);修前以 `lodash get` 讀(含繼承屬性).
- worker 版:引數經結構化複製傳入 worker(類別實例變一般物件而被接受、函數如 `funLog` 於主執行緒拋 `DataCloneError`);建構於 worker 內拋出時,主執行緒收 `error` 事件(訊息同上),其後呼叫以同一訊息 reject(實測,試建之 `w-pubsub-client.wk.umd.js`).
- 測試:`test/api-opt.test.mjs` R-OPT-02b(server port 有效值與未給/null)、02c(client 寬鬆鍵之 `opt.debug` 警告、不帶值;2026-12-11 起寬鬆鍵只剩 `timeReconnect`)、T-OPT-CID-01(`clientId` 給了而無效之 13 種值、存取器拋錯、`WPubsubClientComu` 提供者與僅調用者各 1,皆同步拋 V19 訊息且不連線)、T-OPT-CID-02(未給／`undefined`／`null` 自動產生 `cl-` 開頭,有效者含 `:`、`-` 原樣使用)、T-OPT-CID-03(兩建構子:65523 位元組之 `clientId` 以原值連線、65524 位元組同步拋 V19 訊息且不連線)、`test/unit-chk-client-id.test.mjs` T-CID-01~03(`chkClientId` 單元:無效值、有效值、65523／65524 邊界之單與多位元組)、03a(client `url`/`token`;`token` 之拒絕訊息 2026-12-12 ps1091 起為 `invalid opt.token: must be a string of at most 65535 bytes`,長度上限之案見 `test/api-token-limit.test.mjs` T-TOKEN-01~04)、03b(client opt 非一般物件)、03c(client 有效值與 port 未給/null,以實際 TCP 連線目標驗)、03d(`timeReconnect` 上限)、04a/04b(兩建構子之無效 `port`,15 種)、05a~f(R-OPT-04).
- 變異(30 項皆殺):`tokens`/`storage`/`url`/`token`/兩處 `port` 改寬鬆讀取、拿掉元素檢測或索引、拿掉埠範圍或 `timeReconnect` 上限、改 `timeReconnect` 預設、opt 先展開再讀、白名單判定恆真、是否驗證改讀呼叫端原陣列、檢測前開啟資料庫、`chkUrl` 各檢查逐項拿掉、不改寫 `ssl`/`tls`(該改寫已於 2027-01-02 移除,R-OPT-04).

### R-OPT-04 client 之 `opt.url` 須恰為 `<協定>://<主機>`(2026-12-04,ps894b)

- 規則:協定限 `mqtt`、`mqtts`、`tcp`、`ssl`、`tls`、`ws`、`wss`(不分大小寫);主機為名稱(含 Unicode 字母、數字、`.`、`-`、`_`)、IPv4 或 `[IPv6]`;不得帶帳密、埠、路徑(含尾端 `/`)、查詢、錨點、空白.檢查先於任何連線,訊息固定詞彙不回顯 url:`… must use one of the protocols …`、`… must not contain user info (use opt.token)`、`… must be <protocol>://<host> without port, path, query or hash (use opt.port)`.連線字串以 `${url}:${port}` 原樣交給 mqtt.js,不改寫協定(2027-01-02 起;原把 `ssl`/`tls` 改為 `mqtts`).主機為 `[IPv6]` 者另給 mqtt.js 之 `transformWsUrl`,由原主機組出 WebSocket 之網址:mqtt.js 取自網址之主機不帶方括號,用以組網址即無法解析;不經 WebSocket 者 mqtt.js 不呼叫它.
- why(實測,mqtt 5.16.1,本套件以 `${url}:${port}` 組字串):不認得之協定(`ftp`、`http`、`wx`)靜默改明文 `mqtt`;`user:pass@` 覆蓋 `opt.token`;只夾帶埠者被忽略或變形(`ws://h:9001` 路徑成 `/:9001`);尾端 `/`、路徑、`?`、`#` 使 `opt.port` 失效,改連 url 內之埠、無者連 1883(ws 連 80);`?clientId=` 覆蓋 clientId;無 `//` 之 `'localhost'` 連往主機 `"<port>"`.mqtt 5.16.1 之瀏覽器版只認 `mqtts`、`wss` 為加密,`ssl://`、`tls://` 退回明文 `ws`,故當時改寫協定;5.18.1 之四種建置檔對 `mqtts`、`ssl`、`tls`(不分大小寫)、`wss` 皆以 `wss` 連線(2027-01-02 實跑),改寫已無作用而移除.
- 協定清單依據:mqtt.js 於 Node 註冊 `ws`、`wss`、`mqtt`、`tcp`、`ssl`、`tls`、`mqtts`(`mqtt/build/lib/connect/index.js` `protocols`);小程式用之 `wx`、`ali` 系不收;`+unix` 與 `host:port` 組法不相容,不收.升 mqtt 時須重核此清單,瀏覽器版之安全協定清單由 R-OPT-05f 釘住(轉紅即須恢復改寫).
- 盤點:Grep `protocolsUrl|chkUrl\(url\)` 於 `src/WPubsubClient.mjs`(清單 1 處、呼叫 1 處且在 `rd.strict('url'` 之後、`mqtt.connect` 之前);Grep `mqtt\.connect\(` 須 1;Grep `transformWsUrl` 於程式碼區須 2(定義、主機為 `[IPv6]` 者交給 mqtt.js).
- 測試:R-OPT-05a(協定)、05b(帳密;訊息不含帳密)、05c(形式 18 種)、05d(有效寫法連往其主機與 `opt.port`)、05e(7 種協定各以其傳輸方式抵達本機收訊端:`mqtt`/`tcp` 送含 token 之 CONNECT、`mqtts`/`ssl`/`tls`/`wss` 送 TLS 交握、`ws` 送升級請求)、05f(已安裝之瀏覽器版各建置檔對 `mqtts`、`ssl`、`tls`、`wss` 皆以 `wss` 連線)、05g(主機為 `[IPv6]` 者 7 種協定各抵達該主機之 `opt.port`,`ws` 收到升級之 `GET`).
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

- 轉交時不重複提示:`WPubsubClientComu` 只把 `WPubsubClient` 宣告之鍵(`rd.pick(keysOptClient)`)交給它,`timeout` 與未宣告之鍵不在其內,故後者不會再提示(2026-12-29 起;原以套件內部之 `optForwarded` 登記轉交之物件,已移除).同一物件其後直接交給 `WPubsubClient` 者照常提示.
- 盤點:Grep `getOptReader\(` 於 `src/`(4 處呼叫皆須帶 `known`);Grep `new WPubsubClient\(rd\.pick\(keysOptClient\)\)` 於 `src/WPubsubClientComu.mjs`(須 1);Grep `optForwarded` 於 `src/`(須 0).
- 測試:`test/api-server-limits.test.mjs` T-KNOWN-01~04(四個入口之未宣告鍵各提示一次、宣告之鍵皆不提示、未給 `debug` 不提示、轉交不重複);快照見 `test/api-comu-opt.test.mjs` T-COPT-01(每鍵只讀一次,存取器可列舉與否)、02(連線與遮罩用同一份 `token`)、03(讀取拋錯之鍵)、04(`opt` 非一般物件).

### R-LOG-01 console 之輸出不含連線憑證

- 規則:`src/` 之 `console.log` 不得輸出 `opt.token`、含帳密之 `opt.url` 或連線 options.現有站點(2026-12-29 重核共 6 處,皆在 `WPubsubClientComu.mjs`;判定:皆不輸出,故未套遮罩):`encodeOutput`(不可序列化之固定詞彙與本地 func 名,非線上傳入之 func)、`procSubscribe` 之 `catch`(本端 func 組出之 topic 與錯誤,超長或格式不正確之 topic 不帶入;mqtt 之 Error 不帶連線 options)、`procSubscribe(topics)` 之 `catch`、`procInput` 之回應發布失敗、`inner.onMessage` 內 `procOutput` 與 `procInput` 之 `catch`(固定詞彙;`invalid mode` 已不帶值).用戶端與伺服器端之訊息解析錯誤自 2026-12-29 起不輸出(其訊息帶內容片段,R-MSG-01).監聽器出錯之診斷輸出(R-EVENT-03、04)不經此類 `console.log`:由 wsemi `getDiag` 只輸出固定 label 與 `{ errType, errCode }`.範圍外:以環境變數 `DEBUG` 開啟第三方 `mqtt`/`mqtt-packet` 之除錯輸出時會含 token(其函式庫行為).`url` 帶帳密者已於建構時拒絕(R-OPT-04).
- 盤點:Grep `^\s*console\.log\(` 於 `src/`(不含 JSDoc 範例與註解),站點須恰為上列 6 處(2026-12-29 重核).
- 測試:`test/api-opt.test.mjs` R-LOG-01(訂閱失敗、無效訊息、連線被拒,輸出皆不含 token;無效 mode 不得回顯值).

### R-EVENT-01 伺服端事件之監聽器彼此隔離(2026-12-09 新增,排程第 1024 項第 1 批)

- 規則:`WPubsubServer` 之對外事件(`server-listen`、`server-error`、`broker-error`、`client-in`、`client-out`、`client-error`、`subscribe`、`publish`)一律經本地 `emit`(wsemi `evEmit`,通知型)派發:一監聽器同步拋錯或回傳之原生 Promise 被 reject,其餘照呼叫,broker、server 與其後之收發照常;全部正常時順序、引數、`this`、`once` 與原 `ev.emit` 相同.隔離以回傳物件之 `emit` 未被覆寫為前提(`evEmit` 之契約,用戶端亦同):使用端覆寫 `emit`(如記錄用之轉呼叫)者,每事件整次呼叫該 `emit`——同步拋錯仍攔下並通報,但中止其後之監聽器,async 拒絕不被觀察;本套件不改用 `evEmit` 之內部匯出繞過.broker 啟動流程(`pmStart`)之 `.then` 另有拒絕分支銷毀 socket(防線:`evEmit` 不外拋,現行不可達),使啟動失敗時連線不停在暫停狀態、`clear()` 可結束.
- why:派發位置在 aedes、net 之回呼內,監聽器拋錯原成 uncaughtException 而結束行程,其後之監聽器亦不呼叫;啟動失敗路徑(`.catch` 內派發)另使 `pmStart` reject:使用端有全域攔截者 socket 停在 open、`clear()` 以拋出值 reject(修前實測).
- 盤點:Grep `ev\.emit\(` 於 `src/WPubsubServer.mjs`(須 0);Grep `^\s+emit\('` 於該檔(2026-12-29 重核須 15:`client-in`、`client-error`、`subscribe`、`publish`、`client-out`、`server-error`、`server-listen` 各 1,`broker-error` 8〔含保留訊息、遺囑與清理之失敗〕).
- 站點:`src/WPubsubServer.mjs` 之 `emit`、上列各派發處、`pmStart.then` 兩分支.
- 測試:`test/api-listener-isolation.test.mjs` R-EVENT-01a~h(各事件;子行程以 Node 預設行為驗:第一監聽器拋錯、第二照收、行程不結束、其後收發照常)、01b-trap(`client-in`,使用端有全域攔截時該連線仍完成)、01i／01i-trap(啟動失敗:連上之 socket 被關閉、`clear()` 完成且之後該埠不再監聽;後者含使用端之全域攔截).連續發布之事件(01e)比對內容與次數,不比先後(R-BROKER-05 不保證順序).子行程情境在 `test/tools/childListenerThrow.mjs`.

### R-EVENT-02 用戶端事件之監聽器彼此隔離(2026-12-09 新增)

- 規則:`WPubsubClient` 之對外事件(`connect`、`reconnect`、`message`、`error`、`offline`、`close`、`end`;`WPubsubClientComu` 回傳同一物件)一律經本地 `emit`(`evEmit`,通知型)派發.套件內部之通知(喚醒等待上線者、服務調用之收訊)不經事件物件(R-EVENT-06),且排在對外之 `connect`、`message` 之前.
- why:mqtt.js 之回呼內派發,監聽器拋錯原成 uncaughtException;`message` 之 QoS 0/1/2 皆然.
- 盤點(2026-12-29 重核):Grep `ev\.emit\(` 於 `src/`,去除註解後須 0;Grep `^\s+(emit|emitBeforeReconnect)\('` 於 `src/WPubsubClient.mjs`(須 7:`emit` 之 `connect`、`message`、`error`、`close`、`end`,`emitBeforeReconnect` 之 `reconnect`、`offline`);Grep `wpc\.emit\(` 於 `src/`,去除 JSDoc 後須 0.
- 站點:`src/WPubsubClient.mjs` 之 `emit`、`emitBeforeReconnect` 與 `client.on(…)` 各回呼.
- 測試:R-EVENT-02a~f(各事件)、02g-q0／q1／q2 及其 `-trap`(`message` 每次拋錯,3 則皆送達其後之監聽器;另以 server 端所見之訂閱與發布 QoS 證明各 QoS 確實走到).

### R-EVENT-06 內部運作不依賴對外事件物件之監聽(2026-12-29 新增,ps1765)

- 規則:本套件不在回傳給使用端之事件物件上掛任何監聽器,亦不以派發事件於其上之方式通知自己.等待上線以內部之 `waiters`(R-CLIENT-10),服務調用之收訊與連線狀態以 `clientInner` 之 `onMessage`、`onOffline`、`onSessionNone` 掛鉤(`src/clientInner.mjs`,`WeakMap`,不在事件物件上加屬性).故使用端移除任一事件之全部監聽器後,等待上線、收訊、服務調用、重連、`clear()` 照常;使用端自行 `emit('message', …)`、`emit('connect')`、`emit('__online__')` 者只送達自己之監聽器,不觸發內部處理.
- 對外事件之內容、次數、時機不變.`procFun` 為回覆型事件,移除其監聽器者依 R-COMU-09 回覆固定訊息,屬規格.
- why:原以事件物件之內部事件名喚醒等待者、以 `message` 監聽器收服務調用之訊息:使用端移除監聽器後等待者與服務調用無法了結,自行派發者被當成收到之訊息.
- 盤點:Grep `wpc\.(on|once)\(` 與 `ev\.(on|once)\(` 於 `src/`,去除註解與 JSDoc 後須 0;Grep `inner\.on(Message|Offline|SessionNone)( =|\()` 於 `src/`(掛上 3:`WPubsubClientComu`;呼叫 3:`WPubsubClient`,各帶存在判定).
- 站點:`src/clientInner.mjs`、`src/WPubsubClient.mjs`(`waiters`、`inner` 之三個掛鉤)、`src/WPubsubClientComu.mjs`(`inner.onOffline`、`inner.onSessionNone`、`inner.onMessage`).
- 測試:`test/api-internal-events.test.mjs` T-IEV-01~03(三個類別之每個公開事件名各做一次「移除全部監聽器後功能照常」)、04(自行派發 `message`)、05(自行派發 `connect`、`__online__`)、06(移除全部監聽器後之 `clear()`).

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
