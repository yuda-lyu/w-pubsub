import chkOrmStr from 'wsemi/src/chkOrmStr.mjs'


//chkWellFormed, 判定字串是否格式正確(不含未配對之代理碼元): 寫入MQTT字串欄位者(主題、clientId、token)以UTF-8編碼, 未配對之代理碼元一律成為U+FFFD, 對方收到之值與原值不同(主題對不上、token驗證不過), 故各入口須先以本判定拒絕
//以wsemi之chkOrmStr判定(nul為false: 不檢查NUL); 訊息內容(payload)以JSON傳輸, 未配對者為跳脫碼而往返相同, 不需本判定
function chkWellFormed(v) {
    return chkOrmStr(v, { nul: false }) === null
}


export default chkWellFormed
