import assert from 'assert'
import chkClientId from '../src/chkClientId.mjs'


//單元測試(純函式, 不起server): chkClientId為clientId之單一判定(R-OPT-02、R-COMU-08)
//規格: 原始非空字串、不含+、#、/、UTF-8位元組長度至多65523(收件topic wpubsub/res/<clientId>前綴12位元組, MQTT主題上限65535)
describe('unit-chk-client-id', function() {

    it('T-CID-01: 非字串、空字串、含+、#、/者無效(不論位置)', function() {
        for (let [i, v] of [undefined, null, 0, true, {}, [], ['a'], new String('a'), '', '+', '#', '/', '+a', 'a+', 'a#b', 'a/b'].entries()) { // eslint-disable-line no-new-wrappers
            assert.ok(chkClientId(v) === false, `第${i}項須為無效`)
        }
    })

    it('T-CID-02: 一般字串(含-、:、$、中文、__proto__、單一空白、U+0000)有效', function() {
        for (let [i, v] of ['a', 'cl-abc', 'a:b', '$x', '中文', '__proto__', ' ', 'a\u0000b'].entries()) {
            assert.ok(chkClientId(v) === true, `第${i}項須為有效`)
        }
    })

    it('T-CID-03: 長度以UTF-8位元組計, 65523以內有效, 65524起無效(單位元組、多位元組與混合)', function() {
        let ok = ['a'.repeat(65523), '中'.repeat(21841), 'a'.repeat(65520) + '中']
        let over = ['a'.repeat(65524), '中'.repeat(21841) + 'a', 'a'.repeat(65521) + '中']
        for (let [i, v] of ok.entries()) {
            assert.ok(Buffer.byteLength(v) === 65523, `前提: 界線內第${i}案應恰65523位元組`)
            assert.ok(chkClientId(v) === true, `界線內第${i}案須為有效`)
        }
        for (let [i, v] of over.entries()) {
            assert.ok(Buffer.byteLength(v) === 65524, `前提: 超過者第${i}案應恰65524位元組`)
            assert.ok(chkClientId(v) === false, `超過者第${i}案須為無效`)
        }
    })

})
