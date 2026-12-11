import isestr from 'wsemi/src/isestr.mjs'
import chkByteLen from './chkByteLen.mjs'


//chkClientId, clientId須為非空字串、不含+、#、/、UTF-8位元組數至多65523:
//WPubsubClientComu之收件topic為wpubsub/res/<clientId>, clientId須恰為一個topic層(含萬用字元則不能發布, 含/則多出層級而可與他人之收件topic重疊);
//前綴wpubsub/res/占12位元組、MQTT主題上限65535位元組, 故clientId至多65523; WPubsubClient與WPubsubClientComu同用本規則(身分為同一值)
function chkClientId(v) {
    return isestr(v) && !/[+#/]/.test(v) && chkByteLen(v, 65523)
}


export default chkClientId
