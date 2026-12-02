# 現況(state)

本檔只記現況,不寫過程(過程見 `sgud/exp/experience.md`);規則與測試對應見 `sgud/rule/rulebook.md`.

## 最近一次驗證

- 2026-12-02(ps814,online 等待改事件驅動):`npm test` 40 passing(原 27 + 新檔 13),連跑 3 次皆同;另以 `--no-parallel` 全套 1 次 40 passing;新檔單獨連跑 20 次 0 失敗;eslint 於改動檔 0 error;以 `toolg/gDistRollup.mjs` 同選項於 `./tmp` 試建 client 之 UMD 並以 `require` 載入,connect 前 `subscribe` 往返成功(connect 後 4 ms 完成).版號未動、未發布、未動 `dist/` 與 `toolg/`;worker 版(`*.wk.umd.js`)未試建.

- 2026-12-02(高負載偶發紅燈修正輪):aedes 1.2.0、aedes-persistence 11.0.0、aedes-persistence-level 9.2.0、mqtt 5.16.1、Node.js 24;`npm test` 27 passing,連跑 5 次皆同;低於標準優先權之 CPU 壓力 2 行程加事件迴圈阻塞(每 1000 ms 阻塞 400 ms)下連跑 3 次皆同;eslint 於改動檔 0 error.版號未動、未發布(發布由使用者之自動化流程處理).
- 2026-11-09:`npm test` 16/16 綠;以 `toolg/gDistRollup.mjs` 相同選項於 `./tmp` 試建 UMD 並以 `require` 載入、往返成功.

## 功能現況

| 功能 | 狀態 | 規則帳本 | 測試 |
|---|---|---|---|
| `WPubsubServer`:TCP(MQTT 3.1.1)broker,token 驗證(`opt.tokens`,空陣列則不驗)、LevelDB 持久化(`opt.storage`)、事件(`server-listen`、`client-in`、`client-out`、`subscribe`、`publish`、`server-error`、`broker-error`、`client-error`)、`clear()` | 完成;基於 aedes 1.2.0 | R-ARCH-01~04、R-BROKER-01~04、R-AUTH-01、R-PERSIST-01~03 | `test/api-roundtrip.test.mjs`、`test/api-persistence.test.mjs`、`test/api-proto-key.test.mjs`、`test/pubsub.test.mjs` |
| `WPubsubClient`:持久 session(`clean:false`)、token、自動重連、`subscribe`/`unsubscribe`/`publish`/`clear` | 完成;基於 mqtt 5.16.1,未讀取 CONNACK 寫回之 options,無須調整;2026-12-02(ps814)`subscribe`/`unsubscribe`/`publish` 之等待上線改為事件驅動(connect 前呼叫於 connect 後即完成;逾時仍為 201 秒後 reject `'exceeded attemptNum'`,語意不變) | R-AUTH-01、R-RECONNECT-01~02、R-CLIENT-02 | `test/api-roundtrip.test.mjs`、`test/api-restart.test.mjs`、`test/pubsub.test.mjs`、`test/api-client-online.test.mjs` |
| `WPubsubClientComu`:以 pub/sub 包裝之服務調用(`reqServiceFunc`、`procFun`) | 完成;2026-12-02 修正 `reqServiceFunc` 於發布確認(PUBCOMP)晚於服務端回應時懸置之競態(等待者改於發布前登記) | R-ARCH-05、R-CLIENT-01、R-COMU-01 | `test/pubsub_comu.test.mjs`、`test/api-proto-key.test.mjs`、`test/api-comu.test.mjs` |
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
- `tokens` 為空陣列時允許所有連線(`src/WPubsubServer.mjs:133-138`,JSDoc 已載明):主控裁定本輪維持;改為預設拒絕屬對使用端之收嚴,待有需求再議.
- **R-BROKER-05 之殘留**:緩解依賴 aedes 內部欄位(`client.deliverQoS`/`deliver0`/`duplicates`)與公開之 `preConnect`;升級 aedes 時以 `test/api-broker-order.test.mjs` 把關(結構改變即轉紅).送達順序不保證(aedes 於持久化寫入較慢時不維持同主題同 QoS 之依序;序列化發布流程之代價與不完整見規則帳本).aedes 最新為 1.2.0(beta 2.0.0-beta.1),無上游修正可升.
- (2026-12-02 ps814 已處置)`WPubsubClient` 之 `subscribe`/`publish`/`unsubscribe` 原以 `waitFun`(週期 1 秒)等待 online,connect 前呼叫之完成被量化為 1 秒之倍數 → 已改事件驅動(R-CLIENT-02);`clear()` 後仍在等待之呼叫與修前相同,等到 201 秒逾時才 reject(不另喚醒;如需改為 `clear()` 即 reject,屬行為變更,待有需求再議).
- 既有 2 案(`pubsub.test.mjs`、`pubsub_comu.test.mjs`)已於 2026-12-02 改為事件同步(見規則帳本「測試所依之行為」);仍未依規範整理者:檔名無 `api-`/`unit-` 前綴、使用常用埠 8080/8081、storage 在 cwd(`./_db`、`./_db_comu`,`.gitignore` 已列):日後視需要處理.
- `WPubsubClientComu` 以空 `funcs`(僅調用、不提供服務,README/JSDoc 之正式用法)建構時,`procSubscribe` 因 `isearr([])` 為 false 把 `[]` 包成 `[[]]`,呼叫 `subscribe([])` 後印出 `subscribe topic[] catch Error: Invalid topic empty_topic_list`(mqtt 5.13.3 與 5.16.1 行為相同,非升級引入);功能不受影響,僅雜訊.未修.
- `srv.mjs` 之 `setTimeout(..., 11116000)` 為示範腳本,不影響套件.
