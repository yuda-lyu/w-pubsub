# 累積經驗:aedes、mqtt.js 之行為與升版、broker

本檔為 `experience.md` 之分冊(2026-12-30 起,只搬移),總說明與索引見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依索引找到所在之檔.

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

## 遺囑主題之檢查與清理端移除失敗(2026-12-20,pb1423)

- **空字串之遺囑主題要手組 CONNECT 封包**:`mqtt`／`mqtt-packet` 之 `generate` 以 `!will.topic` 拒絕產生(訊息 `Invalid will topic`),用本套件或 mqtt.js 之用戶端造不出空主題案;以 `net` 直送位元組並讀 CONNACK 第 4 位元組為回碼(`test/api-will-sweep.test.mjs` 之 `rawConnect`).
- **收嚴 CONNECT 會牽動用線上用戶端造清理端夾具之舊案**:T-SWEEP-01 之 `default` 場景原以線上用戶端帶 101 層遺囑寫入紀錄,收嚴後該用戶端連不上而子行程離開碼 1;夾具改以 `persistence.putWill`(本 broker 之紀錄)直接寫入.
- **清理端要分辨移除成敗,不可經吞錯之包裝**:R-BROKER-09 之 `delWill` 包裝把拒絕吞掉並回 `undefined`,清理端照舊呼叫即把失敗當成功回報;改持包裝前之原函數.注入故障掛在 `persistence.asyncPersistence.delWill`(產品所持之函數經此轉呼叫).


## aedes 2.1.0 → 2.2.1 與訂閱索引之缺陷(2027-01-01 ps1583;mqemitter 7.2.0、aedes-persistence-level 9.2.0、mqtt 5.18.1、Node 26.15.1)

- **判斷緩解是否仍需要,以複本逐項拿掉後實跑**:套件根下之暫存夾放 `src`、`test`、`package.json` 之複本,依賴由上層之 `node_modules` 解析;要換依賴版本者,只在複本之 `node_modules` 內放該套件之另一版.同一批測試配「改前 `src`」「改後 `src`」「舊版依賴」「拿掉一項緩解」四類複本,才分得清紅案來自哪一項.結果:`protectDedupe` 與遺囑清理之守門仍需要;`deliver0` 之包裝多餘.
- **拿掉緩解而結果不變,須先確認該測試走得到緩解處**:`deliver0` 之包裝拿掉後全綠,查得訂閱之派發只經 `deliverQoS`(降為 QoS 0 者由其內部轉呼叫),才判為多餘.
- **以全組合列舉找到既有之持久層缺陷**:為驗「多個重疊過濾式」而列 3 個過濾式 × QoS 之 27 種組合,才出現「後訂之 QoS 0 使先訂之 QoS 1 失效」;原有之重疊案只用同一 QoS,測不到.新舊兩版 aedes 皆同,起因於 `aedes-persistence-level` 之記憶體內索引(R-BROKER-14).
- **變異檢查之存活者指出該補正自身之缺陷**:「等待後再查一次是否已接手」一句刪去而全綠,循此推演才發現同一用戶端之取消與新增同時進行時,已取消之訂閱會被放回索引.逐次等待之隨機案(500 次)測不到;「先讀紀錄、再改索引」之包裝須附[不等待而連續呼叫]之案.另一存活者(取消前先接手)則是多餘之碼:原索引之移除只及於所給之過濾式,遂移除.
- **包裝把同步之副作用改成非同步,即改變對外行為**:原方法於呼叫當下(第一個 `await` 之前)即更新索引並送出寫入;補正之前兩版先讀一次資料庫、或把同一用戶端之變更排成一列,訂閱生效晚了約一次資料庫讀取.訂閱後不等完成即發布者(離線期間累積者於上線時一次送出即是)因此遺失自己之 QoS 1、2 訊息:只先讀資料庫者,同一次送出 1 個過濾式 100 輪掉 1 輪;另加排隊者 40 輪掉 8 輪,3 個過濾式則每輪至少掉 2 則;改前皆 0.補正自身之單元測試(逐一等待)與變異檢查全數通過而驗不出,由全套中不相干之 T-PG-01、T-HM-14 轉紅才發現.包裝第三方之方法時,先列出原方法於第一個 `await` 之前做了什麼,包裝後須同樣於當下做完,並以替身斷言[呼叫返回時已送出];改了資料路徑之後先跑一次全套,再做變異檢查.
- **不存之症狀不是「離線才收不到」**:aedes 送出 QoS 1、2 時須更新已存之那一份,持久 session 在線而該份不存在者得 `no such packet` 並中斷連線.看到這個 `client-error` 時先查訂閱索引是否漏列.
- **QoS 2 於收到 PUBLISH 即存並派發**,其後才回 PUBREC;不是收到 PUBREL 才派發.中斷點之測試以「發布者之往返」與「收訊者之往返」分開列,方向相反.
- **中斷須以封包型別為準,不以時間**:轉送端於用戶端連線前即設條件,由連線之起點切分封包,於第 n 個該型別之封包之前或之後中斷(`test/tools/cutProxy.mjs` 之 `cutAt`).恢復轉送後才讀到之舊連線殘留位元組不得再轉送,否則伺服端會多收一個封包而使該格之前提不成立(偶發).
- **伺服端之 `publish` 事件晚於送達訂閱者**:以「已收齊訊息」為同步點後立即斷言伺服端事件數者會得 0,須另等該事件.
- **大量排隊之重現須先占滿派發名額**:一次發布 5000 則並不會排隊(各則即時派發);以一個不讀取資料之訂閱者填滿傳輸緩衝區,其後之訊息才排隊,令其中斷即一次釋放.改前於本機約 2,469 則即失敗.單一連線一次至多交出約 5,000 則,更多者分由數條連線送出.
- **探測腳本以固定毫秒等送達者,於本機負載高時會誤報遺失**:27 種組合之探測以 30、60 毫秒等待時偶有 1～2 組「沒收到」,改為等到達或逾時 3 秒後六次皆一致.下「遺失」之結論前先換成事件或條件等待.
- **相對路徑之測試,兩個工作目錄須位於不同深度**:甲、乙兩夾同層時,`../a/data` 於兩處指向同一位置,改前亦綠而無鑑別力;乙夾改為較甲夾深一層後才轉紅.乙夾內於[誤解析之位置]放內容不是資料庫之同名資料夾,改前即於開庫時失敗;伺服端先監聽、後得資料庫錯誤,故測試之子行程於整個流程中都等 `broker-error`,一得到即回報,不等到安全上限.
- **本機跑測試時一律掛「未給位址之監聽改為 `127.0.0.1`」之守門**:部分既有測試建構伺服端時未給 `host`,不掛者會短暫監聽全部介面.掛此守門時 `api-opt` 之 T-HOST-01(斷言未給位址即監聽全部介面)必紅,改前之 `src` 亦同,不是回歸.
- **舊資料相容**:以 2.1.0 寫入訂閱、離線之 QoS 1 與 2、保留訊息、三種未完成之 QoS 2 往返與遺囑,寫入端不關閉即結束行程,再由 2.2.1 開啟:逐則送達,沒有錯誤事件,遺囑發布後移除.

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
