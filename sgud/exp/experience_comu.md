# 累積經驗:服務調用、編碼與延後確認

本檔為 `experience.md` 之分冊(2026-12-30 起,只搬移),總說明與索引見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依索引找到所在之檔.

## 服務調用之編碼、逾時與清理(2026-12-05 ds901w)

- **wsemi 計時器之 `onTrace` 契約是單一事件物件**:`pmTimeout` 經 `getTrace` 呼叫 `onTrace({ type, ms })`,不是 `(type, info)`.要同時記錄「是否逾時」與轉交使用者時,包裝函數須收一個事件物件並交還使用端回調之回傳值(`trace(e){ if(e.type==='timeout') bTimeout=true; return onTrace(e) }`,理由見下節);寫成 `(type,info)` 會使 `bTimeout` 永不為真、使用者收不到事件,且會把 pmTimeout 之 Error 原樣傳出而非固定字串.
- **resolve 一個 Promise 會採用其狀態**:測試中以 `new Promise((resolve)=>{ received=resolve })` 等服務端收到請求時,`received(pm)` 會讓外層 promise 一直等到 `pm` settle(看起來像服務端沒收到);要傳值就用包裝物件或無參 `resolve()`.
- **凍結 `setTimeout` 會連服務端之脫勾一起凍結**:`WPubsubClientComu` 之 message 處理以 `setTimeout(...,1)` 脫勾,若在假時鐘下呼叫有服務端之往返,服務端不會處理而請求懸置.測「請求端逾時」用無人服務之 topic(或把真實時鐘之往返與假時鐘之逾時分兩段),不要在有服務端往返時凍結 `setTimeout`.
- **修前紅不一定要切 git**:把目前 `src` 快照到 `tmp`,以先前之 pre 副本覆蓋 `src` 跑修前測試,跑完再以 post 快照還原;快照要在最後一次 lint 修正後重新取,否則會還原掉修正.
- **遮罩不必自行解析網址**:`maskDiagErr` 之 `getCtx`(cred 預設 true)已內建網址帳密、憑證鍵值對與 Bearer 樣式;`getDiagSecrets({ values:[token] })` 只需帶 broker token,Error 訊息內之 `mongodb://u:pw@h/db` 與 `cause` 即會遮.

## 服務調用之編碼審計(2026-12-05 sn901a)

- **不要以「遞迴到堆疊溢位」當循環偵測**:replacer 每次回傳新物件時,`JSON.stringify` 偵測不到指回祖先之循環;原以 `RangeError` 接住退回,但溢位若落在 `maskDiagErr` 內部會被它的 `catch` 吞掉而「成功」送出巢狀垃圾,同一測試換前面多幾案就從綠轉紅(舊寫法於 sn901a 之測試檔 10 跑 10 紅,於原 35 案之檔全綠).改為同一來源回同一轉換結果,讓 `JSON.stringify` 自己判循環.
- **`JSON.stringify` 先套 `toJSON` 才呼叫 replacer**:以 replacer 對某類值(如 Error)做處理時,replacer 收到的是 `toJSON` 之結果,帶 `toJSON` 之 Error(AxiosError 即是)整個繞過;要以 `function(k, x)` 之 `this[k]` 取原值判定.凡「任意深度之某類值」之規則,測試資料須含自定義 `toJSON` 者.
- **包裝使用端回調時要交還其回傳值**:wsemi `getTrace` 只對「它呼叫的函數」之回傳值掛 `catch`;包裝函數丟掉回傳值,使用端 async 回調之 rejection 即成未處理(Node 預設結束行程).回調類功能一律測「回傳 rejection」之案.
- **console 之固定詞彙不得夾線上值**:`procInput` 之外層 `func` 是線上傳入者,`core` 內同名變數才是本地值;寫記錄前看清楚該名稱來自哪一層.
- **判定「是不是 Error」不用鴨子型別**:lodash `isError` 把任何具字串 `name`、`message` 之非一般物件當 Error,使成功值內之類別實例被遮罩改寫;本套件改用 `instanceof Error` 加內部標籤(跨 realm 之 Error 只能靠標籤).換判定前先確認遮罩副本仍通過新判定.
- **只讀自有屬性之遮罩看不到原型存取器**:`DOMException` 之 `name`、`message` 是原型存取器,`maskDiagErr` 回原物件;凡「先遮罩、再以存取器取欄位」之寫法,須以這類值實測.(wsemi 1.9.108 起改讀原型存取器,新行為見下〈相依升版使計次型測試失真〉.)
- **背景變異批次被中止時要回驗原始碼**:批次以「改檔→跑→還原」進行,行程被停掉即停在改過之狀態(本輪實例:`clear()` 內多一行 `break`);停掉後與快照逐位比對.
- **盤點指令寫完須實跑**:以訊息字串計數時,JSDoc 與註解也會命中,盤點樣式要寫成只命中程式行(如含 `Promise.reject(`).
- **清理類邏輯可用行為觀察**:`kpPm` 是閉包不可見,但「了結後同 `id` 之無效回應走無等待者路徑(記錄 `invalid mode`)」可證已清除.
- **多位元組與逐一邊界**:以位元組為單位之上限,只用 ASCII 之測試分不出「位元組」與「字元數」.

