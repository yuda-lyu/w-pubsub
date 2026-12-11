//clientInner, 套件內部用(不屬公開介面): WPubsubClient回傳之事件物件 → 內部資訊{ clientId, onConnect, onClose }
//供WPubsubClientComu取得實際之clientId(組收件topic), 並掛上連線狀態之掛鉤(重連而broker未保留session時了結等待中之請求)
//以WeakMap保存, 不在事件物件上加屬性, 使公開之物件形狀不變
let clientInner = new WeakMap()


export default clientInner
