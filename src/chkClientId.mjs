import isestr from 'wsemi/src/isestr.mjs'


//chkClientId, clientId須為非空字串且不含+、#、/:
//WPubsubClientComu之收件topic為wpubsub/res/<clientId>, clientId須恰為一個topic層(含萬用字元則不能發布, 含/則多出層級而可與他人之收件topic重疊)
function chkClientId(v) {
    return isestr(v) && !/[+#/]/.test(v)
}


export default chkClientId