## 服務調用之 topic 分離與 session(2026-12-11 ps927b,第一期)

- **`server-listen` 不代表 broker 已建立**:`server.listen` 於建構時即執行,`Aedes.createBroker` 為 async 而晚完成;測試於 `server-listen` 後即讀 broker(`clients`、持久化)時偶發取不到(修前鏡像之 `before` 即以「須取得 broker 與持久化之實例」失敗).`captureBroker()` 另給 `ready()` 等 `createBroker` 回傳後才取用.修前紅之第一次失敗若在 `before`,先查是否測試本身之競態,再判斷修前紅.
- **mqtt.js 之 connack 由 `connect` 事件之第一個引數取得**(`sessionPresent`);其內部 connect 處理先於使用端監聽器,`clean || !sessionPresent` 時自動重新訂閱已知之 topic,故 clean session 之收件 topic 於重連後仍在,不必自行重訂.
- **`clean: true` 之重連使斷線前之等待者永遠等不到**:回應於斷線期間送達 broker 而無 session 可排;判定改依 connack 之 `sessionPresent`(而非「有無 clientId」),故固定 id 而 broker 遺失 session 者同樣了結.斷線時只記「曾上線後之第一次 `close`」之等待者,重連失敗之多次 `close` 不覆寫.
- **收件 topic 延到首次調用才訂閱**:只提供服務者之訂閱維持只有請求 topic(既有 `R-COMU-02`、`pubsub_comu.test.mjs` 之訂閱序列因此不必大改);首次調用須等 SUBACK 再發布,否則回應可能先於訂閱生效而遺失.訂閱 Promise 失敗時以「仍是同一個 Promise 才清除」避免清掉之後之重試.
- **協定改動之測試盤點以「raw 用戶端扮演一端」之案為主**:凡以 raw 用戶端發回應或請求者(`api-comu-rpc` 之 05j、06j、06n、06p、07b~j,`api-proto-key` 之 R-CLIENT-01,`api-comu` 之 PUBCOMP 閘門)皆編碼了舊協定;先 Grep `mode: 'output'`、`mode: 'input'`、`subscribe(` 於測試目錄列出,逐案判定改寫或維持.閘門之判定式改為不依 topic(以 `mode` 與 `func` 判)即與協定無關.
- **`server-listen` 之引數新增欄位時,既有事件序列之逐位斷言要正規化**:`address` 隨機器之 IPv4／IPv6 而異,序列測試只取 `port`,`address` 另於專屬案驗.
- **碰撞分析要找反例而不只看前綴**:`clientId` 可含 `:`,若不保留 `wpubsub/` 前綴,`serviceName` `wpubsub/res/X` 加 `func` `f` 之請求 topic 即等於 `clientId` `X:f` 之收件 topic;保留前綴後請求 topic 不可能以 `wpubsub/` 開頭.
- **兩處 `invalid mode` 之分工隨分派改變**:修前每則訊息同時交 `procInput` 與 `procOutput`(上節〈機械變異存活者之處置〉第 3 點之前提);改為依 topic 分派後,兩處各管請求 topic 與收件 topic,07j 改為同一則訊息分別送兩種 topic.
- **mqtt.js 之 SUBACK 拒絕(128)不帶 `code`**:mqtt 5.17.0 之 ack 處理先建帶 `code = 128` 之錯誤,其後於 client 端改包為 `ErrorWithSubackPacket(message, packet)`,`code` 遺失;斷言改看 `err.packet.granted` 含 128(訊息為 `Subscribe error: Unspecified error`).以 broker 之 `authorizeSubscribe` 回 `cb(null, null)` 即可造出 128(T-SESS-06).首版以 `err.code` 斷言而紅一次.
- **aedes 之 `sessionPresent` 只看「有無已存之訂閱」**:aedes 1.2.0 之 connect 流程以 `subscriptionsByClient` 取訂閱,有則 `sessionPresent` 為真;固定 id 而 broker 已無其訂閱者重連時即為 false.測試要造「固定 id 而 broker 遺失 session」:以 `captureBroker` 關閘扣住重連、`cleanSubscriptions({ id })` 清其訂閱後再開閘(T-SESS-07).
- **外審指出之缺口先寫成 `--custom` 變異再補案**:把「應被抓而未抓」之改法寫成 mutcheck 之 custom 變異(錨點取原始碼片段),補案後以 `--custom` 跑,確認新案確實殺之;避免補了案卻沒有鑑別力.
- **查檔案行尾以 node 計 `\r\n` 數**:Git Bash 之 `grep -c $'\r$'` 對部分檔之結果不可靠(本輪誤判一次);以 node 讀檔計 `\r\n` 與 `\n` 數,或 `git ls-files --eol` 為準.本套件 README.md、src/WPubsubClient.mjs、src/WPubsubServer.mjs、srv.mjs 為 CRLF,其餘 src、test、sgud 為 LF.
- **超過 65535 位元組之 topic 交給 mqtt.js 之 `subscribe` 會使行程結束,不是只 reject**:mqtt 5.17.0 之 `subscribe` 先把等待 SUBACK 之 Promise 登記於 `outgoing`,再 `_sendPacket`;封包無法編碼時後者同步拋 `TypeError`(呼叫端得此錯誤),但已登記之 Promise 不在其 `.catch` 範圍內,斷線時被以 `Connection closed` 拒絕而無人處理,行程以 exit 1 結束.故凡「組出之 topic」(含 `wpubsub/res/<clientId>`)皆須於交給 mqtt.js 前以 `chkTopicPub` 擋下(R-COMU-08).外審只說「會超過上限」,初評時以讀碼推論後果為「reject、不回覆」而判低,實跑探測才見行程結束——判嚴重度前先以最小探測實跑,不以讀碼推論.

