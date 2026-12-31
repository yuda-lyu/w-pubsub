# 規則帳本:用戶端:`subscribe`、`unsubscribe`、`publish` 之引數

本檔由 `rulebook_client.md` 於 2026-12-30 續拆(只搬移,標題與內容不變),索引見 `rulebook.md`.內文之「本檔」「上節」「下表」等為拆分前之說法.

### R-CLIENT-03 `publish` 之 topic 須為可發布之主題(2026-12-05 新增,排程第 901 項)

- 規則:`src/chkTopicPub.mjs` 為單一判定:原始非空字串、不含 `+`／`#`、UTF-8 位元組長度 ≤ 65535(以 `src/chkByteLen.mjs` 量,R-CLIENT-04).`WPubsubClient.publish` 於等待上線前先判定,無效即 reject 固定字串 `'invalid topic: must be a non-empty string without + or # of at most 65535 bytes'`;不得先等上線、不得送封包.U+0000 實測 broker 接受,本輪不收嚴.`reqServiceFunc` 之組出 topic 共用同一判定.
- why:mqtt.js 不檢查發布 topic;含萬用字元或非字串之 topic 被 broker 拒收後 QoS2 無限重送,`clear()` 亦永不返回(修前實測)。在自有套件內擋下,不向上游通報。
- 盤點:Grep `^import chkTopicPub ` 於 `src/`(須 2:client、comu);Grep `if \(!chkTopicPub\(topic\)\)`(須 2);Grep `Promise\.reject\('invalid topic: `(須 2:client、comu).
- 站點:`src/chkTopicPub.mjs`;`src/WPubsubClient.mjs:13,376-377`;`src/WPubsubClientComu.mjs:17,547-548`.
- 測試:`test/api-comu-rpc.test.mjs` R-CLIENT-03a(萬用字元、非字串、空字串、70000／65536 位元組、多位元組超長皆 reject 且無封包、clear 完成)、03b(`__proto__`、含 U+0000、剛好 65535 位元組含多位元組成功)、03c(`+`／`#` 在最前面、最後與單獨亦 reject、無封包);`test/unit-chk-topic-pub.test.mjs` R-CLIENT-03d(萬用字元在頭、尾、中間、單獨、重複與多位元組字元旁)、03e(非字串與空字串無效,一般字串含 `__proto__`、U+0000 有效)、03f(65535／65536 位元組邊界,單與多位元組及混合).

### R-CLIENT-06 `unsubscribe` 之引數只收非空字串或非空字串之陣列(2026-12-12 新增,排程第 1091 項)

- 規則:`src/WPubsubClient.mjs` 之 `errTopicUnsub(tp)` 為單一判定(`tp` 為 `snapTopic` 之副本;字串與非空字串以 wsemi 之 `isstr`、`isestr` 判定,不用 `typeof`),`unsubscribe` 於 `waitOnline()` 前先 `errTopicUnsub(tp) || errTopicLong(tp)`,有訊息即 `Promise.reject(<固定訊息>)`、不送出、不等待上線、不中斷連線;訊息不含引數之值:

| 引數 | 處置(固定訊息) |
|---|---|
| 非字串且非陣列(物件〔含 `{ 主題: { qos } }`、空物件〕、數字、`NaN`、布林、bigint、symbol、函數、包裝字串 `new String`、類陣列物件、`Date`、`Map`、`Set`、`null`、`undefined`) | `invalid topic: must be a string or an array of strings` |
| 空字串 `''` | `invalid topic: must be a non-empty string` |
| 陣列之項非非空字串(數字、`null`、`undefined`、空洞、物件、巢狀陣列、包裝字串、symbol、bigint、`''`) | `invalid topic[i]: must be a non-empty string`(`i` 為首個無效項之索引) |
| 非空字串、非空字串之陣列 | 照常(先過本檢查,再過 R-CLIENT-04 之長度檢查;無效項在前、超長項在後亦報無效項之索引) |
| 空陣列 `[]` | 不屬本檢查:維持 mqtt.js 以 `Error('Invalid topic empty_topic_list')` reject(不送出、連線不中斷) |
| 讀取即拋錯之引數(已撤銷之 Proxy、取值拋錯之 Proxy 陣列) | 維持:`unsubscribe` 為 async,同步拋錯成 rejection(原生訊息),不中斷連線 |

  - 與 `subscribe` 不對稱:`subscribe` 收 `{ 主題: { qos } }` 物件(mqtt.js 之 `subscribe` 支援),`unsubscribe` 不收.
