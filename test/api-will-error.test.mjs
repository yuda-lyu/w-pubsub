import assert from 'assert'
import path from 'path'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import mqtt from 'mqtt'
import { startServer, captureBroker, getTmpDir, cleanDir, guardPm, waitEvent } from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): aedes連線時刪舊遺囑(delWill)之拒絕由本套件接手, 對應規則帳本R-BROKER-09
//案號T-WILL-01~05
//
//01~03於子行程(test/tools/childWill.mjs, 不掛unhandledRejection處理器)執行: 修前讀取失敗成unhandledRejection使行程結束(離開碼1), 父行程以離開碼與RESULT行斷言
const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tools', 'childWill.mjs')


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


describe('api-will-error', function() {

    this.timeout(90000)

    let port = 8788 //各測試檔須使用不同port
    let host = '127.0.0.1'
    let dir = getTmpDir('api-will-error')
    let token = 'token-for-will'

    before(function() {
        cleanDir(dir)
    })

    after(function() {
        cleanDir(dir)
    })

    //assertNoCrash, 子行程未因未捕捉之錯誤結束, 且clear()正常返回
    let assertNoCrash = (r) => {
        assert.strictEqual(r.code, 0, `child exit ${r.code}: ${r.stderr.slice(0, 2000)}`)
        assert.ok(r.obs, `child沒有RESULT行: ${r.stderr.slice(0, 2000)}`)
        assert.strictEqual(r.obs.hang, undefined, 'child未自然完成情境')
        assert.deepStrictEqual(r.obs.clearRes, { ok: null }, 'server.clear()須正常返回')
    }

    it('T-WILL-01 clear()時連線仍在建立且遺囑紀錄讀取中: 行程不結束, 以broker-error交出LEVEL_DATABASE_NOT_OPEN, clear()正常返回', async function() {
        let r = await runChild('close-race', `${dir}/race`)
        assertNoCrash(r)
        assert.strictEqual(r.obs.held, 1, '須確實有一次遺囑讀取被扣住')
        assert.deepStrictEqual(r.obs.errors.map((e) => e.code), ['LEVEL_DATABASE_NOT_OPEN'])
    })

    it('T-WILL-02 遺囑紀錄無法解碼: 連線仍完成, broker-error收到解碼錯誤, 該連線之新遺囑照常寫入並於異常斷線時發布', async function() {
        let r = await runChild('bad-record', `${dir}/bad`)
        assertNoCrash(r)
        assert.strictEqual(r.obs.connack, true)
        assert.strictEqual(r.obs.will, 'w/topic=bye')
        assert.deepStrictEqual(r.obs.errors, [{ code: null, message: 'Invalid type: 0xc1' }])
    })

    it('T-WILL-03 無任何事件監聽者時讀取失敗亦不使行程結束, 連線與遺囑照常', async function() {
        let r = await runChild('bad-record-silent', `${dir}/silent`)
        assertNoCrash(r)
        assert.strictEqual(r.obs.connack, true)
        assert.strictEqual(r.obs.will, 'w/topic=bye')
    })

    it('T-WILL-04 delWill拒絕時回傳undefined並以broker-error交出原錯誤物件; 成功時回傳值照舊為被刪之遺囑', async function() {
        let capB = captureBroker()
        let srv = null
        try {
            srv = await startServer({ port, host, storage: `${dir}/api`, tokens: [token] })
            let broker = await capB.ready()
            let got = []
            srv.wps.on('broker-error', (err) => got.push(err))
            await broker.persistence.putWill({ id: 'w-ok' }, { cmd: 'publish', topic: 'w/x', payload: Buffer.from('p'), qos: 0, retain: false })
            let removed = await guardPm(broker.persistence.delWill({ id: 'w-ok' }), 15000, 'delWill成功')
            assert.strictEqual(removed.topic, 'w/x')
            assert.strictEqual(await broker.persistence.getWill({ id: 'w-ok' }), undefined)
            assert.strictEqual(got.length, 0)

            let boom = new Error('boom-delwill')
            let orig = broker.persistence.asyncPersistence.delWill
            broker.persistence.asyncPersistence.delWill = async() => {
                throw boom
            }
            try {
                let res = await guardPm(broker.persistence.delWill({ id: 'w-bad' }), 15000, 'delWill拒絕')
                assert.strictEqual(res, undefined)
            }
            finally {
                broker.persistence.asyncPersistence.delWill = orig
            }
            assert.strictEqual(got.length, 1)
            assert.strictEqual(got[0], boom)
        }
        finally {
            capB.restore()
            if (srv) {
                await srv.wps.clear()
            }
        }
    })

    it('T-WILL-05 行為保持: 異常斷線發布遺囑, 正常DISCONNECT不發布且紀錄移除, 無broker-error', async function() {
        let capB = captureBroker()
        let srv = null
        let clients = []
        try {
            srv = await startServer({ port, host, storage: `${dir}/keep`, tokens: [token] })
            let broker = await capB.ready()
            let calls = []
            let ap = broker.persistence.asyncPersistence
            let origDel = ap.delWill
            ap.delWill = (client) => {
                let p = origDel.call(ap, client)
                calls.push({ id: client.id, p })
                return p
            }
            let open = async(clientId, opt = {}) => {
                let c = mqtt.connect(`mqtt://${host}:${port}`, { clientId, username: token, reconnectPeriod: 0, ...opt })
                clients.push(c)
                await guardPm(new Promise((resolve, reject) => {
                    c.once('connect', resolve)
                    c.once('error', reject)
                }), 15000, `connect ${clientId}`)
                return c
            }
            let sub = await open('keep-sub')
            let got = []
            let waiters = []
            sub.on('message', (topic, payload) => {
                got.push(`${topic}=${payload.toString()}`)
                for (let w of waiters.splice(0)) {
                    w()
                }
            })
            let waitGot = (n) => guardPm((async() => {
                while (got.length < n) {
                    await new Promise((resolve) => waiters.push(resolve))
                }
            })(), 15000, `收到${n}則`)
            await sub.subscribeAsync('w/#', { qos: 1 })

            let dirty = await open('keep-dirty', { will: { topic: 'w/dirty', payload: 'bye-dirty', qos: 1 } })
            dirty.on('error', () => {})
            dirty.stream.destroy()
            await waitGot(1)

            let clean = await open('keep-clean', { will: { topic: 'w/clean', payload: 'bye-clean', qos: 1 } })
            assert.strictEqual((await broker.persistence.getWill({ id: 'keep-clean' })).topic, 'w/clean')
            let pmOut = waitEvent(srv.wps, 'client-out', { pred: (id) => id === 'keep-clean', ms: 15000 })
            await clean.endAsync(false)
            await pmOut
            await guardPm(Promise.all(calls.filter((v) => v.id === 'keep-clean').map((v) => v.p)), 15000, 'delWill完成')
            assert.strictEqual(await broker.persistence.getWill({ id: 'keep-clean' }), undefined)

            await sub.publishAsync('w/marker', 'm', { qos: 1 })
            await waitGot(2)
            assert.deepStrictEqual(got, ['w/dirty=bye-dirty', 'w/marker=m'])
            assert.deepStrictEqual(srv.errors.filter((e) => e.type === 'broker-error'), [])
        }
        finally {
            capB.restore()
            for (let c of clients) {
                await c.endAsync(true)
            }
            if (srv) {
                await srv.wps.clear()
            }
        }
    })

})