## 延後確認(`opt.handleMessage`)之陷阱(2026-12-17 ps1282a;mqtt 5.17.0、aedes 1.2.0 實測)

- **確認只以 `messageId` 辨認,且送到「呼叫回呼當下」之連線**:舊連線之處理函數其後成功時直接回呼,mqtt.js 把 PUBACK／PUBCOMP 寫到新連線——aedes 每連線之 `messageId` 由隨機起點編號、重送沿用原 id,故該 id 可能正屬另一則尚未處理成功者(該則即遺失),或同一則送兩次確認而第二次刪掉沿用該 id 之另一則.現行規則:只送給「目前連線已交付而尚未確認」之同一則(R-HANDLE-01 第 10 點).
- **斷線空檔之確認會排入佇列、CONNACK 時送出**(`client.js` 之 `_storePacket`);重連瞬間送出之確認又可能正值 `aedes-persistence-level` 改寫重送紀錄(`#updateWithBrokerData` 先刪 by-id 鍵再寫)而被忽略.曾試以「離線期間成功者記號、重送時直接確認」處理,因此競態失敗,改為一律不送、由重送之呼叫確認.
- **佇列逐一處理使一切封包停下**:處理函數未了結前,本端發布／訂閱之確認、PINGRESP 皆不處理.keepalive 只於收到 PUBACK／PUBREC／PUBCOMP／SUBACK／UNSUBACK／PUBREL／AUTH／PINGRESP 時重排(送出與收到 PUBLISH 皆不重排,`handlers/index.js`),故預設 60 秒下單次呼叫逾約 30 秒即可能逾時斷線(不是「90 秒」);積壓累計亦然.
- **回呼 mqtt.js 後立即 `destroy()` 會丟掉剛送出的確認**:`mqtt-packet` 之 `writeToStream` 先 `cork()`、下一輪事件迴圈才 `uncork()`,同步銷毀 socket 即丟棄緩衝(不需寫入背壓).曾因此使「持續收訊達上限後斷線」那次呼叫之成功確認遺失、該則重做.現行:先停止交付本連線其後之 QoS 1/2、200 ms 後才斷(R-HANDLE-01 第 6 點,T-HM-17).
- **`done()`(回呼 mqtt.js)可能同步交付下一封包**:回呼函式返回前 mqtt.js 之 `Writable` 即處理下一段緩衝,下一次 `handleMessage` 已在執行;回呼之後的收尾(計時器、狀態)須先確認沒有新呼叫(曾因此在下一則處理中排定 200 ms 斷線).
- **計時器之決定性測試**:只攔截被測模組所建之 `setTimeout`／`clearTimeout`(以呼叫端堆疊辨認),由測試決定何時觸發;broker、mqtt.js 重連之計時器照舊(`test/api-handle-msg.test.mjs` `fakeClientTimers`).
- **`end(false)` 要 mqtt.js 續處理佇列**:有在途之本端發布或佇列積壓時,`clear()` 須先放行處理中之呼叫(不確認),否則永不返回.
- **探測手法**:`mqtt.connect` 是 ESM 命名空間之 getter 不可覆寫;要注入套件未開放之選項(如 keepalive),改包 `mqtt.MqttClient.prototype.connect` 並於其中改 `this.options`.
- **測試非同步輔助函式不可直接回傳「要保留為未了結」之 promise**:`return pSub` 於 async 函數內等同 `await pSub`,與閘門互等而死鎖;包成 `return { pSub }`.

