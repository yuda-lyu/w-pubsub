# 規則帳本:用戶端之等待上線與 `clear()`

本檔為 `rulebook.md` 之分冊(2026-12-26 起,只搬移),總說明與〈分冊索引〉見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依〈分冊索引〉找到所在之檔.

本檔於 2026-12-30 續拆為 `rulebook_client.md`(本檔)、`rulebook_client_args.md`、`rulebook_client_message.md`(只搬移,標題與內容不變);各條所在之檔見 `rulebook.md` 之索引,或以條號 Grep 本資料夾.

### R-CLIENT-02 `WPubsubClient` 之 `subscribe`/`unsubscribe`/`publish` 等待上線須事件驅動,不輪詢(2026-12-02 新增,ps814;承接 `sgud/feedback/feedback.md` 第 1 列)

- 規則:尚未 online 時呼叫上列三者,須於 `connect` 事件上線之當下即繼續,不得受輪詢週期量化;已 online 則立即繼續(不掛監聽、不建計時器).實作為 `waitOnline`:未上線者登記於套件內部之 `waiters`(`Set`,項為 `{ wake, abort }`;晚於 1.0.118 起,原為掛在對外事件物件上之 `__online__` 監聽,R-EVENT-06)並建一個逾時計時器;`client.on('connect')` 先逐一 `wake()` 全部等待者,再以本地 `emit('connect')`(R-EVENT-02)派發——不受對外監聽器之數量(含 `removeAllListeners()`)與其拋錯影響.喚醒與逾時皆移除登記並清除計時器.
- 逾時語意不變(原 wsemi `waitFun` 預設:最大嘗試次數 200、週期 1000 ms):持續未上線滿 201000 ms 才 reject **字串** `'exceeded attemptNum'`(不是 Error);200999 ms 時仍等待.斷線重連期間(`online` 已被 `close`/`offline`/`end` 事件設為 false)呼叫者與連線前呼叫者相同,於重連成功之 `connect` 事件繼續.`clear()` 當下仍在等待者與 `clear()` 之後才呼叫者,2026-12-17(ps1300)起改為立即 reject 同一字串(R-CLIENT-10;原為等到逾時才 reject,逾時計時器拖住行程至多 201 秒).
- why:修前以 `waitFun` 每秒輪詢,connect 前呼叫時首次完成被量化為 1 秒之倍數(實測 connect 72 ms、`subscribe` 1056 ms;`publish` 1007 ms、`unsubscribe` 1017 ms),使時序類測試之餘裕只剩數十毫秒.修後同探測 connect 後 1~5 ms 完成.
- 盤點:Grep `import waitFun`、`waitFun\(` 於 `src/WPubsubClient.mjs`(須 0);Grep `waitOnline\(\)` 於 `src/WPubsubClient.mjs`(須 3 處:`subscribe`、`unsubscribe`、`deliver`〔`publish` 與服務調用共用之送出〕,各在動作之前;服務調用之請求另經 `inner.waitOnline(job)`,R-COMU-10);Grep `waiter\.wake\(\)` 須恰 1 處且在 `emit\('connect'\)` 之前.
- 站點:`src/WPubsubClient.mjs` 之 `waiters`、`timeWaitOnline`、`waitOnline`、`client.on('connect')`(喚醒)與三個呼叫點.
- 測試:`test/api-client-online.test.mjs`——02a(connect 前呼叫三種操作,假時鐘凍結 `setInterval` 不 tick 仍於 connect 後完成;修前紅=逾時懸置)、02b(已 online 不掛監聽)、02c(三種操作各 2 個並行等待者全部喚醒且仍可收訊)、02d(完成後內部監聽歸零、使用者 `connect` 監聽數不變、逾時計時器皆已清除)、02e(逾時語意:200999 ms 仍等待、201000 ms reject `'exceeded attemptNum'`;**修前亦綠**,證語意不變)、02h(逾時前監聽仍在、逾時後移除,三種操作)、02f(斷線重連期間呼叫須待重連成功;修前亦綠)、02i(斷線期間每個呼叫一個監聽、重連後歸零)、02g(移除全部 `connect` 監聽器後等待者仍完成).白箱處為 `test/tools/pubsubTestHelper.mjs` 之 `countWaiters`(讀 `clientInner` 內之 `waiters`,晚於 1.0.118 起;下列變異之敘述為原以內部事件監聽實作時所記,「監聽」即今之登記).變異(`./tmp` 鏡像,M1~M11 皆轉紅,M12 為等價):刪除已 online 之立即返回→02b、02c 紅;只讓第一個等待者掛監聽或只喚醒第一個→02c、02d、02f、02h、02i 紅;喚醒後不移除監聽→02c、02d、02i 紅;喚醒後不清計時器→僅 02d 紅;逾時字串、上限 ±1 週期→02e、02h 紅;逾時不移除監聽→僅 02h 紅;等待者改掛對外 `connect`→02g 等紅;不發內部事件→02a 等紅;M12(喚醒後 `removeAllListeners`)等價(各監聽器已於喚醒時自行移除).

