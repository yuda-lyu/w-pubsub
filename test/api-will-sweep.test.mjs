import assert from 'assert'
import path from 'path'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import mqtt from 'mqtt'
import { Aedes } from 'aedes'
import { startServer, captureBroker, getTmpDir, cleanDir, guardPm, waitEvent } from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): 遺囑之發布授權必拒者於清理端移除並回報、於CONNECT端拒絕, 對應規則帳本R-BROKER-10
//案號T-SWEEP-01~06
//
//01~03於子行程(test/tools/childSweep.mjs, 不掛unhandledRejection處理器)執行: 修前遺囑清理之拒絕成unhandledRejection使行程結束(離開碼1), 父行程以離開碼與RESULT行斷言
const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tools', 'childSweep.mjs')


//runChild, 執行子行程情境, 回傳{ code, obs, stderr }, obs為RESULT行之內容(無該行則null)
function runChild(scene, dir) {
    return new Promise((resolve, reject) => {
        let cp = spawn(process.execPath, [CHILD, scene, dir], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
        let out = ''
        let err = ''
        cp.stdout.on('data', (b) => {
            out += b.toString('utf8')
        })
        cp.stderr.on('data', (b) => {
            err += b.toString('utf8')
        })
        cp.on('error', reject)
        cp.on('close', (code) => {
            let line = out.split(/\r?\n/).filter((s) => s.startsWith('RESULT ')).pop()
            resolve({ code, obs: line ? JSON.parse(line.slice(7)) : null, stderr: err })
        })
    })
}


describe('api-will-sweep', function() {

    this.timeout(90000)

    let port = 8789 //各測試檔須使用不同port
    let host = '127.0.0.1'
    let dir = getTmpDir('api-will-sweep')
    let token = 'token-for-sweep'

    before(function() {
        cleanDir(dir)
    })

    after(function() {
        cleanDir(dir)
    })

    let dropped = 'will message dropped: publish is not authorized'
    let droppedDeep = 'will message dropped: topic has too many levels'
    let refused = 'connection refused: publish of the will message is not authorized'

    //assertNoCrash, 子行程未因未捕捉之錯誤結束, 伺服端照常收發且clear()正常返回
    let assertNoCrash = (r) => {
        assert.strictEqual(r.code, 0, `child exit ${r.code}: ${r.stderr.slice(0, 2000)}`)
        assert.ok(r.obs, `child沒有RESULT行: ${r.stderr.slice(0, 2000)}`)
        assert.strictEqual(r.obs.hang, undefined, 'child未自然完成情境')
        assert.strictEqual(r.obs.alive, true, '伺服端須照常收發')
        assert.deepStrictEqual(r.obs.clearRes, { ok: null }, 'server.clear()須正常返回')
    }

    it('T-SWEEP-01 孤兒遺囑之主題為$SYS/或超過100層: 清理時移除並以固定訊息回報, 行程不結束; 授權通過者(含恰100層)照常發布並移除; 連線中用戶端之紀錄不動', async function() {
        let r = await runChild('default', `${dir}/default`)
        assertNoCrash(r)
        assert.deepStrictEqual(r.obs.left, { 'dead-sys': false, 'dead-deep': false, 'dead-ok': false, 'dead-edge': false })
        assert.deepStrictEqual([...r.obs.received].sort(), [`${Array(100).fill('e').join('/')}=bye-edge`, 'w/ok=bye-ok'])
        assert.deepStrictEqual([...r.obs.errors].sort(), [dropped, droppedDeep].sort())
        assert.deepStrictEqual(r.obs.removedAtReport, [1, 2], '每筆回報時其紀錄已移除')
        assert.strictEqual(r.obs.liveKept, true, '清理只處理已不存在之伺服端所遺留者')
    })

    it('T-SWEEP-02 使用端自訂授權拒絕或拋錯之遺囑同樣移除(不限$SYS/); 回報不帶主題與內容; 授權每筆只呼叫一次, 改寫之主題照改寫後發布', async function() {
        let r = await runChild('custom', `${dir}/custom`)
        assertNoCrash(r)
        assert.deepStrictEqual(r.obs.left, { 'dead-deny': false, 'dead-throw': false, 'dead-sys': false, 'dead-rw': false })
        assert.deepStrictEqual([...r.obs.received].sort(), ['live/x=bye-live', 'rewritten/rw/x=bye-rw'])
        assert.deepStrictEqual(r.obs.errors, [dropped, dropped, dropped])
        assert.deepStrictEqual(r.obs.calls, { '$SYS/y-secret': 1, 'deny/x-secret': 1, 'live/x': 1, 'rw/x': 1, 'throw/x-secret': 1, 'w/alive': 1 })
        //授權所得之client與aedes發布遺囑時相同(同id之連線中用戶端, 否則null); 呼叫時之this仍為broker
        assert.deepStrictEqual(r.obs.clientSeen, { '$SYS/y-secret': 'null', 'deny/x-secret': 'null', 'live/x': 'live-id', 'rw/x': 'null', 'throw/x-secret': 'null', 'w/alive': 'sweep-sub' })
        assert.strictEqual(r.obs.thisIsBroker, true)
    })

    it('T-SWEEP-03 授權通過之遺囑發布失敗(同步拋錯與reject): 原錯誤以broker-error交出, 紀錄保留, 下一輪再發布成功後才移除', async function() {
        let r = await runChild('publish-fail', `${dir}/fail`)
        assertNoCrash(r)
        assert.deepStrictEqual(r.obs.errors, ['boom-sync', 'boom-async'])
        assert.deepStrictEqual(r.obs.keptAtError, [true, true])
        assert.deepStrictEqual(r.obs.received, ['w/keep=bye-keep'])
        assert.deepStrictEqual(r.obs.left, { 'dead-keep': false })
        assert.strictEqual(r.obs.otherLeft, false, '保留只及發布失敗之該筆, 他筆照常刪除')
    })

    //tryConnect, 以mqtt.js連線(不重連), 回傳{ c, code }, code為CONNACK之拒絕碼(連上為0)
    let clients = []
    let tryConnect = async(clientId, opt = {}) => {
        let c = mqtt.connect(`mqtt://${host}:${port}`, { clientId, username: token, reconnectPeriod: 0, ...opt })
        clients.push(c)
        let code = await guardPm(new Promise((resolve, reject) => {
            c.once('connect', () => resolve(0))
            c.once('error', (err) => {
                if (typeof err.code === 'number') {
                    resolve(err.code)
                }
                else {
                    reject(err)
                }
            })
        }), 15000, `connect ${clientId}`)
        return { c, code }
    }

    //withServer, 起伺服端(並取得broker), 結束後關閉全部用戶端與伺服端
    let withServer = async(name, fn) => {
        let capB = captureBroker()
        let srv = null
        try {
            srv = await startServer({ port, host, storage: `${dir}/${name}`, tokens: [token] })
            let broker = await capB.ready()
            await fn(srv, broker)
        }
        finally {
            capB.restore()
            for (let c of clients.splice(0)) {
                await c.endAsync(true)
            }
            if (srv) {
                await srv.wps.clear()
            }
        }
    }

    let will = (topic, payload = 'bye') => ({ will: { topic, payload, qos: 1 } })
    let brokerErrors = (srv) => srv.errors.filter((e) => e.type === 'broker-error').map((e) => e.err.message)

    it('T-SWEEP-04 CONNECT帶$SYS/主題之遺囑(MQTT 3.1.1與3.1): CONNACK returnCode 5拒絕, 不寫入紀錄, 以broker-error回報固定訊息', async function() {
        await withServer('connect-sys', async(srv, broker) => {
            let r1 = await tryConnect('c-sys', will('$SYS/secret-topic', 'SECRET'))
            assert.strictEqual(r1.code, 5)
            let r2 = await tryConnect('c-sys31', { protocolId: 'MQIsdp', protocolVersion: 3, ...will('$SYS/x') })
            assert.strictEqual(r2.code, 5)
            assert.strictEqual(await broker.persistence.getWill({ id: 'c-sys' }), undefined)
            assert.strictEqual(await broker.persistence.getWill({ id: 'c-sys31' }), undefined)
            assert.deepStrictEqual(brokerErrors(srv), [refused, refused])
            assert.deepStrictEqual(srv.errors.filter((e) => e.type === 'broker-error').map((e) => e.err.returnCode), [5, 5])
            assert.deepStrictEqual(srv.events.filter((e) => e.type === 'client-in'), [])
        })
    })

    it('T-SWEEP-05 使用端自訂授權拒絕或拋錯者CONNECT即拒絕; 授權以遺囑之副本判定, 改寫不改到寫入之紀錄', async function() {
        let judged = []
        let origCreate = Aedes.createBroker
        Aedes.createBroker = async(o) => {
            return origCreate.call(Aedes, {
                ...o,
                authorizePublish: (client, packet, callback) => {
                    judged.push([client.id, packet.topic])
                    if (packet.topic.startsWith('deny/')) {
                        return callback(new Error('denied'))
                    }
                    if (packet.topic.startsWith('throw/')) {
                        throw new Error('throwing')
                    }
                    if (packet.topic.startsWith('rw/')) {
                        packet.topic = `rewritten/${packet.topic}`
                    }
                    return callback(null)
                },
            })
        }
        try {
            await withServer('connect-custom', async(srv, broker) => {
                assert.strictEqual((await tryConnect('c-deny', will('deny/x'))).code, 5)
                assert.strictEqual((await tryConnect('c-throw', will('throw/x'))).code, 5)
                assert.strictEqual((await tryConnect('c-rw', will('rw/x'))).code, 0)
                assert.strictEqual((await tryConnect('c-ok', will('ok/x'))).code, 0)
                assert.strictEqual(await broker.persistence.getWill({ id: 'c-deny' }), undefined)
                assert.strictEqual(await broker.persistence.getWill({ id: 'c-throw' }), undefined)
                assert.strictEqual((await broker.persistence.getWill({ id: 'c-rw' })).topic, 'rw/x')
                assert.strictEqual((await broker.persistence.getWill({ id: 'c-ok' })).topic, 'ok/x')
                assert.deepStrictEqual(brokerErrors(srv), [refused, refused])
                assert.deepStrictEqual(judged, [['c-deny', 'deny/x'], ['c-throw', 'throw/x'], ['c-rw', 'rw/x'], ['c-ok', 'ok/x']])
            })
        }
        finally {
            Aedes.createBroker = origCreate
        }
    })

    it('T-SWEEP-06 行為保持: 無遺囑與合法遺囑照常連線且異常斷線發布遺囑; token錯誤仍回returnCode 4且不回報遺囑', async function() {
        await withServer('connect-keep', async(srv) => {
            let { c: sub, code } = await tryConnect('k-sub')
            assert.strictEqual(code, 0)
            let got = []
            let pmGot = new Promise((resolve) => sub.on('message', (topic, payload) => {
                got.push(`${topic}=${payload.toString()}`)
                resolve()
            }))
            await sub.subscribeAsync('k/#', { qos: 1 })

            let bad = await tryConnect('k-badtoken', { username: 'wrong', ...will('$SYS/x') })
            assert.strictEqual(bad.code, 4)

            let dirty = await tryConnect('k-dirty', will('k/dirty', 'bye-dirty'))
            assert.strictEqual(dirty.code, 0)
            let pmOut = waitEvent(srv.wps, 'client-out', { pred: (id) => id === 'k-dirty', ms: 15000 })
            dirty.c.on('error', () => {})
            dirty.c.stream.destroy()
            await pmOut
            await guardPm(pmGot, 15000, '遺囑送達')
            assert.deepStrictEqual(got, ['k/dirty=bye-dirty'])
            assert.deepStrictEqual(brokerErrors(srv), [])
        })
    })

})