## 編碼、快照與伺服端 `clear()`(2026-12-29 ps1765;aedes 2.1.0、mqtt 5.18.0、wsemi 1.9.129、Node 26.15.1)

- **`JSON.stringify` 之 replacer 攔不到 `toJSON`**:次序為取值 → `toJSON` → replacer,等 replacer 看到 Error 時其 `toJSON` 已執行.要「不呼叫」只能在處理父層時先換掉子層.換掉之作法(回傳父層之淺層副本)會使 `JSON.stringify` 自身之循環偵測失效(每層皆為新物件),須自行以祖先對應到同一份副本.
- **改寫編碼函數後之對拍**:以固定種子產生巢狀、共用參考、`Date`、自訂 `toJSON`、`undefined`、空洞、包裝值、`__proto__` 鍵之隨機值,新舊兩版比對輸出字串與是否拋錯(2 萬案);對拍工具先植入 5 種差異確認驗得出,才採信「0 處不同」.「共用參考各自複製」之植入對輸出無影響,不能用來驗工具.
- **對拍之 0 處不同只涵蓋產生器造得出之值**:上項之產生器沒有自訂 `Symbol.toStringTag` 之值,「包裝值自稱 `Object`」之差異漏掉;由機械變異之存活項(把標籤之引數改成 `undefined` 而結果不變)逐一推演才發現.判斷一項存活為等價前,先把「哪些輸入會使兩者不同」寫成格表實跑,不只憑推論.格表亦會漏軸:修正後以 268 格驗過而填為等價,次輪同一行之存活項再推演,才發現格表沒有「BigInt 包裝值而無字串標籤」(內建標籤仍為 `Object`),故寫等價前另逐一列出該判定所依賴之每個性質(此處為標籤之來源)各有哪些取值.
- **同一份 opt 由兩層各讀一次,只有存取器才看得出**:一般物件兩次讀得之值相同,測試恆綠;須以每次回不同值之存取器驗.
- **`server.listen(port, host)` 之後立即 `server.close()` 關不到**:位址解析未完成時 `server.listening` 為假,而解析完成後仍會開始監聽.
- **攔下 `listen` 或 `dns.lookup` 之測試替身,須仿真實之完成通知與引數形式**:前者不派發 `listening`／`error` 時 `clear()` 一直等待;後者於 Node 26 不依 `{ all: true }` 回陣列時,伺服器改聽全部介面而測試照過.本輪兩者皆踩到.
- **封包大小之界線值不連續**:剩餘長度欄由 1 增為 2、3、4 位元組處,線上大小各跳過一個值(如 2097156 不存在),寫界線案時先算出可達之值.
- **斷言選項警告之測試須先 `getOptReader.resetWarned()`**:同一警告於一個行程只輸出一次.`npm test` 各檔分屬不同行程而恆綠,變異檢查(`--bail` 即 `--no-parallel`)之單一行程模式才現形:他檔先觸發同一則者,後面之案收不到.
- **讀 mqtt.js 之回呼不足以知道 `clear()` 後之結果**:`end(true)` 之後不再呼叫未了結之發布回呼;`disconnecting` 為真時各方法以 `Error('client disconnecting')` 立即回錯.本套件於呼叫前先判斷,使外部只見固定字串.

