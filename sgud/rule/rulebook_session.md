# 規則帳本:session 與延後確認(`opt.handleMessage`)

本檔由 `rulebook_comu.md` 於 2026-12-30 續拆(只搬移,標題與內容不變),索引見 `rulebook.md`.內文之「本檔」「上節」「下表」等為拆分前之說法.

### R-SESS-01 session 依 clientId 之有無而定;無 session 之重連使等待中之請求 reject(2026-12-11 新增,ps927b,主控裁示 R3a、R4b、R5a)

- 規則:
  - `WPubsubClient`(含 `WPubsubClientComu`)未給 `clientId`(未給／`undefined`／`null`)者以 `clean: true` 連線(自動產生 `cl-<id>`,短暫斷線期間之訊息不補收);給了有效 `clientId` 者 `clean: false`(持久 session,離線補收,R-PERSIST-01 不變).
  - `WPubsubClientComu` 於重連之 connack 為接受而 `sessionPresent` 為 `false` 時,斷線前已送出而仍在等待之請求 reject 固定字串 `'connection lost'`(不待逾時,`timeout` 為 `0` 亦然);`sessionPresent` 為 `true` 者照常等待補收.是否已送出以請求自身之狀態判定(`job.mid`:交給 mqtt.js 時取得之封包識別碼,`null` 即尚未交出),不以斷線時是否在等待清單判定:等待清單含尚未送出者.尚未送出者(斷線期間才發出〔含於 `offline`、`close` 監聽器內呼叫〕,或上線被喚醒後隨即又斷線)續等,於再上線時送出一次(2026-12-31 fi1952).已交給 mqtt.js 而未到達 broker 者無從分辨,視為已送出.判定依 `sessionPresent`,故**指定 clientId 而 broker 遺失 session**(如換 storage 重啟)者同樣 reject——為裁示 R4b 之一般化(以 broker 實際是否保留 session 為準,而非以有無 clientId 推論).
  - 內部掛鉤:`WPubsubClient` 於 mqtt.js 之 `packetreceive`(CONNACK 為接受而 `sessionPresent` 為 `false`)呼叫 `inner.onSessionNone()`(先於 mqtt.js 重送暫存,R-COMU-10),早於對外事件之派發;此時本次連線尚未送出任何請求,故已送出者皆屬斷線前;`inner` 經 `src/clientInner.mjs` 之 `WeakMap` 取得,不屬公開介面.
- why:修前一律 `clean: false`,未給 clientId 者每次產生新 id,結束後之 session 永不回來,broker 持續替其排隊他人之請求與回應(死 session 成長);改 clean session 後,自動 id 者斷線期間之回應不會再送達,等待者若不了結即懸至逾時(`timeout` 為 `0` 則永久).
- 風險(README 載明):`'connection lost'` 之請求可能已被服務端執行;重試非冪等之服務可能重複執行.
- 不做(主控裁示):不清理既有 storage 內之舊 session(R8a;README 建議升版時清空 storage);指定 clientId 而永不回來之死 session(R7a,state〈已知缺口〉).
- 盤點:Grep `clean: bAutoId` 於 `src/WPubsubClient.mjs`(須 1);Grep `inner\.onSessionNone\(`(須 1,在 `packetreceive` 監聽內);Grep `job\.mid !== null` 於 `src/WPubsubClientComu.mjs`(須 1);Grep `online = false` 於 `src/WPubsubClient.mjs`(須 4:宣告,與 `offline`、`close`、`end` 監聽之派發之前);Grep `settle\(false, 'connection lost'\)` 於 `src/WPubsubClientComu.mjs`(須 1).
- 站點:`src/WPubsubClient.mjs`(`clientId` 之讀取與 `clean`、`packetreceive`)、`src/WPubsubClientComu.mjs`(`waits`、`inner.onSessionNone`).
- 測試:`test/api-session.test.mjs`(埠 8777;以 `captureBroker` 讀 broker 之 client 與持久化之訂閱、`capturePersistence` 數排隊)T-SESS-01(未給者 `clean`、結束後不留訂閱;對照有給者保留)、02(未給之呼叫端結束後不被排入他人之請求與回應)、03(有給之呼叫端結束後只留收件 topic 之訂閱、不隨他人流量成長)、04(未給者短暫斷線期間之訊息不補收)、05(無 session 之重連使斷線前之等待者 reject `'connection lost'`,`timeout:0` 亦然;斷線期間發出者照常;對照有給者補收而不 reject)、07(有給 clientId 而 broker 已無其 session〔斷線期間移除其持久訂閱與 QoS 2 收件紀錄,重連之 connack `sessionPresent` 為 `false`〕:斷線前之等待者亦 reject `'connection lost'`,其後調用照常;殺「以有無給 clientId 推論」之變異)、08(未給 clientId 之提供者以 clean session 連線,結束後不留請求 topic 之持久訂閱、不被排入他人之請求;對照有給者保留).07、08 為 2026-12-11 外審補案;06 見 R-COMU-08.`test/api-comu-settled.test.mjs` T-SET-01(`gap` 階段)、06、11(已送出〔已獲確認與未獲確認〕者拒絕,未送出者續等並恰送出一次;未給與有給 `clientId` 各一案).

### R-SESS-02 QoS 2 之往返中斷後重連:有給 `clientId` 者恰處理一次,其後之收發不受阻(2027-01-01 新增,ps1583)

- 規則:往返於 PUBREC、PUBCOMP 之前後任一處中斷,重連後之處理次數如下;其後之發布與收訊照常,伺服端不留未完成之往返.

