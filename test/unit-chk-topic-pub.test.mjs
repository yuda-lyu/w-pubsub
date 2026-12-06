import assert from 'assert'
import chkTopicPub from '../src/chkTopicPub.mjs'


//單元測試(純函式, 不起server): chkTopicPub為可發布之MQTT主題之單一判定(R-CLIENT-03)
//規格: 原始非空字串、不含單層(+)與多層(#)萬用字元(不論在頭、尾、中間或單獨)、UTF-8位元組長度不超過65535
describe('unit-chk-topic-pub', function() {

    it('R-CLIENT-03d: 萬用字元(+、#)不論在最前面(索引0)、中間、最後或單獨皆無效', function() {
        let bad = ['+', '#', '+a', '#a', 'a+', 'a#', 'a+b', 'a#b', '+/#', '#/+', 'a/+/b', 'a/#', '++', '##', '中+', '#中']
        for (let t of bad) {
            assert.strict.deepStrictEqual(chkTopicPub(t), false, `${JSON.stringify(t)}須為無效`)
        }
    })

    it('R-CLIENT-03e: 非字串與空字串無效, 一般字串(含/、$、__proto__、U+0000、空白)有效', function() {
        let bad = ['', undefined, null, 0, 1, true, {}, [], ['a'], () => 'a', 1n, Symbol('a')]
        for (let [i, t] of bad.entries()) {
            assert.strict.deepStrictEqual(chkTopicPub(t), false, `第${i}項須為無效`)
        }
        let ok = ['a', 'a/b', 'a:b', '$SYS/x', '__proto__', 'a\u0000b', ' ', 'a b', '中文', '0']
        for (let t of ok) {
            assert.strict.deepStrictEqual(chkTopicPub(t), true, `${JSON.stringify(t)}須為有效`)
        }
    })

    it('R-CLIENT-03f: 長度以UTF-8位元組計, 65535含以內有效, 65536起無效(單位元組與多位元組字元)', function() {
        assert.strict.deepStrictEqual(chkTopicPub('a'.repeat(65535)), true)
        assert.strict.deepStrictEqual(chkTopicPub('a'.repeat(65536)), false)
        //'中'為3位元組: 21845個為65535位元組(字元數僅21845), 21846個為65538位元組
        assert.strict.deepStrictEqual(chkTopicPub('中'.repeat(21845)), true)
        assert.strict.deepStrictEqual(chkTopicPub('中'.repeat(21846)), false)
        //混合: 65534個單位元組字元加1個'中'為65537位元組(字元數65535)
        assert.strict.deepStrictEqual(chkTopicPub('a'.repeat(65534) + '中'), false)
        assert.strict.deepStrictEqual(chkTopicPub('a'.repeat(65532) + '中'), true)
    })

})