## 請求之了結與 mqtt.js 之暫存(2026-12-29 ps1925;aedes 2.1.0、mqtt 5.18.0、Node 26.15.1)

- **mqtt.js 重連之先後**:收到 CONNACK 後依序為派發 `packetreceive` → 重送暫存內未獲確認之封包 → 全部獲確認後才派發 `connect`.要在重送之前處置者只能掛在 `packetreceive`;掛在 `connect` 已太遲.
- **取得一則發布之封包識別碼**:`client.publish` 之選項 `cbStorePut` 於配置識別碼並存入暫存之當下同步呼叫,此時 `client.getLastMessageId()` 即該則者.`removeOutgoingMessage(mid)` 同步移除並以 `Error('Message removed')` 回呼;識別碼不在暫存內時無動作.
- **broker 保留 session 時不可自行移除未獲確認之 QoS 2**:broker 可能已記下該識別碼,其後同識別碼之另一則會被視為重複,發布端照得成功而訂閱端收不到.只能於 `sessionPresent` 為 `false` 時移除.
- **斷線時 `offline` 先於 `close`**:狀態只在 `close` 更新者,於 `offline` 監聽器內發出之呼叫會被算成斷線前者.
- **造出「喚醒後、判定前」之空檔**:對真實連線加壓不穩定;於 `connect` 之下一個同步點派發 `client.stream` 之 `close`,即可使已喚醒之等待者在接續執行前又回到離線,每次皆重現.
- **以轉送使連線停在指定階段**(`test/tools/cutProxy.mjs`):依封包類型決定放行或丟棄,再中斷,較「等 N 毫秒後斷線」穩定;每格之結果以伺服器端收到之內容為準,並以同一連線上之後續請求為屏障,不以固定時間等待.
- **攔公開方法之測試會失去鑑別力而照綠**:服務調用改走內部之 `deliver` 後,覆寫回傳物件之 `publish` 以計次之案攔不到任何一則,「沒有送出」之斷言恆成立.改攔 `mqtt.MqttClient.prototype.publish`,並加一則一定會送出之對照.
- **新舊對拍不可比較跨連線之先後**:同一則訊息送往兩個連線,誰先收到協定未保證,逐列比較全域次序會得到假差異,且與真差異混在一起看不出.改為逐觀察者各自比較次序,並加「改前對改前」為 0 之對照;植入之差異除離開碼非 0 外,須確認落在應有之觀察者(離開碼非 0 亦可能只是植入之碼有語法錯誤).
- **以會重複使用之識別碼作處置對象者,須測「識別碼換人之後」**:已獲確認之請求若未自清單移除,當次之結果完全正確,要等該識別碼其後由另一則發布使用、又逢無 session 之重連,才會誤移除他人之發布.測法:設定 mqtt.js 之 `messageIdProvider.nextId` 使兩則取得同一識別碼(變異「不自 `sHeld` 移除」原存活,由 T-SET-10 判殺).
- **大小上限之測試須逐站點取恰等之界線值**:只給「遠大於上限」之案時,把主題或 QoS 漏傳給大小判定(各差數個至數十個位元組)仍全綠.以替身量得實際送出者之線上大小,再反推使其恰等於上限之內容長度,三個站點(請求、回應、固定訊息)各測恰等與多 1(T-PG-19).

