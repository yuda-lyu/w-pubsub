# 規則帳本:機械變異檢查

本檔由 `rulebook_test.md` 於 2026-12-30 續拆(只搬移,標題與內容不變),索引見 `rulebook.md`.內文之「本檔」「上節」「下表」等為拆分前之說法.

以下各條原在 〈二、測試規則〉 之下.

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

#### 2026-12-31(fi1952,請求依是否已送出而了結、讀取引數期間清除、`settle` 事件之 `by`,相對 1.0.120 之改動行)

- 指令:`mutcheck.mjs <套件根> --base-dir <改前副本> --files <該檔> --bail --test-timeout 5000 --timeout-min 100 --test-files <測試檔>`,分兩檔各跑一次而未抽樣.測試檔:`WPubsubClientComu` 為 `api-comu-settled`、`api-comu-rpc`、`api-clear-waiters`、`api-session`;`WPubsubClient` 另加 `api-raw-payload`、`api-publish-guard` 於前.
- 首輪:`WPubsubClientComu` `killed 22/23 survived 1 timeout 0 invalid 0 base-reds 0 crash-only 0 lingered 8`;`WPubsubClient` `killed 33/38 survived 5 timeout 0 invalid 0 base-reds 0 crash-only 0 lingered 5`.
- 逾時者 0 項.使呼叫永不了結之變異,各案逐一等到單案時限,單案時限 20 秒且不給 `--bail` 者總時間超過該項之上限(71 秒)而記為逾時,45 項中有 14 項如此;單案時限取基準最慢一案(約 2 秒)之 2 倍餘並給 `--bail` 者,1～30 秒即以紅案現形.
- 逐項改回(以載入時改讀 `src` 之修改複本執行)8 項,皆轉紅:斷線時把全部等待者列入(25 案)、三個入口編碼後不再判是否已清除(各 2 案,T-PG-21)、複製與否只看監聽器數(T-RAW-07)、一律複製(T-RAW-06、07)、逾時由 `pm` 了結(T-SET-12)、逾時不給固定字串(36 案).
- 存活 6 項皆等價:

| 項 | 變異 | 等價之理由 |
|---|---|---|
| `inner` 之初值 `waitOnline`、`errMsgSize`、`deliver`(3 項) | 移除 | 建構函數內同步賦值,賦值前沒有讀取 |
| `inner` 之初值 `onSessionNone`、`onMessage`(2 項) | 移除 | 只以真假判斷讀取 |
| `end()` 對已了結者之 `return false` | → `true` | `settle` 續行者只再落定一次已定案之 promise;`bTimeout = end()` 於計時器到期時請求必未了結 |

#### 2027-01-01(ps1583,aedes 2.2.1、`storage` 定案、訂閱索引之補正,相對提交 `4a55eed` 之改動行)

- 指令:`mutcheck.mjs <套件根> --files <該檔> --test-timeout <毫秒> --test-files <測試檔>`,分兩檔各跑一次而未抽樣.`src/guardSubs.mjs`:`unit-guard-subs`,8000,加 `--inproc`.`src/WPubsubServer.mjs`:`api-will-sweep`、`api-server-storage`、`api-server-limits`、`api-broker-order`、`api-sub-limit`,15000,加 `--bail`,並預載[未給位址之監聽一律改為 `127.0.0.1`]之守門(`api-opt` 之 T-HOST-01 於該守門下必紅,故該檔只於重跑時以 `--grep` 併入).
- `src/guardSubs.mjs` 定稿(加 `--max 400`,未抽樣):`killed 256/258 survived 2 timeout 0 invalid 0 base-reds 0`.存活 2 項皆等價:`{ topics, touched: null }` 之 `touched: null` 刪去、清空時交給 `write` 之 `null` → `undefined`,兩者之讀取皆只判真假或用 `?.`.
- 定稿之首次為 `killed 196/200 survived 3 timeout 1`(258 抽 200),補寫入未完成期間之讀取(T-GSUB-08)與載入(T-GSUB-10);逾時者為 20 萬個用戶端之案(T-GSUB-04)於變異下互相排隊而耗盡記憶體,改為分批後由 T-GSUB-07、09 判殺.
- 其前一版 `killed 175/175 survived 0` 而仍有回歸(訂閱晚生效,見 R-BROKER-14):變異檢查只驗既有測試所及之行為,全殺不代表無回歸,改了資料路徑者先跑全套.
- 最早一版為 `killed 138/156 survived 18`,處置:
  - 14 項為[索引不留用過之主題與用戶端]未驗(空節點之移除、`own` 之刪除):補 T-GSUB-06.
  - 1 項(已接手者又讀一次資料庫)只影響讀取次數:補 T-GSUB-08.
  - 1 項(等待後再查是否已接手)引出缺陷:同一用戶端之取消與新增同時進行時,已取消之訂閱被放回索引.補 T-GSUB-07;定稿改為索引於呼叫當下更新,只有涉及同一過濾式之寫入才排隊.
  - 2 項(取消前先接手)為多餘之碼(原索引之移除只及於所給之過濾式),移除.
