import isestr from 'wsemi/src/isestr.mjs'
import chkByteLen from './chkByteLen.mjs'


//chkTopicPub, 判定是否為可發布之MQTT主題: 原始非空字串、不含單層(+)與多層(#)萬用字元、UTF-8位元組長度不超過65535(chkByteLen)
//不含U+0000之收嚴, broker實測接受
function chkTopicPub(topic) {
    if (!isestr(topic)) {
        return false
    }
    if (topic.indexOf('+') >= 0 || topic.indexOf('#') >= 0) {
        return false
    }
    return chkByteLen(topic)
}


export default chkTopicPub
