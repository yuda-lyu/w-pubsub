//chkByteLen, 判定字串之UTF-8位元組數是否至多max; 預設65535為MQTT字串欄位(主題等)之上限(以2位元組記長度)
//超過者mqtt.js無法編碼: 寫入半個封包後連線卡死, 斷線時其內部Promise未被處理而使行程結束, 故各入口須於送出前以本判定拒絕
//以TextEncoder量位元組(Node與瀏覽器皆可用); 孤立代理字元計3位元組, 同Buffer.byteLength
function chkByteLen(v, max = 65535) {
    return new TextEncoder().encode(v).length <= max
}


export default chkByteLen