- why(實測,mqtt 5.17.0、mqtt-packet 9.0.2,修前):mqtt.js 之 `unsubscribe` 只取字串與陣列,其他型別之 `unsubscriptions` 為空;mqtt-packet 對空或無效之取消清單 `stream.destroy('Invalid unsubscriptions')`,連線被銷毀:該呼叫 reject `Connection closed`、client 觸發 `offline`、`close` 後重連;`''`(含陣列之 `''` 項)亦同(broker 端判協定錯誤).`null`、`undefined` 與陣列之非字串項以原生 `TypeError` reject(連線不中斷).
- 同類之 `subscribe`(`''`、包裝字串 `new String`、類陣列物件、陣列含 `''` 使連線被中斷,且因 session 重送訂閱而**反覆重連**,實測 1.2 秒內 `close` 6 次):本條首輪列為範圍外,2026-12-12 ps1091b 經主控裁示於同一版本修,見 R-CLIENT-07.
- 盤點:Grep `errTopicUnsub\(` 於 `src/`(須 2:定義、`unsubscribe` 之呼叫);Grep `client\.unsubscribe\(` 於 `src/`(須 1,引數為 `tp`);`unsubscribe` 之呼叫處以 `snapTopic` 副本檢查與送出(R-CLIENT-04).
- 站點(2026-12-12):`src/WPubsubClient.mjs:80-93`(`errTopicUnsub`)、`:429-455`(`unsubscribe`,檢查在 `:432-436`;ps1091b 當時之行號).
- 測試:`test/api-unsub-arg.test.mjs`(埠 8780)T-UNSUB-01(非字串非陣列之 16 種引數各 reject 固定訊息,其後 `connect`／`close`／`offline` 計數為 1／0／0、server 無 `client-out`、既有訂閱照常)、02(空字串、陣列之 11 種無效項帶索引;型別檢查先於長度;超長之既有訊息維持)、03(有效之字串與陣列照常取消且生效;空陣列維持被拒且連線不中斷)、04(尚未上線即 reject,不等待;其後於同一埠起 broker 使之上線,上線後無 `close`、server 無 `client-out`、訂閱與發布往返照常,證明無效引數不於上線時送出——「呼叫後仍排入上線後送出」之變異以 `Connection closed` 轉紅)、05(已撤銷之 Proxy〔原生 `TypeError`〕與取值拋錯之 Proxy 陣列〔該存取器之 `Error('boom')`〕:以原生拋出之錯誤 rejection、不同步拋出、連線不中斷);`test/api-topic-limit.test.mjs` T-TOPIC-02、04、05、08(超長之取消維持原訊息).

### R-CLIENT-07 `subscribe` 之引數只收非空字串、非空字串之陣列與 `{ 主題: { qos } }` 之一般物件,`qos` 須為 0、1、2(2026-12-12 新增,排程第 1091b 項)

- 規則:`src/WPubsubClient.mjs` 之 `errTopicSub(tp)`、`errSubQos(tp, qos)` 與 `isQos(v)`(`v === 0 || v === 1 || v === 2`)為單一判定(`tp` 為 `snapTopic` 之副本,R-CLIENT-04;字串、非空字串、一般物件以 wsemi 之 `isstr`、`isestr`、`isPlainObj` 判定,不用 `typeof`),`subscribe` 於 `waitOnline()` 前先 `errTopicSub(tp) || errTopicLong(tp) || errSubQos(tp, qos)`,有訊息即 `Promise.reject(<固定訊息>)`、整批不送出、不等待上線、不中斷連線;訊息不含引數之值:

| 引數 | 處置(固定訊息) |
|---|---|
| 非字串、非陣列、非一般物件(數字、`NaN`、布林、bigint、symbol、函數、包裝字串 `new String`、`Date`、`Map`、`Set`、類別實例、原型非 `Object.prototype`／`null` 之物件、`null`、`undefined`) | `invalid topic: must be a string, an array of strings or a { topic: { qos } } object` |
| 空字串 `''`、物件之空鍵 | `invalid topic: must be a non-empty string` |
| 陣列之項非非空字串(數字、`null`、`undefined`、空洞、物件、巢狀陣列、包裝字串、symbol、bigint、`''`) | `invalid topic[i]: must be a non-empty string`(`i` 為首個無效項之索引) |
| 物件之某項值非一般物件(`null`、`undefined`、數字〔含 `0`、`NaN`〕、`0n`、字串〔含 `''`〕、布林、陣列、函數、類別實例、原型非 `Object.prototype`／`null` 之物件),或其 `qos` 非 0、1、2 或非自有可列舉屬性(含未給、字串、`null`、包裝數字、布林、bigint、`3`、`-1`、`1.5`、`NaN`、不可列舉、於原型) | `invalid topic: must be an object whose values are objects with qos 0, 1 or 2`(首個無效項;類陣列物件 `{ length: 1, 0: 't' }` 亦屬此) |
| 第 2 引數 `qos` 非 0、1、2(`null`、字串、布林、物件、陣列、包裝數字、`3`、`-1`、`1.5`、`NaN`、`Infinity`、bigint、symbol、函數;**只於字串與陣列形式檢查**) | `invalid qos: must be one of 0, 1, 2`(未給〔`undefined`〕為預設 2) |
| 非空字串、非空字串之陣列、`{ 主題: { qos: 0\|1\|2 } }` | 照常(先過本檢查,再過 R-CLIENT-04 之長度檢查,最後才是 `qos` 引數;無效項在前、超長項在後亦報無效項) |
| 空陣列 `[]`、空物件 `{}` | 不屬本檢查:維持 mqtt.js 以 `Error('Invalid topic empty_topic_list')` reject(不送出、連線不中斷) |
| 讀取即拋錯之引數(已撤銷之 Proxy、取值拋錯之 Proxy 陣列或物件、取值拋錯之存取器) | 維持:`subscribe` 為 async,同步拋錯成 rejection(原生訊息),不中斷連線 |

  - 物件形式之鍵一律為主題名,`resubscribe` 亦同(主控裁定 2026-12-29;mqtt 5.18.1 起不再把它當成旗標,故執行期下限為 `^5.18.1`);各主題選項之其餘鍵(`nl`、`rap`、`rh` 等,協定版本 4 不使用)不檢查,只檢查 `qos`.
  - 第 2 引數於物件形式不檢查:mqtt.js 取各主題之選項為準(`subOptions = subOptions || opts`,值皆為非空物件時第 2 引數不被讀取),修前 `subscribe({ t: { qos: 1 } }, 3)` 即照常以 qos 1 訂閱,屬行為保持(T-SUB-04 之物件形式案).
  - **修前可用而改拒絕者**(嚴格化,列需裁示並載於 README):`qos` 為 `3`、`-1`、`1.5`、`NaN`(第 2 引數之字串與陣列形式,或某項之 `qos`;原靜默以 QoS 0 訂閱,broker 授予 0)、某項之值為 falsy(`null`、`undefined`、`0`、`false`、`''`、`NaN`、`0n`;原因 mqtt.js 之 `subOptions || opts` 改用第 2 引數為 `qos`)、類別實例或原型非 `Object.prototype`／`null` 之主題物件或某項之值(原如一般物件讀取)、某項之 `qos` 非自有可列舉屬性(原型提供或 `enumerable: false`;原可讀到,副本只取自有可列舉屬性).以上已逐一對修前版實測確認(皆 resolve),列需裁示①.
  - 與 `unsubscribe` 之差異(R-CLIENT-06):`unsubscribe` 不收物件形式,`subscribe` 收一般物件;兩者皆不收包裝字串、類陣列物件、`Date`、`Map`、`Set`、類別實例。
