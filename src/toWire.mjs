import maskDiagErr from 'wsemi/src/maskDiagErr.mjs'
import setOwnKey from 'wsemi/src/setOwnKey.mjs'


//isRealError, 真正之錯誤實例(含跨realm與DOMException); 只具字串name、message之一般物件或類別實例不算, 依JSON語意處理
function isRealError(v) {
    if (v instanceof Error) {
        return true
    }
    let tag = Object.prototype.toString.call(v)
    return tag === '[object Error]' || tag === '[object DOMException]'
}


//errToObj, Error轉一般物件: 自有可列舉屬性(排除stack)再補name、message、code、cause、errors
//自有鍵以setOwnKey寫入: 鍵為__proto__者照一般自有鍵保留, 不改動物件之原型; 值為函數之toJSON不帶入: 帶入者會於序列化時被呼叫而取代整個內容(其餘值為函數之鍵由JSON.stringify略去)
function errToObj(e) {
    let o = {}
    let ks = Object.keys(e)
    for (let k of ks) {
        if (k === 'stack') {
            continue
        }
        let v = e[k]
        if (k === 'toJSON' && typeof v === 'function') {
            continue
        }
        setOwnKey(o, k, v)
    }
    let name = e.name
    if (typeof name === 'string') {
        o.name = name
    }
    let message = e.message
    if (typeof message === 'string') {
        o.message = message
    }
    let code = e.code
    if (code !== undefined) {
        o.code = code
    }
    let cause = e.cause
    if (cause !== undefined) {
        o.cause = cause
    }
    let errors = e.errors
    if (errors !== undefined) {
        o.errors = errors
    }
    return o
}


//isWhole, JSON.stringify直接取其值而不逐鍵序列化之物件: 包裝值(new Number(1)等)與JSON.rawJSON()所得者
function isWhole(o) {
    if (typeof JSON.isRawJSON === 'function' && JSON.isRawJSON(o)) {
        return true
    }
    let tag = Object.prototype.toString.call(o)
    if (typeof o[Symbol.toStringTag] !== 'string' && (tag === '[object Object]' || tag === '[object Array]')) { //有自訂型別標籤者不能以標籤判定(包裝值可自稱Object), 由下方逐型別確認
        return false
    }
    return [Number, String, Boolean, BigInt].some((C) => {
        try {
            C.prototype.valueOf.call(o) //非該型別之包裝值者拋錯
            return true
        }
        catch (err) {
            return false
        }
    })
}


//copyLevel, 物件或陣列之淺層副本, 各值先經conv; 每個鍵只讀一次
function copyLevel(o, conv) {
    if (Array.isArray(o)) {
        let r = []
        for (let i = 0; i < o.length; i++) {
            r.push(conv(o[i])) //空洞為undefined, 同JSON.stringify之語意(輸出null)
        }
        return r
    }
    let r = {}
    for (let k of Object.keys(o)) {
        setOwnKey(r, k, conv(o[k]))
    }
    return r
}


//toWire, 轉為JSON可表示之值: 任何深度之Error經遮罩(secrets為應遮罩之憑證)後轉一般物件, 其餘依JSON語意; 不可序列化者(循環參考、BigInt等)拋錯
//Error自定義之toJSON一律不呼叫: JSON.stringify於呼叫replacer之前即對各值呼叫toJSON(其副作用、拋錯、耗時已發生), 故須於處理父層時先把子層之Error換成一般物件, 使其看不到Error
function toWire(v, secrets) {

    //seen, 已轉換之Error(含其遮罩副本) → 一般物件: 同一Error只轉換一次且回同一物件, 指回祖先之循環(如e.cause=e)即由JSON.stringify偵測而拋錯;
    //不得靠遞迴到堆疊溢位: 溢位可能發生於maskDiagErr內部而被其吞掉, 送出截斷之巢狀內容, 結果不定
    let seen = new Map()
    let conv = (x) => {
        if (x === null || typeof x !== 'object' || !isRealError(x)) {
            return x
        }
        let r = seen.get(x)
        if (r === undefined) {
            let m = maskDiagErr(x, secrets)
            r = errToObj(m)
            seen.set(x, r)
            seen.set(m, r)
        }
        return r
    }

    //path, copies, 目前處理中之各層(祖先)與其副本: 指回祖先者回該祖先之同一副本, 循環即照舊由JSON.stringify偵測; 離開之層即移除, 不於整次轉換期間累積
    let path = []
    let copies = new Map()

    let s = JSON.stringify(conv(v), function(k, x) {

        //this為x之父層(最外層者為JSON.stringify自建之物件), 其後之各層皆已處理完
        while (path.length > 0 && path[path.length - 1].copy !== this) {
            copies.delete(path.pop().src)
        }

        //x為toJSON套用後之值, 可能為toJSON所回傳之Error
        let src = conv(x)
        if (src === null || typeof src !== 'object' || isWhole(src)) {
            return src
        }

        let copy = copies.get(src)
        if (copy === undefined) {
            copy = copyLevel(src, conv)
            copies.set(src, copy)
            path.push({ src, copy })
        }
        return copy
    })
    return s === undefined ? undefined : JSON.parse(s)
}


export default toWire
export {
    isRealError
}