### R-CLIENT-14 未獲接受即中斷之連線須以 `error` 事件通知(2027-01-02 新增;用語同 `w-comor-mqtt` 與 `w-comor-websocket`)

- 規則:連線關閉時,該次連線未曾上線(`connect`)亦未收到 mqtt.js 之錯誤者,為未獲接受即中斷(對端接受 TCP 連線後隨即關閉、WebSocket 握手被反向代理拒絕、伺服端未回應即中斷〔含驗證逾時〕);於每一段連不上之期間以 `Error('connection is closed before it is accepted, will reconnect')` 經 `error` 事件通知一次,先於該次之 `close` 事件,其後照常重連;上線後重新起算.已有其他錯誤者(連線被拒、token 不符)不另通知;上線後才中斷者不通知;`clear()` 之後不通知.
- why:mqtt.js 只交出帶 `code` 之串流錯誤,此類中斷只有 `close`,使用端無從分辨「連不上」與「斷線」.
- 盤點:Grep `bUnaccepted` 於 `src/WPubsubClient.mjs` 須 4 處(宣告、上線時重設、判定、設定);Grep `bAnswered` 須 5 處(宣告、上線、收到錯誤、判定、關閉後重設).升 mqtt 時重核 `build/lib/client.js` 之 `streamErrorHandler`.
- 測試:`test/api-client-unaccepted.test.mjs`(埠 8791)T-UNACC-01~05.

### R-CLIENT-09 `clear()` 之完成不依賴連線存活,且其後不再重連(2026-12-17 新增,ps1280;承接 ps1282a 外審所指之兩個既有缺陷)

- 規則:
  1. 已連線者先送完在途之 QoS 1/2 發布才結束(`end(false)`);未連線(斷線中、連線建立中)或等候期間斷線者直接結束,不得永不返回.
  2. 尚未了結之本端 `publish` 由 `clear()` 以固定字串 `'client cleared'` reject(mqtt.js 強制結束後不再回呼其 callback;1.0.118 以前為 `Error('Connection closed')`).因連線中斷而由 mqtt.js reject 者不變.
  3. 於 `offline`、`reconnect` 監聽器內呼叫 `clear()` 亦不得再重連:mqtt.js 於該兩事件派發**之後**才建重連計時器／呼叫 `connect()`,監聽器內同步 `end()` 清不到,故延後至派發結束(microtask)才結束.
  4. 重複呼叫:`client.disconnecting` 為真者直接 `end()` 回呼,在途發布由先前者了結.
  5. 與 `opt.handleMessage` 之併用見 R-HANDLE-01 第 8 點.
  6. 供第 2 點用之中止清單:`publish` 了結時移出、`clear()` 放棄後清空,長時間執行不累積.
- why(依賴 mqtt `end(force, opts, cb)`;5.18.1 另改為未上線而連線尚未關閉時先銷毀該連線、待其關閉才呼叫回呼,下述之懸置情形不變):`force` 為否而 `outgoing` 非空時只等 `outgoingEmpty`,該事件僅於收到確認時派發(`handlers/ack.js`),斷線即永不派發;斷線中呼叫 `end(false)` 即懸置;`offline` 之後才建重連計時器,監聽器內 `end()` 清不到.升級 mqtt 時須跑本規則之測試.
- 盤點:Grep `client\.end\(` 於 `src/WPubsubClient.mjs`(僅 `endClient` 內);Grep `emitBeforeReconnect\(` 於該檔(須 2:`reconnect`、`offline`);Grep `sInflight\.add\(` 與 `sInflight\.delete\(` 各須 1(`publish`).
- 站點:`src/WPubsubClient.mjs`(`bBeforeReconnect`、`emitBeforeReconnect`、`sInflight`、`publish`、`endClient`、`clear`).
- 測試:`test/api-clear.test.mjs`(埠 8784)T-CL-01~10;T-CL-01~09(10 個 `it`,T-CL-01 分 qos 1、2)之修前紅為 9 failing、1 passing(T-CL-03 為既有之正常行為);T-CL-10(中止清單不累積,修前無此清單)以白箱取得清單(建構期間替換全域 `Set`).
- 原「刻意未改」(`clear()` 時仍在等待上線之 `subscribe`／`unsubscribe`／`publish` 等到逾時 201 s 才 reject)已於 2026-12-17(ps1300)改為立即 reject,見 R-CLIENT-10.

