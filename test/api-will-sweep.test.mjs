import assert from 'assert'
import net from 'net'
import path from 'path'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import mqtt from 'mqtt'
import { Aedes } from 'aedes'
import { startServer, captureBroker, getTmpDir, cleanDir, guardPm, waitEvent } from './tools/pubsubTestHelper.mjs'
import { encPacket, encField, encConnect, encPublish1, openRaw } from './tools/mqttRaw.mjs'


//整合測試(本機起broker與client, 不連外): 發不出之遺囑(授權必拒、主題非合法主題名、超過層數)於清理端移除並回報、於CONNECT端拒絕, 對應規則帳本R-BROKER-10
//案號T-SWEEP-01~12
//
//01~03、07、08於子行程(test/tools/childSweep.mjs, 不掛unhandledRejection處理器)執行: 修前遺囑清理之拒絕成unhandledRejection使行程結束(離開碼1), 父行程以離開碼與RESULT行斷言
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
    let droppedName = 'will message dropped: topic is not a valid topic name'
    let refusedName = 'connection refused: will topic is not a valid topic name'
    let refusedDeep = 'connection refused: will topic has too many levels'

    //assertNoCrash, 子行程未因未捕捉之錯誤結束, 伺服端照常收發且clear()正常返回
    let assertNoCrash = (r) => {
        assert.strictEqual(r.code, 0, `child exit ${r.code}: ${r.stderr.slice(0, 2000)}`)
        assert.ok(r.obs, `child沒有RESULT行: ${r.stderr.slice(0, 2000)}`)
        assert.strictEqual(r.obs.hang, undefined, 'child未自然完成情境')
        assert.strictEqual(r.obs.alive, true, '伺服端須照常收發')
        assert.deepStrictEqual(r.obs.clearRes, { ok: null }, 'server.clear()須正常返回')
    }

    it('T-SWEEP-01 孤兒遺囑之主題為$SYS/或超過100層: 清理時移除並以固定訊息回報, 行程不結束; 授權通過者(含恰100層)照常發布並移除; 本伺服端之紀錄不動', async function() {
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

    //rawConnect, 手工組帶遺囑之CONNECT封包(mqtt.js拒絕產生空字串之遺囑主題), level為協定版本(5即MQTT 5, 4即MQTT 3.1.1, 3即3.1), username為null者不帶該欄, 回傳{ code }, code為CONNACK之returnCode
    let socks = []
    let rawConnect = (clientId, willTopic, level = 4, username = token) => {
        let str = (s) => {
            let b = Buffer.from(s, 'utf8')
            let n = Buffer.alloc(2)
            n.writeUInt16BE(b.length)
            return Buffer.concat([n, b])
        }
        //連線旗標0x8e: 使用者名稱、遺囑QoS 1、遺囑、clean(0x0e則不帶使用者名稱); keepalive 60秒
        let noProps = Buffer.alloc(level === 5 ? 1 : 0) //MQTT 5之屬性長度0(連線與遺囑各一)
        let flags = username === null ? 0x0e : 0x8e
        let body = Buffer.concat([str(level === 3 ? 'MQIsdp' : 'MQTT'), Buffer.from([level, flags, 0, 60]), noProps, str(clientId), noProps, str(willTopic), str('bye'), ...(username === null ? [] : [str(username)])])
        let len = []
        let n = body.length
        do {
            let b = n % 128
            n = Math.floor(n / 128)
            len.push(n > 0 ? b + 128 : b)
        } while (n > 0)
        let sock = net.connect(port, host)
        socks.push(sock)
        return guardPm(new Promise((resolve, reject) => {
            let buf = Buffer.alloc(0)
            sock.on('data', (d) => {
                buf = Buffer.concat([buf, d])
                if (buf.length >= 4) {
                    assert.strictEqual(buf[0], 0x20, 'CONNACK')
                    resolve({ code: buf[3] })
                }
            })
            sock.on('error', reject)
            sock.on('close', () => reject(new Error(`CONNACK之前連線即關閉: ${clientId}`)))
            sock.write(Buffer.concat([Buffer.from([0x10, ...len]), body]))
        }), 15000, `raw connect ${clientId}`)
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
            for (let s of socks.splice(0)) {
                s.end(Buffer.from([0xe0, 0x00])) //DISCONNECT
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

    it('T-SWEEP-07 孤兒遺囑之主題非合法主題名(空字串、含#或+、非字串): 清理時移除並以固定訊息回報, 不發布也不寫入保留訊息; 一般主題照常發布', async function() {
        let r = await runChild('invalid-name', `${dir}/name`)
        assertNoCrash(r)
        assert.deepStrictEqual(r.obs.left, { 'dead-empty': false, 'dead-hash': false, 'dead-plus': false, 'dead-tail': false, 'dead-mid': false, 'dead-nontopic': false, 'dead-fine': false })
        assert.deepStrictEqual(r.obs.received, ['a//b=bye-fine'])
        assert.deepStrictEqual(r.obs.retained, [])
        assert.deepStrictEqual(r.obs.errors, Array(6).fill(droppedName))
    })

    it('T-SWEEP-08 清理時移除紀錄失敗: 只交出原錯誤(不回報已移除), 紀錄保留、同批其後照常處理, 之後各輪重試, 移除成功該輪才回報', async function() {
        let r = await runChild('del-fail', `${dir}/delfail`)
        assertNoCrash(r)
        assert.deepStrictEqual(r.obs.errors, ['boom-del', dropped, 'boom-del', droppedDeep])
        assert.deepStrictEqual(r.obs.errorSweeps, [1, 1, 2, 3], '每輪各一次, 第三輪移除成功')
        assert.deepStrictEqual(r.obs.keptAtError, [true, true], '失敗回報當下紀錄仍在')
        assert.deepStrictEqual(r.obs.received, ['w/ok=bye-ok'])
        assert.deepStrictEqual(r.obs.left, { 'dead-deep': false, 'dead-ok': false, 'dead-sys': false })
    })

    it('T-SWEEP-09 CONNECT帶空字串或含#、+之遺囑主題(MQTT 3.1.1與3.1): CONNACK returnCode 5拒絕, 不寫入紀錄, 以broker-error回報固定訊息; 合法主題照常放行', async function() {
        await withServer('connect-name', async(srv, broker) => {
            //末項兼為授權不通過者, 主題名之判定先於授權
            let bad = ['', '#', '+', 'a/#', 'a/+/b', 'a#', 'a+b', '$SYS/#']
            for (let [i, topic] of bad.entries()) {
                let r = await rawConnect(`c-bad${i}`, topic)
                assert.strictEqual(r.code, 5, `topic ${JSON.stringify(topic)}`)
                assert.strictEqual(await broker.persistence.getWill({ id: `c-bad${i}` }), undefined, `topic ${JSON.stringify(topic)}`)
            }
            assert.strictEqual((await rawConnect('c-bad31', '#', 3)).code, 5)
            assert.deepStrictEqual(brokerErrors(srv), Array(bad.length + 1).fill(refusedName))
            assert.deepStrictEqual(srv.errors.filter((e) => e.type === 'broker-error').map((e) => e.err.returnCode), Array(bad.length + 1).fill(5))
            assert.deepStrictEqual(srv.events.filter((e) => e.type === 'client-in'), [])

            let good = ['a', 'a/b', '/', 'a//b', '/a', 'a/', ' ', '$abc/x', '$SYSX', '中文/主題', Array(100).fill('g').join('/')]
            for (let [i, topic] of good.entries()) {
                assert.strictEqual((await rawConnect(`c-good${i}`, topic)).code, 0, `topic ${JSON.stringify(topic)}`)
                assert.strictEqual((await broker.persistence.getWill({ id: `c-good${i}` })).topic, topic)
            }
            assert.strictEqual(brokerErrors(srv).length, bad.length + 1)
        })
    })

    it('T-SWEEP-10 CONNECT帶超過100層之遺囑主題: CONNACK returnCode 5拒絕, 不寫入紀錄, 以broker-error回報固定訊息; 恰100層照常放行', async function() {
        await withServer('connect-deep', async(srv, broker) => {
            let deep = Array(101).fill('d').join('/')
            assert.strictEqual((await rawConnect('c-deep', deep)).code, 5)
            assert.strictEqual((await tryConnect('c-deep31', { protocolId: 'MQIsdp', protocolVersion: 3, ...will(deep) })).code, 5)
            assert.strictEqual(await broker.persistence.getWill({ id: 'c-deep' }), undefined)
            assert.strictEqual(await broker.persistence.getWill({ id: 'c-deep31' }), undefined)
            assert.deepStrictEqual(brokerErrors(srv), [refusedDeep, refusedDeep])
            assert.strictEqual((await tryConnect('c-edge', will(Array(100).fill('e').join('/')))).code, 0)
            assert.deepStrictEqual(brokerErrors(srv), [refusedDeep, refusedDeep])
        })
    })

    let deepTopic = Array(101).fill('d').join('/')

    it('T-SWEEP-11 遺囑主題不合者之判定順序: 未帶token或token錯誤者先得returnCode 4, MQTT 5者先得returnCode 1, 皆不以broker-error回報、不寫入紀錄', async function() {
        await withServer('connect-order', async(srv, broker) => {
            for (let [i, topic] of ['', '#', deepTopic].entries()) {
                assert.strictEqual((await rawConnect(`o-none${i}`, topic, 4, null)).code, 4, `未帶token, 第${i}項`)
                assert.strictEqual((await rawConnect(`o-wrong${i}`, topic, 4, 'wrong')).code, 4, `token錯誤, 第${i}項`)
                assert.strictEqual((await rawConnect(`o-v5${i}`, topic, 5)).code, 1, `MQTT 5, 第${i}項`)
                for (let id of [`o-none${i}`, `o-wrong${i}`, `o-v5${i}`]) {
                    assert.strictEqual(await broker.persistence.getWill({ id }), undefined, id)
                }
            }
            assert.deepStrictEqual(brokerErrors(srv), [])
            assert.deepStrictEqual(srv.events.filter((e) => e.type === 'client-in'), [])
        })
    })

    it('T-SWEEP-12 因遺囑主題不合而被拒絕之連線: 其遺囑不發布, 同一次送出之訂閱與發布皆不執行; 同clientId之既有連線與其遺囑不受影響', async function() {
        await withServer('connect-refused', async(srv, broker) => {
            let received = []
            let { c: sub } = await tryConnect('r-sub')
            sub.on('message', (topic, payload) => received.push(`${topic}=${payload.toString()}`))
            await sub.subscribeAsync('#', { qos: 1 })

            //同clientId之既有連線, 帶合法之遺囑
            let live = await openRaw(port)
            socks.push(live.sock)
            live.write(encConnect({ clientId: 'r-same', username: token, will: { topic: 'r/live', payload: 'bye-live' } }))
            assert.deepStrictEqual([...await live.waitBytes(4)], [0x20, 2, 0, 0])
            assert.strictEqual((await broker.persistence.getWill({ id: 'r-same' })).topic, 'r/live')

            for (let topic of ['', '#', 'a/+/b', deepTopic]) {
                let r = await openRaw(port)
                socks.push(r.sock)
                r.write(Buffer.concat([
                    encConnect({ clientId: 'r-same', username: token, will: { topic, payload: 'bye-bad' } }),
                    encPacket(0x82, Buffer.concat([Buffer.from([0, 1]), encField('r/stolen'), Buffer.from([1])])), //SUBSCRIBE
                    encPublish1('r/after', 2, 'after'),
                ]))
                await r.waitClose()
                assert.deepStrictEqual([...r.bytes()], [0x20, 2, 0, 5], '只回CONNACK returnCode 5, 無SUBACK與PUBACK')
            }
            assert.deepStrictEqual(brokerErrors(srv), [refusedName, refusedName, refusedName, refusedDeep])
            assert.strictEqual(live.isClosed(), false, '既有連線不因被拒絕者而中斷')
            assert.strictEqual((await broker.persistence.getWill({ id: 'r-same' })).topic, 'r/live')

            //既有連線異常中斷, 其遺囑照常發布; 以其為屏障, 之前不得有被拒絕者之任何訊息
            live.sock.destroy()
            await waitEvent(sub, 'message', { ms: 15000, desc: '既有連線之遺囑' })
            await sub.publishAsync('r/fence', 'fence', { qos: 1 })
            if (!received.includes('r/fence=fence')) {
                await waitEvent(sub, 'message', { pred: (topic) => topic === 'r/fence', ms: 15000 })
            }
            assert.deepStrictEqual(received, ['r/live=bye-live', 'r/fence=fence'])
            assert.deepStrictEqual(srv.events.filter((e) => e.type === 'subscribe').map((e) => e.clientId), ['r-sub'])
        })
    })

})
