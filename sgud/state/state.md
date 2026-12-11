# 現況(state)

本檔只記現況,不寫過程(過程見 `sgud/exp/experience.md`);規則與測試對應見 `sgud/rule/rulebook.md`.

## 最近一次驗證

- 2026-12-12(ps1082,`clientId` 長度上限與超長 topic;aedes 1.2.0、mqtt 5.17.0、mqtt-packet 9.0.2、wsemi 1.9.112):全套 204 passing、0 pending,連跑 2 次皆同(原 187 + `test/api-topic-limit.test.mjs` 13 + `test/unit-chk-client-id.test.mjs` 3 + `test/api-opt.test.mjs` 1);新案於修前 `src` 之鏡像根先紅;eslint 於改動檔 0 error.機械變異(主控 `mutcheck`,7 個相關測試檔,`--test-timeout 20000 --bail`):改動行 93 項全殺、存活 0、逾時 0(其後超長 `funcs` 記錄之修正重跑 `WPubsubClientComu` 18 項全殺).外審(go-deepseek,唯讀;oc-deepseek 額度用盡)5 條逐條核實,屬實項已修(文件四條、`unsubscribe` 副本行為之測試一條),修後全套 204 passing 連跑 2 次.版號未動、未發布、未動 `dist/`、`toolg/`、`docs/`;UMD／worker 版未試建.
- 2026-12-11(ps927b,服務調用之收件 topic 與 session 之第一期;aedes 1.2.0、mqtt 5.17.0、wsemi 1.9.112):全套 187 passing(原 165 + `test/api-comu-iso.test.mjs` 6 + `test/api-session.test.mjs` 8 + 既有檔新增 8〔`test/api-opt.test.mjs` 7、`test/api-comu-rpc.test.mjs` 1〕)、0 pending,`--parallel` 與 `--no-parallel` 各 1 次皆同;api-comu-iso 單檔連跑 20 次 0 失敗(外審補案前另有 api-session、api-comu-iso、api-comu-rpc 三檔連跑 20 次 0 失敗);eslint 於改動檔 0 error.機械變異(主控 `mutcheck`,`--test-timeout 9000 --bail`):`WPubsubClientComu` 82 項 killed 76、等價 6;`WPubsubClient`＋`chkClientId`＋`clientInner` 36 項 killed 32、等價 4;`WPubsubServer` 17 項 killed 16、等價 1;外審缺口之 custom 3 項皆殺(規則帳本〈機械變異檢查〉).外審(go-deepseek,唯讀;oc-deepseek 額度用盡)7 條逐條核實,屬實項已修.版號未動、未發布、未動 `dist/`、`toolg/`、`docs/`;UMD／worker 版未試建.
- 2026-12-09(pb1209,事件監聽器隔離＋含憑證之 `DOMException` 後續;wsemi 1.9.110):`npm test` 165 passing(原 123 + `test/api-listener-isolation.test.mjs` 41 + R-COMU-04o 1)、0 pending,平行連跑 5 次皆同,新檔單獨連跑 20 次 0 失敗;另於複製之工作目錄以 `--no-parallel` 跑全套 165 passing;eslint 於改動檔 0 error.機械變異 137 項:killed 135、等價 2、timeout 0(規則帳本〈機械變異檢查〉).外審(sol high、go-deepseek,皆唯讀)1 輪已逐條核實,屬實項已修(只改測試與文件).版號未動、未發布、未動 `dist/` 與 `toolg/`;UMD／worker 版未試建.
- 2026-12-08(ps1208,wsemi 1.9.108 後 R-COMU-05l 轉紅):只改 `test/api-comu-rpc.test.mjs` 之該案(計次改為只計本套件自身之呼叫,另補「循環不靠堆疊溢位」之直接斷言),`src/` 未改;`npm test` 123 passing(1.9.108),該檔連跑 20 次 0 失敗;8 項 `src` 變異於鏡像根皆紅(wsemi 1.9.108、1.9.107、改過讀法之副本三者同),修前之案於 1.9.107 漏掉其中 2 項.另查出 `DOMException` 之功能缺口(見〈已知缺口與待辦〉).版號未動、未發布.
- 2026-12-06(排程第 958 項 wp958,機械變異存活者補測試;主控 mutcheck 對 `5bb3b9d` 相對 `e63882b` 之改動行 182 項變異,存活 36):`npm test` 123 passing(原 110 + `test/api-comu-rpc.test.mjs` 10 + 新檔 `test/unit-chk-topic-pub.test.mjs` 3)、0 pending;平行全套連跑 5 次皆同、新增案所在兩檔 `--no-parallel` 連跑 20 次 0 失敗;eslint 於改動檔 0 error.另於複製之工作目錄(自帶 `node_modules`,不建目錄連結)跑全套 123 passing.機械變異(主控 `mutcheck`,`--base e63882b --test-timeout 9000 --bail`)全範圍 181 項:killed 176、survived 5、timeout 0、base-reds 0;存活 5 項皆為逐列證明之等價(規則帳本〈機械變異檢查〉).前次存活 36 筆:30 筆補案殺死(含前次判為等價之 `seen.set` 兩條登記與 `procInput` 之 `invalid mode`)、1 筆(`pmm.catch(() => {})`)為冗餘碼而移除(全套與 R-COMU-06p 證明無未處理之拒絕;植入 `pmm.then(() => {})` 之對照變異使 R-COMU-06p 轉紅)、5 筆等價.未動版號、`dist/`、`toolg/`、`script.txt`、相依,未發布.
- 2026-12-05(服務調用之值傳輸、不可序列化、逾時;ds901w 實作、sn901a 審計修正、sn901b 落實 Error 判定裁定):`npm test` 110 passing(原 64 + `test/api-comu-rpc.test.mjs` 46)、0 pending,連跑 2 次皆同;eslint 於改動檔 0 error.下列為 sn901a 時(判定收嚴前)所驗、其後未重跑:新檔單獨連跑 20 次 0 失敗;44 項變異皆轉紅;以 `toolg/gDistRollup.mjs` 同選項於 `./tmp` 試建 client-comu 之 UMD(81,775 B,當時 `dist` 為 78,004 B)與 worker 版(556,658 B,當時 529,502 B),`require` 載入往返、reject Error 與不可序列化結果皆符合;成功、失敗、逾時、`clear()` 四情境之子行程於 `clear()` 後自行結束.版號未動、未發布、未動 `dist/`.
- 2026-12-04(ps894b,`port`、`url` 嚴格判定):`npm test` 64 passing(原 40 + `test/api-opt.test.mjs` 24),平行連跑 5 次與 `--no-parallel` 皆同,新檔連跑 20 次 0 失敗;30 項變異皆殺;eslint 於改動檔 0 error;同選項試建 UMD/worker 版,往返與拒絕訊息成功.版號未動、未發布.
- 2026-12-04(ps894,opt 檢測收嚴):`npm test` 56 passing(原 40 + 新檔 `test/api-opt.test.mjs` 16),平行連跑 5 次與 `--no-parallel` 皆同,新檔連跑 20 次 0 失敗;新檔修前版 11 紅 5 綠;20 項變異皆殺;eslint 於改動檔 0 error;以 `toolg/gDistRollup.mjs` 同選項於 `./tmp` 試建三個 UMD 與兩個 client worker 版,`require` 載入往返與 `funcs=[]` 調用成功.版號未動、未發布.外審(sol high,唯讀)1 輪已逐條核實.
- 2026-12-02(ps814,online 等待改事件驅動):`npm test` 40 passing(原 27 + 新檔 13),連跑 3 次皆同;另以 `--no-parallel` 全套 1 次 40 passing;新檔單獨連跑 20 次 0 失敗;eslint 於改動檔 0 error;以 `toolg/gDistRollup.mjs` 同選項於 `./tmp` 試建 client 之 UMD 並以 `require` 載入,connect 前 `subscribe` 往返成功(connect 後 4 ms 完成).版號未動、未發布、未動 `dist/` 與 `toolg/`;worker 版(`*.wk.umd.js`)未試建.