### R-CLIENT-10 `clear()` 須了結等待上線者並清除其計時器與監聽,其後之呼叫立即 reject;`clear()` 後行程自然結束(2026-12-17 新增,ps1300)

- 規則:
  1. `waitOnline` 為未上線者建立之等待(登記＋約 201 秒逾時計時器)存於 `waiters`(項為 `{ wake, abort }`;晚於 1.0.118 起合併原 `sWaiter` 與內部事件 `__online__`);了結(喚醒、逾時、`clear()` 中止,以及服務調用之請求了結時之 `job.release`〔即 `wake`,R-COMU-10〕)一律經同一個 `release`:`clearTimeout`、自 `waiters` 移除.
  2. `clear()`(含於 `offline`／`reconnect` 監聽器內呼叫而延後結束者,中止在 `clear()` 當下同步執行,不待延後之 `run`)逐一 `abort()` 全部等待者:`reject` 固定字串 `'exceeded attemptNum'`(`errWaitOnline`,與逾時同一值、非 Error)——不以 `unref` 代替清除,亦不使其永不了結.
  3. `clear()` 之後才呼叫(`bCleared` 為真)者,`waitOnline` 立即 `Promise.reject(errWaitOnline)`,不掛監聽、不建計時器(用戶端不再上線;否則再次拖住行程至多 201 秒).`bCleared` 宣告於 `online` 旁(原在處理函數區段)供兩處共用.
  4. `WPubsubClientComu` 之 `procSubscribe` 於 `bCleared` 為真時不記錄訂閱失敗(`clear()` 使尚未訂閱完之 func 之等待者 reject,其後各 func 亦立即 reject;非訂閱失敗,不得印 `subscribe topic[...] catch`).
  5. 已上線喚醒之等待者不受 `clear()` 影響(已自 `waiters` 移除).
  6. `clear()` 之後才呼叫者,於入口(引數檢查與序列化之前)以 `errCleared()` 判定:連線尚未關閉(`online` 仍為真,至 `close` 為止)者 reject 固定字串 `'client cleared'`,已關閉或未曾上線者 reject `'exceeded attemptNum'`,不論引數是否有效.於 `connect` 監聽器內同步 `clear()` 時已被喚醒之等待者,於 `await waitOnline()` 之後再判一次 `bCleared`,同以 `'client cleared'` reject、不送出.讀取引數或序列化時(`publish` 之 msg 之 `toJSON`、存取器,`subscribe`、`unsubscribe` 之 topic 之存取器)呼叫 `clear()` 者,於取得副本(`snapTopic`、`encodeMsg`)之後、其餘檢查與等待上線之前即判 `bCleared` 並以 `'client cleared'` reject:否則依是否上線、大小或是否有效而得不同之值(2026-12-31 fi1952).1.0.118 以前由 mqtt.js 以 `Error('client disconnecting')` reject.
  7. 固定拒絕值一律為字串;因 `clear()` 而起者只有上列兩個字串,不得外漏 mqtt.js 之 Error.`WPubsubClientComu.reqServiceFunc` 於 `clear()` 之後一律 `'client cleared'`(R-COMU-06).
