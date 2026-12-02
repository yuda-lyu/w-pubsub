# 回饋(feedback)

任務中發現之自有套件、全域技能、全域設定之調整與抽提提案.一條一列,只增不改;處置結果(已通報、已修、不採納)另記一列並寫明承接哪一列.回饋只是紀錄與提案,實際修改仍走主控之通報管道.

| # | 日期 | 類別 | 對象 | 內容 | 依據 |
|---|---|---|---|---|---|
| 1 | 2026-12-02 | 自有套件 | w-pubsub(`src/WPubsubClient.mjs`) | `subscribe`/`publish`/`unsubscribe` 以 `waitFun` 每秒輪詢等待 online,connect 前呼叫時首次完成被量化為 1 秒之倍數(connect 72 ms、subscribe 1056 ms),且使時序類測試之餘裕只剩數十毫秒;建議改為等待 `connect` 事件(已 online 則立即返回).功能無誤,僅延遲,本輪未改. | `src/WPubsubClient.mjs:199,227,252`;探測時間軸:connect 72 ms、subscribe resolved 1056 ms |
| 2 | 2026-12-02 | 自有套件 | w-pubsub(依賴 aedes 1.2.0) | 發現並已於套件內處理:QoS1/2 連續發布之訊息於持久化寫入先慢後快時,較早者被 aedes 以最高水位計數靜默丟棄(R-BROKER-05);依主控原則 15 於 `WPubsubServer` 以 `preConnect` 包裝派發函數改為精確去重,不向上游通報、不待裁示.送達順序仍不保證. | `src/WPubsubServer.mjs` `protectDedupe`;`aedes/lib/client.js:447-459`;`test/api-broker-order.test.mjs` |
| 3 | 2026-12-02 | 全域技能 | role-coder-for-test §8 / references/timer-tests.md | 建議補兩點:①負載試驗(CPU 壓力＋事件迴圈阻塞)對「連線或啟動延後 2 秒以上」之情境不易重現(本機 8 核下 2 行程壓力＋每秒阻塞 400 ms 及重度每 3 秒阻塞 1.5 秒,修前鏡像 5/5 皆綠),宜以注入啟動／持久化延遲之測試替身決定性重現;②被測碼以 `setTimeout(…,1)` 脫勾處理時,扣住另一事件(閘門)之測試須另排一個同時長計時器作屏障(Node 同時長計時器依建立順序觸發),否則修前碼亦綠. | `test/api-comu.test.mjs`(閘門與屏障);探測:僅閘門時修前亦綠(2 passing),加屏障後修前紅(2 failing) |
| 4 | 2026-12-02 | 全域技能 | role-coder-for-test §1 或 §8 | 建議補一條:事件序列測試不得逐位斷言 MQTT 與 broker 不保證之先後(QoS2 發布完成與收到自己訂閱之訊息、同連線兩個 SUBSCRIBE 之 server 事件);以訂閱「已確認」之事件為閘門再發請求,否則請求可能先於持久化 session 之訂閱而遺失. | `sgud/rule/rulebook.md`〈測試所依之行為〉;`test/pubsub_comu.test.mjs` 檔頭 |
| 5 | 2026-12-02 | 全域技能 | role-coder-for-test §10(變異驗證) | 建議補一條:斷言「不得產生未處理之拒絕」之測試須自行收集 `unhandledRejection`(mocha 不把非 mocha 錯誤之 unhandledRejection 轉為失敗,移除防護之變異曾存活),並以該變異驗其鑑別力. | `test/api-comu.test.mjs` R-COMU-01b;變異 MP2(補收集器前存活、後被殺死) |
