//clientInner, 套件內部用(不屬公開介面): WPubsubClient回傳之事件物件 → 內部資訊{ clientId, waiters, waitOnline, errMsgSize, deliver, onSessionNone, onMessage }
//供WPubsubClientComu取得實際之clientId(組收件topic)、等待上線、判定訊息大小與送出已編碼之訊息, 並掛上連線狀態與收訊之掛鉤(重連而broker未保留session時了結等待中之請求; 收請求與回應)
//服務調用之每個請求以job{ done, release, mid }與WPubsubClient共用其狀態: done為已了結(不再交給mqtt.js), release為等待上線者之釋放函數, mid為交給mqtt.js後之封包識別碼(null即尚未交出, 重連而broker未保留session時續等而不了結)
//以WeakMap保存, 不在事件物件上加屬性, 使公開之物件形狀不變; 內部運作一律走此處, 不靠對外事件物件之監聽器(使用端可移除全部監聽器或自行派發同名事件)
let clientInner = new WeakMap()


//keysOptClient, WPubsubClient宣告之opt鍵(opt.debug為true時, 其餘之鍵以固定訊息提示); WPubsubClientComu之鍵為此加上timeout
let keysOptClient = ['url', 'port', 'token', 'clientId', 'timeReconnect', 'maxMessageBytes', 'handleMessage', 'debug', 'funLog']


export default clientInner
export {
    keysOptClient
}
