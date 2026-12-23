//clientInner, 套件內部用(不屬公開介面): WPubsubClient回傳之事件物件 → 內部資訊{ clientId, onConnect, onClose }
//供WPubsubClientComu取得實際之clientId(組收件topic), 並掛上連線狀態之掛鉤(重連而broker未保留session時了結等待中之請求)
//以WeakMap保存, 不在事件物件上加屬性, 使公開之物件形狀不變
let clientInner = new WeakMap()


//optForwarded, 套件內部用(不屬公開介面): WPubsubClientComu原樣轉交給WPubsubClient之opt; 其未宣告之鍵已由WPubsubClientComu提示, WPubsubClient不再重複提示(亦不把opt.timeout當成未宣告)
let optForwarded = new WeakSet()


//keysOptClient, WPubsubClient宣告之opt鍵(opt.debug為true時, 其餘之鍵以固定訊息提示); WPubsubClientComu之鍵為此加上timeout
let keysOptClient = ['url', 'port', 'token', 'clientId', 'timeReconnect', 'handleMessage', 'debug', 'funLog']


export default clientInner
export {
    optForwarded,
    keysOptClient
}
