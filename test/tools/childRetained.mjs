import { Level } from 'level'
import WPubsubClient from '../../src/WPubsubClient.mjs'
import WPubsubServer from '../../src/WPubsubServer.mjs'
import { startServer, startClientConnected, waitEvent } from './pubsubTestHelper.mjs'
import { bindLoopback, getFreePort, settle, armSafety, finish } from './childCommon.mjs'


//childRetained, 供api-retained-error.test.mjs以子行程執行: 本行程不掛uncaughtException與unhandledRejection之處理器, 故任何逃逸之錯誤皆表現為行程結束(離開碼不為0, 無RESULT行);
//情境結束後印一行RESULT <json>
//用法: node childRetained.mjs <scene> <dir>
//  clear-race: 扣住保留訊息之讀取, 訂閱後即clear()伺服器, 再放行讀取(資料庫已關)
//  bad-record: 持久化目錄先寫入一筆無法解碼之保留訊息紀錄, 啟動伺服器後訂閱
//  bad-record-silent: 同bad-record, 但伺服器無任何事件監聽者

let scene = process.argv[2]
let dir = process.argv[3]
let url = 'mqtt://127.0.0.1'
let host = '127.0.0.1'
let token = 'token-for-retained'

//本檔建立之net.Server只綁127.0.0.1(測試不連外)
bindLoopback()

let obs = { scene, held: 0, readDone: 0, clearRes: null, errors: [], got: null }
armSafety(() => obs)

//保留訊息之資料庫讀取(key前綴retained:): 記錄讀取之開始與結束, gate非null者讀取前先等待放行
let gate = null
let onHeld = null
let onDone = null
let pmHeld = new Promise((resolve) => {
    onHeld = resolve
})
let pmDone = new Promise((resolve) => {
    onDone = resolve
})
let origValues = Level.prototype.values
Level.prototype.values = function(opts) {
    if (typeof opts?.gte !== 'string' || !opts.gte.startsWith('retained:')) {
        return origValues.call(this, opts)
    }
    let self = this
    return (async function*() {
        obs.held++
        onHeld()
        try {
            if (gate) {
                await gate
            }
            yield * origValues.call(self, opts)
        }
        finally {
            obs.readDone++
            onDone()
        }
    })()
}

//brief, broker-error之拒絕值摘要
let brief = (err) => ({ code: err?.code ?? null, message: String(err?.message) })

let scenes = {

    'clear-race': async() => {
        let release = null
        gate = new Promise((resolve) => {
            release = resolve
        })
        let port = await getFreePort()
        let srv = await startServer({ port, host, storage: `${dir}/db`, tokens: [token] })
        let c = await startClientConnected({ url, port, token, clientId: 'ret-race', timeReconnect: 200 })
        await c.wpc.subscribe('a/b', 1)
        await pmHeld
        await c.wpc.clear()
        obs.clearRes = await settle(srv.wps.clear(), 20000)
        //clear()已返回(資料庫已關), 放行保留訊息之讀取, 等broker-error
        let pmErr = settle(waitEvent(srv.wps, 'broker-error', { ms: 8000 }), 10000)
        release()
        await pmErr
        obs.errors = srv.errors.filter((e) => e.type === 'broker-error').map((e) => brief(e.err))
    },

    'bad-record': async() => {
        await writeBadRecord()
        let port = await getFreePort()
        let srv = await startServer({ port, host, storage: `${dir}/db`, tokens: [token] })
        let pmErr = waitEvent(srv.wps, 'broker-error', { ms: 15000, desc: '保留訊息讀取失敗' })
        let c = await startClientConnected({ url, port, token, clientId: 'ret-bad', timeReconnect: 200 })
        await c.wpc.subscribe('a/b', 1)
        await pmErr
        await useAfterError(c, port)
        await c.wpc.clear()
        obs.clearRes = await settle(srv.wps.clear(), 20000)
        obs.errors = srv.errors.filter((e) => e.type === 'broker-error').map((e) => brief(e.err))
    },

    'bad-record-silent': async() => {
        await writeBadRecord()
        let port = await getFreePort()
        let wps = new WPubsubServer({ port, host, storage: `${dir}/db`, tokens: [token] })
        await waitEvent(wps, 'server-listen')
        let c = await startClientConnected({ url, port, token, clientId: 'ret-silent', timeReconnect: 200 })
        await c.wpc.subscribe('a/b', 1)
        await pmDone
        await new Promise((resolve) => setImmediate(resolve)) //讀取結束後, 串流之error於其後之tick發出
        await useAfterError(c, port)
        await c.wpc.clear()
        obs.clearRes = await settle(wps.clear(), 20000)
    },

}

//writeBadRecord, 於持久化目錄寫入一筆無法解碼(msgpack保留位元組0xc1)之保留訊息紀錄
async function writeBadRecord() {
    let db = new Level(`${dir}/db`)
    await db.put('retained:bad/record', Buffer.from([0xc1]), { valueEncoding: 'buffer' })
    await db.close()
}

//useAfterError, 讀取失敗後訂閱與發布照常: 發布至已訂閱之主題並收到
async function useAfterError(c, port) {
    let publisher = new WPubsubClient({ url, port, token, clientId: 'ret-pub', timeReconnect: 200 })
    publisher.on('error', () => {})
    let pm = c.inbox.waitMatch((m) => m.message === 'alive', 15000)
    await publisher.publish('a/b', 'alive', 1)
    let msgs = await pm
    obs.got = msgs.filter((m) => m.message === 'alive').length
    await publisher.clear()
}

await scenes[scene]()
await finish(obs)
