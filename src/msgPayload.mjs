//msgPayload, 本套件訊息內容(payload)之格式, 用戶端與伺服器端共用: 發布之值封裝為JSON物件{ __msg__: <值> }, 收訊時取回該值


//keyMsg, 封裝所用之鍵
let keyMsg = '__msg__'


//textNone, 發布undefined(及函數、Symbol等JSON不表示之值)所得之payload, 無法與他方發布之同文字者區分, 視為本套件格式
let textNone = '{}'


//encodeMsg, 發布值 → payload之UTF-8位元組(Uint8Array): 判定大小與送出用同一份, 每則訊息只編碼一次; 不可序列化者(循環參考、BigInt等)由JSON.stringify拋錯
function encodeMsg(msg) {
    return new TextEncoder().encode(JSON.stringify({ [keyMsg]: msg }))
}


//decodeMsg, payload(位元組) → 收訊事件之內容: 本套件格式者為{ message: <值> }; 其餘(非JSON、或JSON而無自有之__msg__鍵)為{ message: '', raw }, raw為payload位元組之副本(Uint8Array), 改寫它不影響送往他人之內容
//不輸出任何內容(含解析錯誤之訊息)於主控台
function decodeMsg(payload) {
    let text = payload.toString()
    let o = null
    try {
        o = JSON.parse(text)
    }
    catch (err) {}
    if (o !== null && Object.prototype.hasOwnProperty.call(o, keyMsg)) {
        return { message: o[keyMsg] }
    }
    if (text === textNone) {
        return { message: '' }
    }
    return { message: '', raw: new Uint8Array(payload) }
}


export {
    encodeMsg,
    decodeMsg
}