- 於首跑前依變異清單推得[去重集合不修剪]只使記憶體增加而無案可驗,先於 05e 補集合內容之斷言:不修剪、門檻 2 → 3 倍、`<=` → `<` 三種改法皆轉紅.
- `src/WPubsubServer.mjs`:`killed 61/71 survived 10 timeout 0 invalid 0 base-reds 0 lingered 1`.存活 10 項:
  - 補案 4 項,皆為既有案所涵蓋而未在所選測試檔內,以該檔重跑轉被殺:`storage` 之檢測說明 `'a non-empty string'` → `undefined`(`api-opt` R-OPT-02a);`protectDedupe` 對沒有 `brokerId` 之訊息(保留訊息)不呼叫原函數、少給引數共 3 項(`api-retained-error` T-RET-05、06).
  - 等價 6 項:

| 站點 | 變異 | 等價之理由 |
|---|---|---|
| `acceptConnect` | `callback(err, false)` 之 `err` → `undefined` | aedes `negate` 於未通過而無錯誤時同以 returnCode 5 拒絕,其自建之錯誤只交給 `done`;被拒之連線沒有 `client` 事件,兩者之差不外顯 |
| `acceptConnect` | `callback(err, false)` 之 `false` → `undefined` | aedes 判 `!err && successful`,`err` 必有值而不讀第二個引數 |
| `protectDedupe` | 各來源最大計數之初值 0 → 1、-1(2 項) | aedes 之計數自 1 起(`++broker.counter`),第一筆之後最大值皆等於該計數 |
| `protectDedupe` | 更新最大計數之 `>` → `>=` | 相等時為同值賦值 |
| `protectDedupe` | 水位設為 `counter - 1` → `counter - 2` | aedes 之條件為[水位 < 計數],兩者皆成立,隨即把水位設為該計數 |

#### 2027-01-02(待送資料沒有進度之連線、連線未獲接受之通知,改動行,不抽樣)

- `src/WPubsubClient.mjs`、`src/WPubsubClientComu.mjs`(`api-client-unaccepted`、`api-opt`、`api-comu-opt`,15000,`--bail`):`killed 35/36 survived 1 timeout 0`.存活者等價:`transformWsUrl` 之 `o.path` → `''`,`opt.url` 不收路徑(R-OPT-05c),其值恆為 `/`,經網址正規化後相同.
- `src/WPubsubServer.mjs`(`api-opt`、`api-server-limits`、`api-server-storage`):`killed 7/48 survived 37 timeout 4`,存活與逾時 41 項另以 `api-stall` 重跑,35 項轉被殺;其餘 6 項:
  - 補案 4 項:預設 20000 → 19999(檢查每秒一次,須以晚 1 毫秒停住之另一連線分辨,T-STALL-11)、刪 `drainTimeout: 0` 與改為 -1(T-STALL-02 直接驗其值,傳送不足 60 秒者看不出)、提示之等級(T-STALL-16 改驗 `console.warn`).
  - 多餘之碼 2 項:中斷前另接之空 `error` 監聽器.aedes 自建立連線起即監聽,結束時隨即接上空的監聽器,故移除.
- `src/genStallGuard.mjs` 與 w-comor-mqtt 之同名檔為同一份,於該套件執行:`killed 274/291 survived 9 timeout 8`.存活 9 項等價(位址轉換之邊界值與未使用之初值),逾時 8 項為送出不結束,加次數上限後皆轉紅.