| 用戶端於該往返之身分 | `clientId` | PUBREC 前 | PUBREC 後 | PUBCOMP 前 | PUBCOMP 後 |
|---|---|---|---|---|---|
| `WPubsubClient` 發布 | 有給 | 1 | 1 | 1 | 1 |
| `WPubsubClient` 發布 | 未給 | 2 | 1 | 1 | 1 |
| `WPubsubClient` 收訊(含 `handleMessage`,須搭配 `clientId`) | 有給 | 1 | 1 | 1 | 1 |
| `WPubsubClient` 收訊 | 未給 | 0 | 0 | 1 | 1 |
| `WPubsubClientComu` 提供者收請求 | 有給 | 1 | 1 | 1 | 1 |
| `WPubsubClientComu` 提供者收請求 | 未給 | 0(呼叫端逾時) | 0(呼叫端逾時) | 1 | 1 |
| `WPubsubClientComu` 呼叫端收回應 | 有給 | 結果送達 | 結果送達 | 結果送達 | 結果送達 |
| `WPubsubClientComu` 呼叫端收回應 | 未給 | `'connection lost'` | `'connection lost'` | 結果送達 | 結果送達 |

- 未給 `clientId` 者為 clean session,伺服端於重連後不記得未完成之往返:自己發布而未得 PUBREC 者由 mqtt.js 於新 session 重送,成為另一則(2 次;README 已載);自己收訊而未完成者不補收(R-SESS-01).
- `sessionPresent` 之判準(與 R-SESS-01 之關係):aedes 2.2.0 起,有給 `clientId` 而沒有任何訂閱、但有未完成之 QoS 2 往返(已收 PUBLISH、未收 PUBREL)者,重連之 CONNACK 之 `sessionPresent` 為 `true`(之前為 `false`).**R-SESS-01 之判準仍成立**:服務調用之請求必於收件 topic 之訂閱成立後才送出(R-COMU-08),故「有已送出之請求」者必有訂閱,`sessionPresent` 本即為 `true`;只有未完成往返而無訂閱者,是 broker 確實記得該 session 之一部分,其重送之訊息不會執行第二次.未給 `clientId` 者恆為 `false`.
- 限制(README 已載):固定 `clientId` 之用戶端行程於往返中結束而不再完成者,該則仍計入 `maxInflightInbound`(aedes 預設 1000,本套件未改);累計至 1000 後該 `clientId` 之 QoS 2 發布被拒而斷線(`client-error: maxInflightInbound exceeded: …`),以 clean session 連線一次或重新啟動伺服端解除(2027-01-01 實測;2.1.0 每次連線重新計算).同一 `clientId` 之新行程沿用未完成者之封包識別碼時,該則會被視為重複(MQTT 協定之固有限制).
- 測試:`test/api-qos2-resume.test.mjs` T-QOS2-01(上表各格,另斷言重連之 `sessionPresent` 與其後兩則之收發)、02(無其他錯誤事件、伺服端無殘留之往返);呼叫端送出請求之往返見 `test/api-comu-settled.test.mjs` T-SET-01(階段 `pubrec-lost`、`pubrel-lost`、`pubcomp-lost`、`response` 即四個中斷點).中斷以 `test/tools/cutProxy.mjs` 之 `cutAt` 依封包型別為之,不以等待時間.

### R-HANDLE-01 `opt.handleMessage`:處理函數了結且成功後才向 broker 確認(2026-12-16 新增,排程第 1282 項)

- 規則(需求:使用端把訊息處理完〔如寫入收件匣〕才確認,處理中當掉、斷線或處理失敗者由 broker 重送):
  1. 讀取見 R-OPT-02.未給、`undefined`、`null` 時不掛任何覆寫,收訊與確認時點(收到即確認)與前版相同.
  2. 給了才覆寫 mqtt.js 兩處掛點:`client.handleMessage`(呼叫處理函數,回呼後才確認)與 `client.options.customHandleAcks`(該封包須跳過者,於送 PUBREC、派發 `message` 前以錯誤回呼).依賴 mqtt 5.17.0 起之結構(5.18.0、5.18.1 核對仍成立〔後者之 `handlers/` 與前者逐檔相同〕;5.18.0 只改 QoS 1 給非 0 原因碼時直接回 PUBACK 而不派發,本套件以錯誤回呼跳過、不給原因碼,不受影響):`handlers/publish.js`(QoS 1:`customHandleAcks` → `message` → `handleMessage` → PUBACK;QoS 2:`customHandleAcks` → 記入 `incomingStore` → PUBREC;QoS 0:`message` → `handleMessage`)、`handlers/pubrel.js`(`message` → `handleMessage` → 刪記錄、PUBCOMP)、`client.js` 之封包佇列(前一封包回呼後才取下一個).升級 mqtt 時須跑本規則之測試.
  3. 引數與同一則 `message` 事件之值相同:`message` 監聽器以 `WeakMap`(封包 → `{ topic, message }`,非本套件格式者另有 `raw`〔R-MSG-01〕)記下,`handleMessage` 取用;取不到(該則被跳過)即回呼跳過標記.事件與處理函數各給一份副本:物件各一份(改寫事件物件之鍵不影響處理函數所得),`raw` 之位元組亦各一份(2026-12-29 ps1925;就地改寫互不影響),後者只在有人取得事件(有 `message` 監聽器,或使用端已覆寫回傳物件之 `emit`)時多複製一次;是否覆寫以建構時之 `emit`(`emitRaw`)比對.`message` 為物件者仍為同一參照;同一事件之各監聽器共用同一物件.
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
