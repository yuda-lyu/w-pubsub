import assert from 'assert'
import path from 'path'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import mqtt from 'mqtt'
import { Level } from 'level'
import { startServer, captureBroker, getTmpDir, cleanDir, guardPm, expectReject } from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): aedes取用保留訊息串流時之讀取錯誤由本套件接手, 對應規則帳本R-BROKER-08
//案號T-RET-01~05
//
//01~03於子行程(test/tools/childRetained.mjs, 不掛uncaughtException處理器)執行: 修前讀取錯誤無人監聽而使行程結束(離開碼1), 父行程以離開碼與RESULT行斷言
const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tools', 'childRetained.mjs')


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


describe('api-retained-error', function() {

    this.timeout(90000)

    let port = 8787 //各測試檔須使用不同port
    let host = '127.0.0.1'
    let dir = getTmpDir('api-retained-error')
    let token = 'token-for-retained'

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

    it('T-RET-01 clear()時保留訊息仍在讀取: 行程不結束, 以broker-error交出LEVEL_DATABASE_NOT_OPEN, clear()正常返回', async function() {
        let r = await runChild('clear-race', `${dir}/race`)
        assertNoCrash(r)
        assert.strictEqual(r.obs.held, 1, '須確實有一次保留訊息讀取被扣住')
        assert.deepStrictEqual(r.obs.errors.map((e) => e.code), ['LEVEL_DATABASE_NOT_OPEN'])
    })

    it('T-RET-02 持久化之保留訊息紀錄無法解碼: 訂閱不使行程結束, broker-error收到解碼錯誤, 其後訂閱與發布照常', async function() {
        let r = await runChild('bad-record', `${dir}/bad`)
        assertNoCrash(r)
        assert.deepStrictEqual(r.obs.errors, [{ code: null, message: 'Invalid type: 0xc1' }])
        assert.strictEqual(r.obs.got, 1, '讀取失敗後發布至已訂閱主題須仍收到')
    })

    it('T-RET-03 無任何事件監聽者時讀取失敗亦不使行程結束', async function() {
        let r = await runChild('bad-record-silent', `${dir}/silent`)
        assertNoCrash(r)
        assert.ok(r.obs.readDone >= 1, '須確實讀取過保留訊息')
        assert.strictEqual(r.obs.got, 1, '讀取失敗後發布至已訂閱主題須仍收到')
    })

    it('T-RET-04 aedes持久化之兩種保留訊息串流(createRetainedStream, createRetainedStreamCombi)之錯誤皆以broker-error交出同一錯誤物件', async function() {
        let storage = `${dir}/api`
        let db = new Level(storage)
        await db.put('retained:bad/record', Buffer.from([0xc1]), { valueEncoding: 'buffer' })
        await db.close()
        let capB = captureBroker()
        let srv = null
        try {
            srv = await startServer({ port, host, storage, tokens: [token] })
            let broker = await capB.ready()
            let got = []
            srv.wps.on('broker-error', (err) => got.push(err))
            let drain = async(stream) => {
                for await (let packet of stream) {
                    assert.fail(`不應讀到紀錄: ${packet.topic}`)
                }
            }
            let calls = {
                createRetainedStream: () => broker.persistence.createRetainedStream('#'),
                createRetainedStreamCombi: () => broker.persistence.createRetainedStreamCombi(['a/#', 'b']),
            }
            for (let [name, call] of Object.entries(calls)) {
                got.length = 0
                let err = await expectReject(drain(call()), 15000, name)
                assert.strictEqual(err.message, 'Invalid type: 0xc1', name)
                assert.strictEqual(got.length, 1, `${name}須以broker-error交出一次`)
                assert.strictEqual(got[0], err, `${name}之broker-error須為原錯誤物件`)
            }
        }
        finally {
            capB.restore()
            if (srv) {
                await srv.wps.clear()
            }
        }
    })

    it('T-RET-05 行為保持: 保留訊息照常送達訂閱者(含多個過濾式之一次訂閱), 無broker-error', async function() {
        let srv = await startServer({ port, host, storage: `${dir}/keep`, tokens: [token] })
        let publisher = null
        let subscriber = null
        try {
            let open = (clientId) => new Promise((resolve, reject) => {
                let c = mqtt.connect(`mqtt://${host}:${port}`, { clientId, username: token, reconnectPeriod: 0 })
                c.once('connect', () => resolve(c))
                c.once('error', reject)
            })
            publisher = await guardPm(open('ret-keep-pub'), 15000, 'publisher連線')
            await publisher.publishAsync('k/one', 'v1', { qos: 1, retain: true })
            await publisher.publishAsync('m/two', 'v2', { qos: 1, retain: true })
            subscriber = await guardPm(open('ret-keep-sub'), 15000, 'subscriber連線')
            let got = []
            let pm = new Promise((resolve) => {
                subscriber.on('message', (topic, payload, packet) => {
                    got.push({ topic, payload: payload.toString(), retain: packet.retain })
                    if (got.length === 2) {
                        resolve()
                    }
                })
            })
            await subscriber.subscribeAsync(['k/#', 'm/+'], { qos: 1 })
            await guardPm(pm, 15000, '收到兩則保留訊息')
            assert.deepStrictEqual(
                got.sort((a, b) => a.topic.localeCompare(b.topic)),
                [{ topic: 'k/one', payload: 'v1', retain: true }, { topic: 'm/two', payload: 'v2', retain: true }]
            )
            assert.deepStrictEqual(srv.errors.filter((e) => e.type === 'broker-error'), [])
        }
        finally {
            if (publisher) {
                await publisher.endAsync(true)
            }
            if (subscriber) {
                await subscriber.endAsync(true)
            }
            await srv.wps.clear()
        }
    })

    it('T-RET-06 訂閱多個重疊之過濾式者, 保留訊息於訂閱時對每個相符之過濾式各送一次(同一次訂閱或分次訂閱皆同), 其後之一般發布只送一次', async function() {
        let srv = await startServer({ port, host, storage: `${dir}/overlap`, tokens: [token] })
        let conns = []
        try {
            let open = async(clientId) => {
                let c = await guardPm(new Promise((resolve, reject) => {
                    let c = mqtt.connect(`mqtt://${host}:${port}`, { clientId, username: token, reconnectPeriod: 0 })
                    conns.push(c)
                    c.once('connect', () => resolve(c))
                    c.once('error', reject)
                }), 15000, `${clientId}連線`)
                let got = []
                let waits = []
                c.on('message', (topic, payload, packet) => {
                    got.push([payload.toString(), packet.retain, packet.qos])
                    waits.splice(0).forEach((f) => f())
                })
                //收到內容為v之訊息為止
                let until = async(v) => {
                    while (!got.some(([p]) => p === v)) {
                        await guardPm(new Promise((resolve) => waits.push(resolve)), 15000, `${clientId}收到${v}`)
                    }
                }
                return { c, got, until }
            }
            let pub = await open('ret-ov-pub')
            await pub.c.publishAsync('k/x', 'kept', { qos: 1, retain: true })
            let once = await open('ret-ov-once')
            let each = await open('ret-ov-each')
            await once.c.subscribeAsync({ 'k/#': { qos: 2 }, 'k/+': { qos: 1 }, 'k/x': { qos: 2 }, 'end': { qos: 1 } })
            for (let topic of ['k/#', 'k/+', 'k/x', 'end']) {
                await each.c.subscribeAsync(topic, { qos: 2 })
            }
            await pub.c.publishAsync('k/x', 'live', { qos: 1 })
            await pub.c.publishAsync('end', 'end', { qos: 1 })
            for (let [name, { got, until }] of Object.entries({ 同一次訂閱: once, 分次訂閱: each })) {
                await until('end')
                assert.deepStrictEqual(got.filter(([v]) => v === 'kept'), Array(3).fill(['kept', true, 1]), name)
                assert.deepStrictEqual(got.filter(([v]) => v !== 'kept'), [['live', false, 1], ['end', false, 1]], name)
            }
            assert.deepStrictEqual(srv.errors, [])
        }
        finally {
            for (let c of conns) {
                await c.endAsync(true)
            }
            await srv.wps.clear()
        }
    })

})
