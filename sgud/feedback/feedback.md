# 回饋(feedback)

任務中發現之自有套件、全域技能、全域設定之調整與抽提提案.一條一列,只增不改;處置結果(已通報、已修、不採納)另記一列並寫明承接哪一列.回饋只是紀錄與提案,實際修改仍走主控之通報管道.

| # | 日期 | 類別 | 對象 | 內容 | 依據 |
|---|---|---|---|---|---|
| 1 | 2026-12-02 | 自有套件 | w-pubsub(`src/WPubsubClient.mjs`) | `subscribe`/`publish`/`unsubscribe` 以 `waitFun` 每秒輪詢等待 online,connect 前呼叫時首次完成被量化為 1 秒之倍數(connect 72 ms、subscribe 1056 ms),且使時序類測試之餘裕只剩數十毫秒;建議改為等待 `connect` 事件(已 online 則立即返回).功能無誤,僅延遲,本輪未改. | `src/WPubsubClient.mjs:199,227,252`;探測時間軸:connect 72 ms、subscribe resolved 1056 ms |
| 2 | 2026-12-02 | 自有套件 | w-pubsub(依賴 aedes 1.2.0) | 發現並已於套件內處理:QoS1/2 連續發布之訊息於持久化寫入先慢後快時,較早者被 aedes 以最高水位計數靜默丟棄(R-BROKER-05);依主控原則 15 於 `WPubsubServer` 以 `preConnect` 包裝派發函數改為精確去重,不向上游通報、不待裁示.送達順序仍不保證. | `src/WPubsubServer.mjs` `protectDedupe`;`aedes/lib/client.js:447-459`;`test/api-broker-order.test.mjs` |
| 3 | 2026-12-02 | 全域技能 | role-coder-for-test §8 / references/timer-tests.md | 建議補兩點:①負載試驗(CPU 壓力＋事件迴圈阻塞)對「連線或啟動延後 2 秒以上」之情境不易重現(本機 8 核下 2 行程壓力＋每秒阻塞 400 ms 及重度每 3 秒阻塞 1.5 秒,修前鏡像 5/5 皆綠),宜以注入啟動／持久化延遲之測試替身決定性重現;②被測碼以 `setTimeout(…,1)` 脫勾處理時,扣住另一事件(閘門)之測試須另排一個同時長計時器作屏障(Node 同時長計時器依建立順序觸發),否則修前碼亦綠. | `test/api-comu.test.mjs`(閘門與屏障);探測:僅閘門時修前亦綠(2 passing),加屏障後修前紅(2 failing) |
| 4 | 2026-12-02 | 全域技能 | role-coder-for-test §1 或 §8 | 建議補一條:事件序列測試不得逐位斷言 MQTT 與 broker 不保證之先後(QoS2 發布完成與收到自己訂閱之訊息、同連線兩個 SUBSCRIBE 之 server 事件);以訂閱「已確認」之事件為閘門再發請求,否則請求可能先於持久化 session 之訂閱而遺失. | `sgud/rule/rulebook.md`〈測試所依之行為〉;`test/pubsub_comu.test.mjs` 檔頭 |
| 5 | 2026-12-02 | 全域技能 | role-coder-for-test §10(變異驗證) | 建議補一條:斷言「不得產生未處理之拒絕」之測試須自行收集 `unhandledRejection`(mocha 不把非 mocha 錯誤之 unhandledRejection 轉為失敗,移除防護之變異曾存活),並以該變異驗其鑑別力. | `test/api-comu.test.mjs` R-COMU-01b;變異 MP2(補收集器前存活、後被殺死) |
| 6 | 2026-12-02 | 自有套件 | w-pubsub(`src/WPubsubClient.mjs`) | **處置第 1 列**:`subscribe`/`unsubscribe`/`publish` 之等待 online 已改為事件驅動(內部事件 `__online__`,於 `connect` 先喚醒再發對外 `connect`);已 online 立即繼續,逾時語意不變(201000 ms 後 reject 字串 `'exceeded attemptNum'`);實測 connect 前呼叫,修前 connect 後 993~1015 ms 才完成、修後 1~5 ms.不改對外 API 與事件. | `src/WPubsubClient.mjs`(`waitOnline`);`test/api-client-online.test.mjs`;規則帳本 R-CLIENT-02 |
| 7 | 2026-12-02 | 全域技能 | role-coder-for-test §8 / references/timer-tests.md | 建議補兩點:①「完成不依賴輪詢週期」可用 `mock.timers.enable({ apis: ['setInterval'] })` 凍結後不 tick 決定性證明(修前之輪詢實作永不完成,以真實計時器作防懸置上限而紅;修後與負載無關),比量測毫秒穩;逾時語意則同時凍結 `setTimeout`/`setInterval` 逐週期推進並以 `setImmediate` 排空微任務,新舊實作同案皆綠即「語意不變」之證據.②陷阱:凍結窗內第三方函式庫(如 mqtt 之 keepalive)重設其計時器時,被凍結之 `clearInterval` 清不掉凍結前已建立之真實計時器而拖住行程(單檔 mocha 不退出);須先凍結再建連線,並於假時鐘啟用時關閉之. | `test/api-client-online.test.mjs`(02a、02b、02e);`sgud/exp/experience.md`〈事件驅動等待上線之改寫與其測試〉 |
