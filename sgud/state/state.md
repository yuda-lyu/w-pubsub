# 現況(state)

本檔只記現況,不寫過程(過程見 `sgud/exp/experience.md`);規則與測試對應見 `sgud/rule/rulebook.md`.

2027-01-02 起依類型分冊(只搬移、未改寫),本檔只留索引與最近一輪:

| 檔 | 內容 | 節 |
|---|---|---|
| `state.md` | 索引、最近一次驗證 | 〈最近一次驗證〉 |
| `state_features.md` | 各功能做到哪裡、對應之規則帳本條目與測試檔;使用端須知之行為 | 〈功能現況〉、〈與 0.x 相比之行為〉 |
| `state_gaps.md` | 已知缺口、限制、待辦與其處置 | 〈已知缺口與待辦〉 |
| `state_rounds_20270102.md` | 2026-12-20～2027-01-01 各輪之驗證紀錄 | 以代號或日期 Grep |
| `state_rounds_20261222.md` | 更早之各輪 | 以代號或日期 Grep |

## 最近一次驗證

- 2027-01-02(待送資料沒有進度之連線 R-BROKER-15、連線未獲接受之通知 R-CLIENT-14、`opt.stallTimeoutMs` 與 `storage` 之讀取 R-OPT-02、04、07;晚於 1.0.122;aedes 2.2.1、mqtt 5.18.1、wsemi 1.9.137、Node 26.15.1):新增 `api-stall`、`unit-stall-guard`、`api-client-unaccepted`,`api-opt` 增 R-OPT-05g 並擴充 02a.全套 745 passing、0 failing;三個新檔連跑 20 次皆綠;三檔於 Linux(Node 24)容器亦皆綠.改前之 `src` 跑本輪之 5 個測試檔得 22 紅.新舊用戶端與伺服端互通.改動行 mutcheck 見 `rulebook_mutcheck.md`.eslint `src`、`test` 0 問題.
- 較早之歷輪紀錄 19 段已移至 `sgud/state/state_rounds_20261222.md`(只搬移、未改寫;需要某輪之細節時以代號或日期 Grep 該檔,不必整份讀入).
