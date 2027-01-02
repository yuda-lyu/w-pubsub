# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.

較早之章節於 2026-12-30 抽出至下列各檔(只搬移,標題與內容不變),需要時以項次或代號 Grep:

| 檔 | 內容 |
|---|---|
| `experience_broker.md` | aedes 0.x → 1.x、1.2.0 → 2.1.0、2.1.0 → 2.2.1(緩解是否仍需要之驗法、訂閱索引之缺陷、QoS 2 中斷點之測法),mqtt 5.16、5.17.0 → 5.18.0 之行為與升版;保留訊息串流之錯誤;遺囑主題之檢查與清理端移除失敗;收取量上限與提供服務端之等待 |
| `experience_client.md` | 事件驅動等待上線(ps814);超長字串欄位、`opt.token`、`unsubscribe`、`subscribe`、`publish` 之 `qos` 等引數檢核(ps1082、ps1091、ps1091b、ps1091c);`clear()` 後殘留之計時器(ps1300) |
| `experience_comu.md` | 服務調用之編碼、逾時與清理(ds901w、sn901a);topic 分離與 session(ps927b);延後確認 `opt.handleMessage` 之陷阱(ps1282a);編碼、快照與伺服端 `clear()`(ps1765);請求之了結與 mqtt.js 之暫存(ps1925);斷線時請求之歸類、讀引數途中之 `clear()`(fi1952) |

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

## 待送資料之進度、未獲接受之通知、IPv6 之 WebSocket(2027-01-02,晚於 1.0.122)

- **`net.Socket` 之送出看不出進度**:累積之資料併為一次送出,全部送完才通知;`bytesWritten` 含尚未送出者.故改為一次只交一塊,送完一塊即為有進度(`src/genStallGuard.mjs`).
- **在 socket 前加一層寫入端,會失去系統一次收下整批資料之行為**:Windows 於送出緩衝尚有空位時,一次寫入不論多大皆收下並立即回報完成.該層若待全部送完才發出 `drain`,等待 `drain` 之上層即多等到對端收完為止;故尚未送完者不逾一塊時即收下其後整批.單元測試與「不讀取」之情形都看不出來,須於「對端慢而仍在收」時量 `write()` 至 `drain` 之時間,並與直接寫入 socket 者並列.
- **同一速度於兩個平台之間隔差很多**:對端每秒收 32 KB 時,相鄰兩塊之間隔於 Windows 最長約 9 秒,於 Linux 最長 47 秒(送出緩衝須空出約三分之一才再收資料).Linux 另看 `/proc/net/tcp` 之未確認位元組數.預設時限須兩個平台都量過才定.
- **計時器先於 I/O 之回呼執行**:事件迴圈被占用後,檢查用之計時器先跑,直接判定會把已送完者當成沒有進度;於計時器內以 `setImmediate` 延後判定.
- **使一條連線之緩衝填滿所需之量不可寫死**:本機迴路於 Windows 約數百 KB 即滿,於 Linux 可收下數 MB.測試逐次加送,至「已交給系統者少於所送者」為止;判定內有真實之讀檔者(Linux),以假時鐘推進後須等讀檔完成才斷言.
- **aedes 於連線中斷時,對仍在送出之每一則 QoS 1 各另發一次 `client-error`(`connection closed`)**:則數依當時送到哪裡而異,斷言中斷原因者須先濾去該訊息,不寫死總數.
- **CONNACK 拒絕(token 不符)後 mqtt.js 不自行重連**,`error`、`close` 各一次;對端拒絕 TCP 連線者則持續重連.同一測試表內兩者之期望次數不同.
- **測試用之轉送端自己也會使資料停住**:使一側停讀後沒有恢復,收不到伺服端已中斷之通知,看似產品沒有中斷.停讀與恢復須成對.
- **mqtt.js 取自網址之 IPv6 主機不帶方括號**,組 WebSocket 網址時即無法解析;以 `transformWsUrl` 由原主機組出.「有沒有走 WebSocket」不可由協定判斷:瀏覽器版把 `mqtt` 亦改走 WebSocket.
- **為舊版相依所作之改寫,以「已安裝之每一種建置檔各實跑一次」判斷能否移除**:`ssl`、`tls` 改寫為 `mqtts` 是為 mqtt 5.16.1 之瀏覽器版;5.18.1 之四種建置檔皆以 `wss` 連線才移除,並把該檢查留成測試(R-OPT-05f),日後升版轉紅即知須恢復.
- **`rd.pick` 與自寫之快照只差「給了 `null` 之鍵」**:前者帶 `null`,後者不帶.下層以 `rd`、`rd.strict*` 讀取者兩者皆視為未給;會以 `rd.read` 直接取值者才有差別.以建構之拋錯、交給 mqtt.js 之選項與提示三者端到端比對 1,425 種輸入,無因此而異者.
- **README 之升版說明依版本累積各節,讀者要自己拼出「從我的版本到現在要改什麼」**:併為一張「版本、改變、要做什麼」之表,只留使用端須動作者;理由與前因留在規則帳本之變更紀錄.