- 2026-12-02(高負載偶發紅燈修正輪):aedes 1.2.0、aedes-persistence 11.0.0、aedes-persistence-level 9.2.0、mqtt 5.16.1、Node.js 24;`npm test` 27 passing,連跑 5 次皆同;低於標準優先權之 CPU 壓力 2 行程加事件迴圈阻塞(每 1000 ms 阻塞 400 ms)下連跑 3 次皆同;eslint 於改動檔 0 error.版號未動、未發布(發布由使用者之自動化流程處理).
- 2026-11-09:`npm test` 16/16 綠;以 `toolg/gDistRollup.mjs` 相同選項於 `./tmp` 試建 UMD 並以 `require` 載入、往返成功.

## 功能現況

| 功能 | 狀態 | 規則帳本 | 測試 |
|---|---|---|---|
| `WPubsubServer`:TCP(MQTT 3.1.1)broker,token 驗證(`opt.tokens`,未給/空陣列則不驗;給了而非非空字串之陣列即拒絕建構)、LevelDB 持久化(`opt.storage`,給了而無效即拒絕建構)、監聽位址(`opt.host`,未給則全部介面;給了而非非空字串即拒絕建構)、事件(`server-listen` 帶 `{ port, address }`、`client-in`、`client-out`、`subscribe`、`publish`、`server-error`、`broker-error`、`client-error`)、`clear()` | 完成;基於 aedes 1.2.0;2026-12-09 事件監聽器彼此隔離;2026-12-11 新增 `opt.host` 與 `server-listen` 之 `address` | R-ARCH-01~04、R-BROKER-01~04、R-AUTH-01、R-PERSIST-01~03、R-OPT-01~02、R-OPT-06、R-EVENT-01、R-EVENT-04 | `test/api-roundtrip.test.mjs`、`test/api-persistence.test.mjs`、`test/api-proto-key.test.mjs`、`test/pubsub.test.mjs`、`test/api-opt.test.mjs`、`test/api-listener-isolation.test.mjs` |
| `WPubsubClient`:指定 `clientId` 者持久 session(`clean:false`,離線補收),未指定者自動產生 `cl-<id>` 並以 clean session 連線;token、自動重連、`subscribe`/`unsubscribe`/`publish`/`clear`;`opt.url`(須 `<協定>://<主機>`)、`opt.port`、`opt.token`、`opt.clientId`(非空字串、不含 `+`／`#`／`/`、≤65523 位元組)給了而無效即拒絕建構;publish 之 topic 須非空、不含 `+`／`#`、≤65535 位元組;subscribe/unsubscribe 任一主題逾 65535 位元組即整批 reject | 完成;2026-12-12(ps1082)長度上限(R-CLIENT-04);2026-12-11(ps927b)`clientId` 改嚴格、未指定者改 clean session(R-SESS-01);基於 mqtt 5.16.1,未讀取 CONNACK 寫回之 options,無須調整;2026-12-02(ps814)`subscribe`/`unsubscribe`/`publish` 之等待上線改為事件驅動(connect 前呼叫於 connect 後即完成;逾時仍為 201 秒後 reject `'exceeded attemptNum'`,語意不變);2026-12-05 新增 publish 之 topic 檢測(R-CLIENT-03);2026-12-09 事件監聽器彼此隔離,監聽器出錯以 `error` 事件交出 | R-AUTH-01、R-RECONNECT-01~02、R-CLIENT-02~04、R-OPT-02、R-LOG-01、R-EVENT-02~03 | `test/api-listener-isolation.test.mjs`、`test/api-roundtrip.test.mjs`、`test/api-restart.test.mjs`、`test/pubsub.test.mjs`、`test/api-client-online.test.mjs`、`test/api-opt.test.mjs`、`test/api-comu-rpc.test.mjs`、`test/unit-chk-topic-pub.test.mjs`、`test/api-topic-limit.test.mjs`、`test/unit-chk-client-id.test.mjs` |
| `WPubsubClientComu`:以 pub/sub 包裝之服務調用(`reqServiceFunc`、`procFun`) | 完成;2026-12-02 修正 `reqServiceFunc` 於發布確認(PUBCOMP)晚於服務端回應時懸置之競態(等待者改於發布前登記);2026-12-04 `funcs` 為空時不再呼叫 `subscribe([])`;2026-12-05 值傳輸改 JSON 編碼(Error 轉一般物件、不含 stack、拒絕值遮憑證)、不可序列化固定訊息、請求逾時(預設 300000、`opt.timeout`／`optReq.timeout`、`0` 不逾時)、`clear()` 了結等待者、serviceName／func／topic 檢測、訂閱失敗即 reject、未知回應 reject `'invalid response'`;2026-12-09 `procFun` 監聽器拋錯或其 Promise 被 reject 皆回覆錯誤並於本端通報;2026-12-11(ps927b,第一期)請求與回應之 topic 分離——提供者只訂閱請求 topic、呼叫端只訂閱 `wpubsub/res/<clientId>`(首次調用時)、請求帶 `replyTo` 且提供者驗證(無效不執行、記錄 `invalid replyTo`)、`serviceName` 不得以 `wpubsub/` 開頭、無 session 之重連使等待者 reject `'connection lost'`;**無相容層,提供者與呼叫端須同版**;2026-12-12(ps1082)`clientId` ≤65523 位元組、逾者建構即拒絕,超長之請求 topic 不訂閱並記錄 | R-ARCH-05、R-CLIENT-01、R-COMU-01~08、R-SESS-01、R-CLIENT-03~04、R-EVENT-03、R-EVENT-05 | `test/api-listener-isolation.test.mjs`、`test/pubsub_comu.test.mjs`、`test/api-proto-key.test.mjs`、`test/api-comu.test.mjs`、`test/api-opt.test.mjs`、`test/api-comu-rpc.test.mjs`、`test/api-comu-iso.test.mjs`、`test/api-session.test.mjs`、`test/api-topic-limit.test.mjs` |
| 連續發布之 QoS1/2 送達(broker 行為) | 完成(2026-12-02):aedes 1.2.0 於持久化寫入較慢之較早訊息被超車時以計數去重而靜默丟棄,已於 `WPubsubServer` 以 `preConnect` 包裝派發函數改為精確去重(真正重複者仍去重);送達**順序不保證** | R-BROKER-05 | `test/api-broker-order.test.mjs` |
| Worker 版(`dist/*.wk.umd.js`)、UMD 版(`dist/*.umd.js`) | 由發布流程自動產製,本次未動 `dist/` 與 `toolg/` | — | UMD server 於 `./tmp` 試建並載入驗證(非入庫測試) |