## 斷線時請求之歸類、讀引數途中之 `clear()`(2026-12-31 fi1952;aedes 2.1.0、mqtt 5.18.1、Node 26.15.1)

- **「哪些請求已送出」以請求自身之狀態判定,不以斷線當下之清單判定**:原於 `offline` 時把等待中之全部請求記為斷線前者,但登記等待者先於交給 mqtt.js,故還在等候上線或等候收件主題訂閱者也被記入,重連而 broker 未保留 session 時一併以 `connection lost` 了結,其實從未送出、其後仍會送出.改以 `job.mid`(`cbStorePut` 配得之封包識別碼)判定後,不再需要 `offline` 之掛鉤.
- **已交給 mqtt.js 而 broker 未收到者,由套件端分辨不出**:兩者皆已有識別碼並在暫存內,只能一律視為已送出.
- **會執行呼叫端程式之處(`toJSON`、存取器)之後,一切「先前已檢查過」之狀態都要重查**:`publish` 於開頭檢查過 `clear()`,編碼時 `toJSON` 內呼叫 `clear()` 者,其後照走大小檢查或等候上線,回報之原因不是 `client cleared`.盤點以「讀引數之後、第一個 `await` 之前」為準,`subscribe`、`unsubscribe` 之 topic 存取器為同一形.
- **逾時由誰了結會改變事件之內容**:逾時函數自行拒絕 Promise 者,`pmTimeout` 之 `settle` 事件為 `by: 'pm'`;由 `pmTimeout` 之計時器了結者才是 `by: 'timeout'`.前者之對外結果相同,只看回傳值之測試恆綠,須以 `onTrace` 斷言.
- **「有無監聽器」不等於「有無接收者」**:覆寫 `emit` 之使用端(如轉發全部事件)沒有任何監聽器而仍收得到事件;以監聽器數判斷是否複製 `raw` 者,事件與 `handleMessage` 會共用同一份位元組.判定須含 `emit` 是否仍為建立時之那一個.
- **記錄全部呼叫之替身,其陣列不可直接以 `deepEqual` 比**:以自有屬性 `push` 攔截陣列之測試會留下該屬性,後一案比對整個陣列時因多一個鍵而紅;改比 `[...陣列]`.