- why:ps1300 實測(修前 HEAD):離線用戶端 `subscribe` 後 `clear()` 於 394 ms 返回,該 `subscribe` 於 201087 ms 才 reject `'exceeded attemptNum'`,行程於 201088 ms 結束;`WPubsubClientComu` 離線者 2 個計時器(收件 topic 之訂閱與第一個 func 之訂閱),曾上線後離線之 `publish` 1 個;序列執行之整套測試(使用端之 mocha)於最後一案後多活約 200 秒.其餘關閉流程之計時器(`drop` 之 `tQuiet`／`tMax`、`pmTimeout`、`client.once('close')`)與伺服端 `clear()` 實測皆於 `clear()` 後清乾淨(`process.getActiveResourcesInfo()` 無殘留 `Timeout`).
- 行為變更(列需裁示,主控派工書明示「`clear()` 中止等待者」):修前 `clear()` 後仍在等待者等到逾時才 reject(R-CLIENT-02、R-CLIENT-09 原「刻意未改」);現改為 `clear()` 即 reject 同字串,reject 值不變、時點提前.無 `catch` 之呼叫端於 `clear()` 時得未處理之拒絕(與 R-CLIENT-09 第 2 點未了結之發布同).
- 盤點(2026-12-29 重核):Grep `waiters\.(add|delete)\(` 於 `src/WPubsubClient.mjs` 須各 1,Grep `\[\.\.\.waiters\]` 須 2(`connect` 之喚醒、`clear()` 之中止);Grep `errCleared\(\)` 須 3(`subscribe`、`unsubscribe`、`publish` 之入口第一步);Grep `Promise\.reject\(errClear\)` 須 6(`subscribe`、`unsubscribe`、`deliver` 於等待上線之後;`subscribe`、`unsubscribe` 於 `snapTopic` 之後,`publish` 於 `encodeMsg` 之後);Grep `setTimeout\(` 於 `src/` 須 7 命中,其中程式 5 處(`waitOnline` 之逾時、`endDrop` 與 `finish` 之 `tQuiet`、`planDrop` 之 `tMax`,與 `WPubsubClientComu` 之 1 ms 脫勾)、JSDoc 範例 2 處(`WPubsubClient.mjs`、`WPubsubServer.mjs`);`WPubsubClient.mjs` 之 4 處計時器各有對應之 `clearTimeout`(`release`、`cancelDrop`、`endDrop`、`handleMessage` 內之重設),新增計時器須同時有清除之路徑;**例外**:`WPubsubClientComu` 之 1 ms 脫勾計時器(`inner.onMessage` 內,不保存 handle、無清除路徑)——只 1 ms、不拖住行程,非本規則所指之成因;`clear()` 前 1 ms 內到達之訊息,仍會於 `clear()` 後執行其 `procFun` 與回覆(回覆之 `publish` reject,於 console 記一行),為既有行為、本輪不改(列〈已知缺口〉);Grep `reject\(errWaitOnline\)` 須 2(`waitOnline` 內 `Promise.reject` 1、`abort` 內 1),`errCleared` 另回傳它 1.
- 站點:`src/WPubsubClient.mjs`(`bCleared`、`errWaitOnline`、`errClear`、`errCleared`、`waiters`、`waitOnline`、`clear`)、`src/WPubsubClientComu.mjs`(`procSubscribe` 之 `catch`).
- 測試:`test/api-clear-waiters.test.mjs`(埠 8786)T-CW-01~13(14 個 `it`,T-CW-10 分 qos 1、2)與 `test/tools/childClearExit.mjs`:T-CW-01(`clear()` 當下三種等待者立即 reject、監聽歸零、長計時器皆被清)、02(`clear()` 後之呼叫立即 reject、無新計時器)、03(曾上線後離線之等待者)、04(已喚醒者不受影響;其計時器被 `clearTimeout` 之次數於喚醒時為 1、其後 `clear()` 仍為 1,證已了結者自 `sWaiter` 移除,殺 mutcheck 之 `sWaiter.delete(abort)` 兩項存活)、05~08(子行程不呼叫 `process.exit`,自 RESULT 行起 5000 ms 內自然結束;離線用戶端、broker 關閉後、離線之服務調用、已連線之服務調用)、09(埠被占用之伺服端 `clear()` 即返回、自然結束)、10(首次訂閱前發布之訊息不送達之設計事實,qos 1、2)、11(已連線時 `clear()` 之後、`close` 之前才呼叫者:不懸置,立即 reject `'client cleared'`〔1.0.118 以前為 mqtt.js 之 `Error('client disconnecting')`〕,不掛計時器)、12(離線之等待者存在時於 `offline` 監聽器內呼叫 `clear()`:等待者皆立即 reject、計時器與監聽皆清、不再重連;釘住第 2 點)、13(離線之等待者於 `connect` 監聽器內同步 `clear()`:已被喚醒者 reject `'client cleared'`、不懸置)、14(見 R-COMU-09)、15(位址解析未完成之伺服端 `clear()` 後行程自然結束,R-BROKER-12);第 6 點之「不論引數是否有效」與讀取引數期間呼叫者另見 `test/api-publish-guard.test.mjs` T-PG-03~06、20、21(`close` 監聽器內呼叫者屬連線已關閉).修前(HEAD 鏡像根)7 failing(T-CW-01、02、03、05、06、07、12)、7 passing(T-CW-04、08、09、10×2、11、13 為行為保持);修後 14 passing(新檔單獨於全機 CPU 滿載〔低於標準優先權之燃燒行程 8 個〕下連跑 6 次亦皆 14 passing,期間 `msExit` 之 5000 ms 與 `clearMs` 之 3000 ms 門檻未觸發).