## 與 0.x 相比之行為(已實作,使用端須知,詳見 README〈Upgrade notes〉)

- Node.js ≥ 20;UMD 版載入 ESM-only 之 aedes 靠 `require(esm)`,須 Node.js ≥ 20.19 / 22.12.
- `new WPubsubServer(opt)` 仍同步;broker 於內部非同步啟動,埠即時監聽、連線待 broker 就緒才處理.
- `clear()` 現在亦關閉 LevelDB,同行程可立即以同 `storage` 重啟.
- broker 啟動失敗(如 `storage` 被另一行程占用)發 `broker-error`.
- aedes 1.x 預設:`drainTimeout` 60000 ms(逾時未排空之慢 client 被斷線)、`maxInflightInbound` 1000.
- 以舊版(aedes 0.51)寫入之 `storage` 可由新版原地開啟,訂閱關係與離線訊息保留(2026-11-09 以 `./tmp` 兩段式腳本實測).

## 已知缺口與待辦

- (2026-11-09 已處置)`aedes-server-factory` 從未被引用且其相依 `ws` 7.x 有 high 公告(GHSA-96hv-2xvq-fx4p)→ 主控裁定移除(`npm uninstall`),移除後全套 16 綠.
- `tokens` 未給或為空陣列時允許所有連線(`authenticate`,JSDoc 已載明):主控裁定本輪維持;改為預設拒絕屬對使用端之收嚴,待有需求再議.
- (2026-12-04 ps894 已處置)是否驗證與白名單於建構時定案,清空呼叫端陣列不再全部放行(R-OPT-01).
- (2026-12-04 ps894b 已處置)兩建構子之 `port` 給了而無效即拒絕建構;client `url` 驗協定與形式、拒絕帶帳密(R-OPT-04).
- 未支援 WebSocket 路徑(`ws://host/path` 拒絕;修前路徑會被併上 `:port` 而變形);需要時另以新鍵設計.
- (2026-12-05 ds901w 已處置)`reqServiceFunc` 之拒絕值經 JSON 傳輸失真(`Error` 變 `{}`、`BigInt` 無法序列化而呼叫端一直等待)、無逾時——已改 JSON 編碼(Error 轉一般物件、遮憑證)、不可序列化固定訊息、預設 300000 ms 逾時、`clear()` 了結等待者(R-COMU-04~07).
- **worker 版無法提供服務**(`dist/*-comu.wk.umd.js` 之服務端):`procFun` 事件帶之 `pm` 無法結構化複製,主執行緒只收 `error` 事件,呼叫端永不返回(修前既有缺陷).worker 版作為調用端可用(2026-12-05 以 `./tmp` 試建並 `require` 載入實測往返與 reject Error 成功;2026-12-11 之協定改動後未再試建).**本輪不改,主控另立排程.**
- (2026-12-11 ps927b 第一期已處置)死 session 無限排隊與同 topic 廣播:呼叫端改只訂閱自己之收件 topic、回應只送 `replyTo`(R-COMU-08),未給 clientId 者改 clean session(R-SESS-01).下列為第一期後之剩餘缺口.
- **授權未實作(信任邊界;主控裁示 R6a 只文件化)**:持 token 者仍可明確訂閱讀取任何主題,含收件 topic(`wpubsub/res/#`、`#`),亦可冒發請求或回應;另同 token 下以他人之 clientId 連線可接手其 session.未來方向(主控裁示之方向 d):提供注入鉤子、規則由使用端撰寫,**必含 `authorizeForward`**(只做訂閱授權時,同一 SUBSCRIBE 封包中被拒之主題仍寫入持久化而於重連後送達;須於送出時再驗),並需 `authorizeSubscribe`、`authorizePublish` 與 token ↔ 身分之綁定;預設值(未設定即放行或預設拒絕)待裁示.網路明文(只開 TCP)亦屬此邊界之外.
- **固定 clientId 而永不回來之死 session**(主控裁示 R7a 暫緩):broker 無離線 session 之過期與佇列上限;提供者以固定 id 結束後不再回來(如改名重佈),其 session 仍持續排入請求;呼叫端以固定 id 結束者只留收件 topic 之訂閱(殘留至多為其未完成請求之遲到回應).
- **升版前 storage 內之舊 session 不清理**(主控裁示 R8a):舊版之呼叫端 session 仍訂閱請求 topic,升版後照舊被排入請求;README〈Breaking changes (service call isolation and sessions)〉建議升版時清空 storage.
- **同一服務多個提供者時每個都執行並回覆**(主控裁示本輪範圍外):呼叫端以先到之回應為準,其餘回應無等待者而被忽略;非冪等之服務會重複執行.README 未載為設計,待另議.
- `WPubsubClientComu` 建構之 `serviceName`(除保留前綴外)與 `funcs` 未檢 `+`／`#`(只影響自身之訂閱,不影響他人);`reqServiceFunc` 側已檢(R-COMU-07).2026-12-11 觀察,未改.
- `'connection lost'` 依 `sessionPresent` 判定,故指定 clientId 而 broker 遺失其 session(如以新 storage 重啟)者亦 reject(R-SESS-01;T-SESS-07 以移除其持久訂閱模擬);被 reject 之請求可能已被執行,重試非冪等之服務有重複執行之風險(README 已載).
- (2026-12-12 ps1082 已處置)`opt.clientId` 無長度上限、`subscribe`／`unsubscribe` 超長 topic 使行程結束(已實測重現)——`clientId` 限 65523 位元組(兩建構子同一判定),各收 topic 之入口逾 65535 即拒絕(R-CLIENT-04).
- **`opt.token` 無長度上限**(2026-12-12 ps1082 實測,範圍外未改,待主控裁示):`token` 之 UTF-8 逾 65535 位元組時,CONNECT 封包無法編碼,例外自 mqtt.js 內部拋出而成 `uncaughtException`,行程結束(同一機制見 R-CLIENT-04).可行之收嚴:嚴格讀取時併驗 ≤ 65535 位元組(建構即拒絕、固定訊息不含值).
- Error 自定義之 `toJSON` 不採用(R-COMU-04;主控 2026-12-05 裁定維持):自有可列舉屬性含循環者(如 HTTP 用戶端錯誤之 `request`),拒絕時只剩 `name`、`message`、`code`,放在成功值內則回 `invalid result`.
- (2026-12-09 pb1209 已處置)訊息含憑證之 `DOMException` 整個值傳不過去(wsemi 1.9.108):wsemi 1.9.109 起於遮罩副本保留 `code`,本套件遮罩後照傳(R-COMU-04o);JSDoc、README 已更新.
- **只在類別原型存取器上之 `code`、`cause`、`errors` 不受遮罩檢查**(wsemi `maskDiagErr` 之限制;R-COMU-04 限制):`name`、`message`、自有屬性皆乾淨時,字串 `code`、非 Error 之 `cause`／`errors` 原樣傳出.已記回饋第 21 列,不在本套件繞過.
- **監聽器隔離之前提與限度**(R-EVENT-01、R-EVENT-05;README 已載):使用端覆寫回傳物件之 `emit` 者隔離退化(同步拋錯中止其後者、async 拒絕不被觀察);`procFun` 之 async 拒絕發生時其後監聽器已被呼叫,其回覆先到者勝出.
- `WPubsubServer` 之 JSDoc `@returns` 仍寫「Aedes broker 實例物件」,實際回傳事件物件(含 `clear()`);舊有文件錯誤,未改.
- `qos`(各方法)與 `subscribe`／`unsubscribe` 之 topic 未做型別檢測(交由 mqtt 或預設值處理,皆會了結);`publish` 之 topic 與 `reqServiceFunc` 之 `serviceName`／`func`／topic 已於 2026-12-05 檢測(R-CLIENT-03、R-COMU-07).
- **`unsubscribe` 給 `{ 主題: { qos } }` 物件形式使連線中斷**(2026-12-12 ps1082 實測,原有行為,範圍外未改,待主控裁示):mqtt.js 之取消訂閱只收字串或字串陣列,給物件時送出空清單,mqtt-packet 銷毀連線——該呼叫 reject `Connection closed`、隨後重連,訂閱未取消.可行之收嚴:非字串亦非陣列者固定訊息 reject、不送出.
- **R-BROKER-05 之殘留**:緩解依賴 aedes 內部欄位(`client.deliverQoS`/`deliver0`/`duplicates`)與公開之 `preConnect`;升級 aedes 時以 `test/api-broker-order.test.mjs` 把關(結構改變即轉紅).送達順序不保證(aedes 於持久化寫入較慢時不維持同主題同 QoS 之依序;序列化發布流程之代價與不完整見規則帳本).aedes 最新為 1.2.0(beta 2.0.0-beta.1),無上游修正可升.
- (2026-12-02 ps814 已處置)`WPubsubClient` 之 `subscribe`/`publish`/`unsubscribe` 原以 `waitFun`(週期 1 秒)等待 online,connect 前呼叫之完成被量化為 1 秒之倍數 → 已改事件驅動(R-CLIENT-02);`clear()` 後仍在等待之呼叫與修前相同,等到 201 秒逾時才 reject(不另喚醒;如需改為 `clear()` 即 reject,屬行為變更,待有需求再議).
- 既有 2 案(`pubsub.test.mjs`、`pubsub_comu.test.mjs`)已於 2026-12-02 改為事件同步(見規則帳本「測試所依之行為」);仍未依規範整理者:檔名無 `api-`/`unit-` 前綴、使用常用埠 8080/8081、storage 在 cwd(`./_db`、`./_db_comu`,`.gitignore` 已列):日後視需要處理.
- (2026-12-04 ps894 已處置)`WPubsubClientComu` 以空 `funcs` 建構時印出 `Invalid topic empty_topic_list` 之雜訊(R-COMU-02).
- `srv.mjs` 之 `setTimeout(..., 11116000)` 為示範腳本,不影響套件.
- (2026-12-06 wp958)`WPubsubClientComu` 之 `funcs` 各項未檢測型別:含 `undefined` 項(且與其他字串項並列;單獨 `[undefined]` 經 `isearr` 視為空)時,服務端記錄之 func 名為空(`func[]`)、對應 topic 為 `<serviceName>:undefined`.屬誤用,規格未定義,未釘住,僅列為機械變異之等價說明(規則帳本〈機械變異檢查〉).需要時另依〈輸入參數之檢測機制〉為 `funcs` 加項目型別檢測.
- **規則帳本過長待拆**:`sgud/rule/rulebook.md` 於 2026-12-12 約 86KB(逾 sgud 寫法之整理門檻),應依類型拆為 `rulebook_<類型>.md`、主檔留「哪類查哪檔」之索引(節號與標題不變、只搬移並逐行驗證);ps927b、ps1082 為免與本輪內容改動混在同一差異而未拆,待下一輪處理.