- why(實測,mqtt 5.17.0、mqtt-packet 9.0.2,修前;探測腳本與逐項結果見該輪證據):`''`、包裝字串、陣列之 `''` 或包裝字串項、物件之空鍵、值為 `{}`／數字／字串／布林／陣列／函數或其 `qos` 為字串／`null`／`undefined`／布林／包裝數字、類陣列物件、第 2 引數為 `null`／字串／布林／物件／包裝數字,皆使 mqtt.js 產生無效之訂閱清單,mqtt-packet 對其 `stream.destroy`:該呼叫 reject `Connection closed`,client 觸發 `offline`、`close` 後重連;**mqtt.js 於送出前已把該清單記入其重訂清單(`_resubscribeTopics`),每次重連都再送出而再被銷毀,反覆重連**(實測 1.2 秒內 `close` 6 次,其後之訂閱亦 reject 或懸置).`null` 之 topic 與陣列之非字串項(數字、`null`、`undefined`、空洞、物件、巢狀陣列、symbol、bigint)以原生 `TypeError` reject;數字、布林、bigint、symbol、函數、`undefined`、`Date`、`Map`、`Set`、`[]`、`{}` 以 `Error('Invalid topic empty_topic_list')` reject(後兩類連線不中斷);`qos` 為 `3`、`-1`、`1.5`、`NaN` 者 mqtt.js 照常送出,broker 授予 qos 0(靜默降級).屬第三方套件內部行為,於本套件擋下,不向上游通報.
- 盤點:Grep `errTopicSub\(` 於 `src/`(須 2:定義、`subscribe` 之呼叫);Grep `errSubQos\(` 於 `src/`(須 2);Grep `isQos\(` 於 `src/`(須 3:定義、`errTopicSub` 內 1、`errSubQos` 內 1);Grep `client\.subscribe\(` 於 `src/`(須 1,引數為 `tp`);Grep `\.subscribe\(` 於 `src/WPubsubClientComu.mjs`(須 2:`ensureInbox` 之 `wpc.subscribe(inboxTopic, 2)`、`procSubscribe` 之 `wpc.subscribe(topic, 2)`;前者為 `wpubsub/res/<clientId>` 之字串、後者為 `${serviceName}:${func}` 之組出字串〔R-COMU-07 已驗 `serviceName`、`func` 為非空字串〕,`qos` 皆字面量 2,故無須改動);`subscribe` 之呼叫處以 `snapTopic` 副本檢查與送出.
- 站點(2026-12-12):`src/WPubsubClient.mjs:51-59`(`snapTopic`)、`:97-99`(`isQos`)、`:107-134`(`errTopicSub`)、`:139-144`(`errSubQos`)、`:394-428`(`subscribe`,檢查在 `:401-405`,送出在 `:414`;ps1091c 於類別 JSDoc 加 2 行,原 `:392-426`、`:399-403`、`:412` 後移 2).
- 測試:`test/api-sub-arg.test.mjs`(埠 8781)T-SUB-01(非字串、非陣列、非一般物件之 15 種引數各 reject 固定訊息,其後 `connect`／`close`／`offline` 計數為 1／0／0、server 無 `client-out`、無新增之 SUBSCRIBE、既有訂閱照常)、02(空字串、陣列之 11 種無效項帶索引、整批不送出;型別檢查先於長度)、03(物件之空鍵與各種無效之值或 `qos`,含其前有有效主題者整批不送出、類陣列物件)、04(第 2 引數之 16 種無效值於字串與陣列形式 reject、物件形式不檢查而照常訂閱、主題無效者先報主題、未給為 2)、05(有效之字串、字串陣列、物件〔各主題 `qos`、其他選項、無原型、名為 `resubscribe` 之主題〕照常訂閱且發布往返確已生效;`[]`、`{}` 維持 mqtt.js 之 Error 且連線不中斷)、06(尚未上線即 reject 不等待;其後於同一埠起 broker 使之上線,上線後無 `close`、server 無 `client-out`、server 只收到上線後之有效訂閱)、07(尚未上線時改寫物件之鍵與某項之 `qos`,送出者仍為呼叫當下之內容)、08(已撤銷之 Proxy、取值拋錯之 Proxy 陣列與物件、取值拋錯之存取器:以原生拋出之錯誤 rejection、不同步拋出、連線不中斷);`test/api-topic-limit.test.mjs` T-TOPIC-01、04、05、08(超長之訂閱維持原訊息,T-TOPIC-05 之物件形式副本語意).
- 殘餘(未修,列需裁示):mqtt.js 對 `[]`、`{}`、不合萬用字元規則之主題(如 `a#b`)仍以 `Error('Invalid topic <值>')` reject 且訊息回顯該值(與 R-CLIENT-04 之「不含主題」略有出入,連線不中斷;ps1091 時已列需裁示、決議不處理);第 2 引數於物件形式不檢查(上述).

### R-CLIENT-08 `publish` 之 `qos` 引數只收 0、1、2(2026-12-12 新增,排程第 1091c 項)

