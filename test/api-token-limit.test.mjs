import assert from 'assert'
import path from 'path'
import { execFile } from 'child_process'
import { fileURLToPath } from 'url'
import WPubsubClient from '../src/WPubsubClient.mjs'
import WPubsubClientComu from '../src/WPubsubClientComu.mjs'
import {
    guardPm,
    captureLog,
    spyMqttConnect,
    getTmpDir,
    cleanDir,
    waitEvent,
    waitServerSubscribed,
    startServer
} from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): opt.token超過65535位元組於建構即拒絕, 對應規則帳本R-CLIENT-05(與R-OPT-02之token列)
//規格: opt.token進入MQTT之CONNECT封包(username欄), MQTT字串欄位以2位元組記長度, UTF-8位元組數上限65535; 超過者建構同步拋固定訊息(不含token, 與非字串同一訊息), 先於任何連線;
//65535以內(含恰65535, 單、多位元組與混合)照常連線並通過broker驗證; 修前建構拋原生TypeError, 已發起之連線停在半個封包, 約30秒後行程以未捕捉例外結束
describe('api-token-limit', function() {

    this.timeout(120000)

    let port = 8779 //各測試檔須使用不同port
    let host = '127.0.0.1'
    let dir = getTmpDir('api-token-limit')
    let url = 'mqtt://127.0.0.1'
    let child = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'tools', 'childLongToken.mjs')

    let mTok = 'invalid opt.token: must be a string of at most 65535 bytes'

    //界線: 恰65535位元組(單位元組、多位元組、混合)與超過者; 各token之首尾字元相異以便判斷訊息是否帶出其值
    let atMax = [
        ['單位元組', 'a'.repeat(65535)],
        ['多位元組', '中'.repeat(21845)],
        ['混合', 'b'.repeat(65532) + '中'],
    ]
    let overMax = [
        ['單位元組65536', 'x'.repeat(65536)],
        ['多位元組65538(字元數21846)', '中'.repeat(21846)],
        ['混合65537(字元數65535)', 'y'.repeat(65534) + '中'],
    ]

    let srv = null
    let clients = []
    let seq = 0

    let track = (c) => {
        clients.push(c)
        return c
    }

    //expectCtorRejected, 建構須同步拋出固定訊息(不含token之任何片段)且不得發起任何連線; 修前版本若建成則先清除
    let expectCtorRejected = async(make, token, label) => {
        let spy = spyMqttConnect()
        let log = captureLog()
        let made = null
        let err = null
        try {
            try {
                made = make()
            }
            catch (e) {
                err = e
            }
            if (made) {
                clients.push(made)
            }
        }
        finally {
            spy.restore()
            log.restore()
        }
        assert.ok(err !== null, `${label}: 建構須拋錯, 實際建成`)
        assert.ok(err.message === mTok, `${label}: 訊息應為「${mTok}」, 實得「${String(err.message).slice(0, 200)}」`)
        assert.ok(!String(err.message).includes(token.slice(0, 8)), `${label}: 訊息不得帶出token`)
        assert.ok(!log.texts.some((s) => s.includes(token.slice(0, 8))), `${label}: 記錄不得帶出token`)
        assert.ok(spy.calls === 0, `${label}: 拋錯前不得發起連線(實發起${spy.calls}次)`)
    }

    before(async function() {
        cleanDir(dir)
        srv = await startServer({ port, host, storage: `${dir}/db`, tokens: atMax.map((x) => x[1]) })
    })

    afterEach(async function() {
        for (let c of clients.splice(0)) {
            await guardPm(c.clear(), 5000, 'clear').catch(() => {})
        }
    })

    after(async function() {
        await srv.wps.clear()
        cleanDir(dir)
    })

    it('T-TOKEN-01: WPubsubClient之opt.token超過65535位元組(單位元組、多位元組、混合)建構同步拋固定訊息, 不含token, 不發起連線', async function() {
        for (let [name, token] of overMax) {
            assert.ok(Buffer.byteLength(token) > 65535, `前提: ${name}應超過65535位元組`)
            await expectCtorRejected(() => new WPubsubClient({ url, port, clientId: `tk-over-${++seq}`, token, timeReconnect: 300, debug: true }), token, name)
        }
    })

    it('T-TOKEN-02: opt.token恰65535位元組(單位元組、多位元組、混合)照常連線並通過broker驗證; 同長度而不在白名單者被拒', async function() {
        for (let [name, token] of atMax) {
            assert.ok(Buffer.byteLength(token) === 65535, `前提: ${name}應恰65535位元組`)
            let id = `tk-at-${++seq}`
            let wpc = track(new WPubsubClient({ url, port, clientId: id, token, timeReconnect: 300 }))
            await waitEvent(wpc, 'connect', { desc: `${name}之連線`, ms: 15000 })
            assert.ok(srv.events.some((e) => e.type === 'client-in' && e.clientId === id), `${name}: broker應記錄其連線`)
            let t = `tk/at/${seq}`
            await guardPm(wpc.subscribe(t, 1), 10000, `${name}之訂閱`)
        }
        //同長度、不在白名單: 被broker拒絕(證明整串token原樣送達而非被截斷或略過驗證)
        let bad = track(new WPubsubClient({ url, port, clientId: `tk-bad-${++seq}`, token: 'c'.repeat(65535), timeReconnect: 300 }))
        let [err] = await waitEvent(bad, 'error', { desc: '白名單外之token', ms: 15000 })
        assert.ok(/Bad username or password/.test(String(err && err.message)), `白名單外之token應被拒絕, 實得「${String(err && err.message).slice(0, 200)}」`)
    })

    it('T-TOKEN-03: WPubsubClientComu之opt.token超過65535位元組: 提供者與僅調用者皆建構同步拋固定訊息、不發起連線; 恰65535位元組之提供者照常訂閱', async function() {
        let [name1, token1] = overMax[0]
        let [name2, token2] = overMax[1]
        await expectCtorRejected(() => new WPubsubClientComu(`tk-svc-${++seq}`, ['f'], { url, port, clientId: `tk-comu-${seq}`, token: token1, timeReconnect: 300 }), token1, `提供者, ${name1}`)
        await expectCtorRejected(() => new WPubsubClientComu(`tk-svc-${++seq}`, [], { url, port, clientId: `tk-comu-${seq}`, token: token2, timeReconnect: 300 }), token2, `僅調用者, ${name2}`)
        let [, tokenOk] = atMax[1]
        let svcName = `tk-svc-ok-${++seq}`
        let id = `tk-comu-ok-${seq}`
        track(new WPubsubClientComu(svcName, ['f'], { url, port, clientId: id, token: tokenOk, timeReconnect: 300 }))
        await waitServerSubscribed(srv, id, `${svcName}:f`, 15000)
    })

    //runChild, 於子行程(Node預設行為)執行一情境; 回傳{ code, obs(RESULT行, 無則null), stderr }
    let runChild = (scene) => {
        let dirScene = `${dir}/child-${scene}`
        return new Promise((resolve) => {
            execFile(process.execPath, [child, scene, dirScene], { windowsHide: true, timeout: 60000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
                let line = String(stdout).split('\n').find((l) => l.startsWith('RESULT '))
                resolve({ code: err ? err.code : 0, obs: line ? JSON.parse(line.slice(7)) : null, stderr: String(stderr) })
            })
        })
    }

    for (let scene of ['client-single', 'client-multi', 'comu']) {
        it(`T-TOKEN-04(${scene}): Node預設行為下超長token之建構只拋固定訊息, 未發起連線, 行程存活、其後之用戶端照常、clear返回`, async function() {
            let r = await runChild(scene)
            assert.ok(r.code === 0 && r.obs !== null, `行程應正常結束: code=${r.code}, stderr=${r.stderr.slice(0, 600)}`)
            assert.ok(r.obs.ctor === mTok, `建構應拋「${mTok}」, 實得「${String(r.obs.ctor).slice(0, 200)}」`)
            assert.ok(r.obs.connectsBad === 0, `超長token之建構不得發起連線, 實發起${r.obs.connectsBad}次`)
            assert.deepStrictEqual(r.obs.after, { ok: [{ topic: 'child/after', qos: 1 }] }, '其後之訂閱應照常')
            assert.deepStrictEqual(r.obs.clear, { ok: null }, 'clear應返回')
        })
    }

})