- 規則:`src/WPubsubClient.mjs` 之 `publish(topic, msg, qos = 2)` 於 topic 檢查(`chkTopicPub`,R-CLIENT-03)之後、`waitOnline()` 與 msg 之處理(`JSON.stringify`)之前,以與 `subscribe` 同一之 `isQos(qos)`(R-CLIENT-07;`v === 0 || v === 1 || v === 2`,嚴格相等,不轉型、不讀屬性)判定,不合即 `Promise.reject('invalid qos: must be one of 0, 1, 2')`(與 `subscribe` 第 2 引數同一固定訊息,不含引數之值)、不送出、不等待上線、不中斷連線.檢查依序為 topic、`qos`、msg 之處理.主控裁示(ps1091b 複審,③A):`publish` 之 `qos` 與 `subscribe` 一致,位置引數之 `qos` 無效即拒絕(dspec K3 草案之「無效即改用預設」不適用於位置引數)。

| 第 3 引數 `qos` | 處置 |
|---|---|
| `0`、`1`、`2`(含 `-0`,`-0 === 0`) | 照常(行為保持) |
| 省略、`undefined` | 預設 2(行為保持;預設值只對 `undefined` 生效,`null` 不是未給) |
| `null`、字串(含 `'1'`、`'0'`、`''`、`'x'`)、`NaN`、`Infinity`、`-Infinity`、`3`、`-1`、`1.5`、布林、物件、陣列(含 `[1]`)、包裝數字、bigint、symbol、函數、含 `valueOf` 之物件 | `invalid qos: must be one of 0, 1, 2` |
| 讀取即拋錯之值(已撤銷之 Proxy、各陷阱拋錯之 Proxy、`valueOf`／`toString`／`Symbol.toPrimitive` 拋錯之物件) | 同上(嚴格相等不轉型、不觸發陷阱;修前為原生 `TypeError`) |

  - **內部呼叫站點全集**(新增 `publish` 呼叫時併入並確認 `qos` 為字面量 0／1／2 或已驗證之值):

| 站點 | `qos` | 判定 |
|---|---|---|
| `src/WPubsubClientComu.mjs`:`wpc.publish(replyTo, stmg, 2)`(回應)、`wpc.publish(topic, stmg, 2)`(請求) | 字面量 `2` | 有效,無須改動 |
| `src/WPubsubClient.mjs`:`client.publish(topic, payload, { qos }, …)` | 已過本檢查之值 | 唯一之真實送出點 |
| README、JSDoc 範例、`scl.mjs` | 字面量 `2` | 有效 |

  - 修前可用而改拒絕者(嚴格化,載於 README):`qos` 為 `null`、`''`、`NaN`、`false`、`0n`(修前 resolve `done`,以 QoS 0 送出)、`'1'`、`'2'`、`[1]`、`[2]`、`new Number(1)`、`new Number(2)`、`1n`、`2n`(修前 resolve `done`,以該 QoS 送出),以及 `'0'`、`[0]`、`new Number(0)`(修前 resolve `done`,但封包畸形而未送達:server 端 4 秒內 0 筆,其後同一連線之下一個封包使 broker 斷線,見下 why 與經驗檔該節).`qos` 為其餘無效值(含 `'x'`、`'3'`、`'00'`、`3`、`3n`、`new Number(3)`、`[3]`、`[1,2]` 等)者修前即以原生 `TypeError` reject,改為固定訊息.上列各值之修前結果皆由修前鏡像根逐值實測(含 6 種有效值共 42 種形式,不憑推論;`'0'`、`[0]`、`new Number(0)` 另以「其後再發有效封包」實測連線之下場).
- why(實測,mqtt 5.17.0、mqtt-packet 9.0.2,修前):`publish` 不檢查 `qos`,直接以 `{ qos }` 交 mqtt.js;mqtt.js 對 `3`、`-1`、`1.5`、`Infinity`、`true`、`{}`、`[]`、`'x'`、`'3'`、`'00'`、`3n`、`new Number(3)`、`[3]`、`[1,2]`、symbol、函數、含 `valueOf` 之物件以原生 `TypeError('Cannot read properties of undefined (reading \'0\')')` reject(已撤銷之 Proxy 為 `Cannot perform 'get' on a proxy that has been revoked`;因 mqtt-packet `writeToStream.js:356` 以 `qos` 之屬性鍵索引 `PUBLISH_HEADER`,鍵為 `'0'`、`'1'`、`'2'` 者命中,其餘得 `undefined`,故數字字串、`[1]`、包裝數字、bigint 僅 0、1、2 之值通過),對 `null`、`''`、`NaN`、`false`、`0n`(`qos || 0` 為 0)以 QoS 0 送出、對 `'1'`、`'2'`、`[1]`、`[2]`、`new Number(1)`、`new Number(2)`、`1n`、`2n` 以該 QoS 送出(皆靜默 resolve `done`);呼叫當下連線皆不中斷(與 `subscribe` 之 `qos` 無效使連線立即中斷者不同),**唯 `'0'`、`[0]`、`new Number(0)` 例外**(三者為真值而 `> 0` 為假):mqtt-packet 為其產生之封包畸形(`generate({ qos: '0' })` 得 `30 06 00 01 61 62`,剩餘長度 6 而其後只有 4 位元組),broker 多等 2 位元組而把同一連線上下一個封包之開頭併入,該筆被誤解為 payload 殘缺之 PUBLISH(server 端收到一筆空 payload),其後之解析錯亂使 broker 切斷連線、用戶端重連(`client-out` 1、`connect` 2、`close` 1;`'0'` 於修前鏡像 4 次皆重現,`[0]`、`new Number(0)` 各 1 次同,修後 0 次).尚未上線時,修前 `publish` 先等待上線才得上述結果.屬第三方套件內部行為,於本套件擋下,不向上游通報.
- 盤點:Grep `isQos\(` 於 `src/`(須 4:定義、`errTopicSub` 內 1、`errSubQos` 內 1、`publish` 內 1;R-CLIENT-07 之「須 3」為 ps1091b 當時);Grep `invalid qos: must be one of 0, 1, 2` 於 `src/`(須 4:程式 2〔`errSubQos`、`publish`〕、類別 JSDoc 2〔`publish` 段、`subscribe` 段〕);Grep `\.publish\(` 於 `src/`(須 3 處呼叫:`WPubsubClientComu.mjs` 2 + `WPubsubClient.mjs` 之 `client.publish` 1,另 JSDoc 範例 1,對照上表);`client.publish(` 之 `qos` 須為已過 `isQos` 之變數.
- 站點(2026-12-12):`src/WPubsubClient.mjs:97-99`(`isQos`)、`:460-499`(`publish`;topic 檢查在 `:467-469`,`qos` 檢查在 `:471-474`,`waitOnline()` 在 `:477`,送出在 `:489`)、JSDoc 在類別說明之 `publish` 段(`:153-156`).
- 測試:`test/api-pub-qos.test.mjs`(埠 8782)T-PUBQ-01(`qos` 為 0、1、2、`-0`、省略、`undefined` 照常發布,server 端收到之 `qos` 依序為 0、1、2、0、2、2,訂閱者收到,每則只一筆)、T-PUBQ-02[形式](33 種無效值各一案:reject 固定訊息、不同步拋出、其後 `connect`／`close`／`offline` 計數為 1／0／0、server 無 `client-out`、server 端自此 client 新增之 PUBLISH 只有其後之兩筆有效發布〔一筆 QoS 1 確認連線完好、一筆 QoS 2 為收尾——aedes 並行處理同一段 socket 資料內之封包,QoS 2 須先持久化,其 `publish` 事件可晚於其後之 QoS 1,收尾之 QoS 2 發布完成〔PUBCOMP〕後才數筆數,使以 QoS 2 誤送出之錯誤實作〔`'2'`、`[2]`、`new Number(2)`、`2n`〕亦被抓到〕)、03(讀取即拋錯之值同 reject)、04(topic 之檢查先於 `qos`:7 種無效 topic × `qos` 為 3 與 `null` 皆報 topic;`qos` 之檢查先於 msg 之處理:循環參考之 msg 配無效 `qos` 報 `qos`、配有效 `qos` 維持原生 `TypeError`)、05(尚未上線即 reject 不等待,topic 與 `qos` 皆無效報 topic;其後於同一埠起 broker 使之上線,server 只收到上線後之有效發布)、06(被拒後同一 client 之有效發布 0、1、2、省略各 3 輪與訂閱照常且順序不變).
- 殘餘(未修):循環參考、`BigInt` 等 `JSON.stringify` 拋錯者於 `qos` 有效時以原生 `TypeError` reject(晚於 1.0.118 起於呼叫當下即 reject,不等待上線,R-CLIENT-11),連線不中斷,不送出;`msg` 為 `undefined` 時 payload 為 `{}`(`msg` 欄位被 JSON 略去,接收端得 `''`,R-MSG-01).
