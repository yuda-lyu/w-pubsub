import mqtt from 'mqtt'
import WPubsubClientComu from '../../src/WPubsubClientComu.mjs'
import { guardPm, waitEvent, waitServerSubscribed } from './pubsubTestHelper.mjs'
import { startCutProxy } from './cutProxy.mjs'


//已了結之請求不再送出之時序格(規則帳本R-COMU-10): 使請求停在指定階段時斷線, 依指定之原因了結, 重連後以後續請求為屏障, 回報伺服器端收到該請求之次數
//各格自有轉送、呼叫端與輸入值, 可於同一行程內同時執行
//
//stage, 斷線時請求所處之階段:
//  offline: 斷線之後才呼叫(等待上線中); subscribe: 收件主題之訂閱已送出而未獲確認; gap: 收件主題已訂閱, 請求尚未交給mqtt.js;
//  dead-stream: 於連線已銷毀而尚未通知斷線時交給mqtt.js; publish-lost: 已送出, PUBLISH未到達伺服器端; pubrec-lost: PUBLISH已到達, PUBREC未送達;
//  pubrel-lost: PUBREC已收到, PUBREL未到達; pubcomp-lost: PUBREL已到達, PUBCOMP未送達; response: 已確認, 等待回應
//session: 'none'(未給clientId, 重連後無session)、'kept'(給clientId, 重連後保留)
//reason: 'wait'(不使其了結)、'timeout'(離線期間逾時)、'timeout-online'(斷線前即逾時)、'clear'(離線期間clear())
let stages = ['offline', 'subscribe', 'gap', 'dead-stream', 'publish-lost', 'pubrec-lost', 'pubrel-lost', 'pubcomp-lost', 'response']
let sessions = ['none', 'kept']
let reasons = ['wait', 'timeout', 'timeout-online', 'clear']


//msTimeout, 逾時各格之請求逾時: 須長於到達指定階段所需(未及到達者由runCell拋GUARD)
let msTimeout = 5000


//listCells, 全部格; 斷線前即逾時者無offline、gap、dead-stream(三者之定義即為斷線當下或其後才等待)
function listCells() {
    let r = []
    for (let session of sessions) {
        for (let reason of reasons) {
            for (let stage of stages) {
                if (reason === 'timeout-online' && ['offline', 'gap', 'dead-stream'].includes(stage)) {
                    continue
                }
                r.push({ session, reason, stage, key: `${session}/${reason}/${stage}` })
            }
        }
    }
    return r
}


//captureClient, 取得建構f()期間所建立之mqtt.js用戶端
function captureClient(f) {
    let client = null
    let orig = mqtt.MqttClient.prototype.connect
    mqtt.MqttClient.prototype.connect = function(...args) {
        client = this
        return orig.apply(this, args)
    }
    try {
        return { wpc: f(), client }
    }
    finally {
        mqtt.MqttClient.prototype.connect = orig
    }
}


//startProvider, 提供服務者: 執行紀錄存於inputs; 輸入為ghost-開頭者扣住回應, 直到release(輸入)
async function startProvider(srv, opt, serviceName) {
    let wpc = new WPubsubClientComu(serviceName, ['f'], { ...opt, clientId: `${serviceName}-provider`, timeReconnect: 100 })
    let inputs = []
    let held = []
    let watchers = new Set()
    wpc.on('procFun', ({ input, pm }) => {
        inputs.push(input)
        if (String(input).startsWith('ghost-')) {
            held.push({ input, f: () => pm.resolve(input) })
        }
        else {
            pm.resolve(input)
        }
        for (let w of [...watchers]) {
            w()
        }
    })
    await waitServerSubscribed(srv, `${serviceName}-provider`, `${serviceName}:f`)
    return {
        wpc,
        inputs,
        waitInput: (input) => guardPm(new Promise((resolve) => {
            let w = () => {
                if (inputs.includes(input)) {
                    watchers.delete(w)
                    resolve()
                }
            }
            watchers.add(w)
            w()
        }), 15000, `提供者收到${input}`),
        release: (input) => {
            for (let h of held.filter((x) => x.input === input)) {
                h.f()
            }
        },
    }
}


let nCell = 0


//runCell, 執行一格, 回傳{ value(請求之結果, 拒絕者為`reject <值>`), nBefore(斷線時伺服器端已收到之次數), nServer(最終伺服器端收到該請求之次數), nExec(提供者執行次數) }
async function runCell({ srv, provider, serviceName, opt, stage, session, reason }) {
    let id = `${++nCell}`
    let ghost = `ghost-${id}`
    let topic = `${serviceName}:f`
    let proxy = await startCutProxy(opt.port)
    let { wpc: req, client } = captureClient(() => new WPubsubClientComu('', [], {
        ...opt,
        port: proxy.port,
        timeReconnect: 50,
        ...(session === 'kept' ? { clientId: `cell-${serviceName}-${id}` } : {}),
    }))
    let count = () => srv.events.filter((e) => e.type === 'publish' && e.topic === topic && e.payload && e.payload.input === ghost).length
    let done = false
    let bBeforeCut = reason === 'timeout-online'
    let call = () => req.reqServiceFunc(serviceName, 'f', ghost, { timeout: reason === 'timeout' || bBeforeCut ? msTimeout : 60000 })
        .then((r) => (r === ghost ? 'ok' : r), (err) => `reject ${err instanceof Error ? `Error(${err.message})` : err}`)
        .then((r) => {
            done = true
            return r
        })

    try {
        await waitEvent(req, 'connect', { ms: 15000 })
        if (stage !== 'subscribe') {
            await guardPm(req.reqServiceFunc(serviceName, 'f', `first-${id}`), 15000, '第1次請求')
        }

        //使請求停在stage
        let pm = null
        let pmClose = waitEvent(req, 'close', { ms: 15000 })
        if (stage === 'offline') {
            proxy.cut()
            await pmClose
            pm = call()
        }
        else if (stage === 'subscribe') {
            proxy.pass('down', false)
            pm = call()
            await proxy.waitDrop('down')
        }
        else if (stage === 'gap') {
            pm = call()
            client.stream.emit('close') //同一輪內即通知斷線, 先於請求之後續微任務
        }
        else if (stage === 'dead-stream') {
            pm = call()
            client.stream.destroy()
        }
        else if (stage === 'publish-lost') {
            proxy.pass('up', false)
            pm = call()
            await proxy.waitDrop('up')
        }
        else if (stage === 'pubrec-lost') {
            proxy.pass('down', false)
            pm = call()
            await proxy.waitDrop('down')
            await provider.waitInput(ghost)
        }
        else if (stage === 'pubrel-lost' || stage === 'pubcomp-lost') {
            let dir = stage === 'pubrel-lost' ? 'up' : 'down'
            let h = (packet) => { //mqtt.js派發packetreceive後才回覆PUBREL
                if (packet.cmd === 'pubrec') {
                    client.off('packetreceive', h)
                    proxy.pass(dir, false)
                }
            }
            client.on('packetreceive', h)
            pm = call()
            await proxy.waitDrop(dir)
            await provider.waitInput(ghost)
        }
        else {
            let pmAck = waitEvent(client, 'packetreceive', { pred: (packet) => packet.cmd === 'pubcomp', ms: 15000 })
            pm = call()
            await pmAck
            await provider.waitInput(ghost)
        }
        if (bBeforeCut) {
            await guardPm(pm, 15000, '斷線前逾時')
        }
        else if (done) {
            throw new Error('GUARD(請求於斷線前即已了結)')
        }

        //斷線並維持離線
        proxy.cut()
        await pmClose
        let nBefore = count()

        //了結
        if (reason === 'timeout') {
            await guardPm(pm, 15000, '離線期間逾時')
        }
        else if (reason === 'clear') {
            await guardPm(req.clear(), 15000, 'clear')
        }

        //重連, 以後續請求為屏障(clear()者不再重連, 另起用戶端為屏障)
        let c = req
        if (reason === 'clear') {
            proxy.restore()
            c = new WPubsubClientComu('', [], opt)
        }
        else {
            let pmConnect = waitEvent(req, 'connect', { ms: 15000 })
            proxy.restore()
            await pmConnect
        }
        try {
            for (let name of [`barrier-${id}`, `barrier2-${id}`]) {
                let r = await guardPm(c.reqServiceFunc(serviceName, 'f', name), 15000, '屏障')
                if (r !== name) {
                    throw new Error(`GUARD(屏障之回應為${r})`)
                }
                provider.release(ghost)
                await guardPm(pm, 15000, '請求之結果')
            }
            return { value: await pm, nBefore, nServer: count(), nExec: provider.inputs.filter((x) => x === ghost).length }
        }
        finally {
            if (c !== req) {
                await guardPm(c.clear(), 15000, '屏障用戶端之clear')
            }
        }
    }
    finally {
        provider.release(ghost)
        await guardPm(req.clear(), 15000, '呼叫端之clear')
        await proxy.close()
    }
}


//runCells, 至多同時limit格(多數時間在等逾時, 故逾時各格排在最前而同時等待), 回傳Map(key → 結果, 失敗者為{ err })
async function runCells(cells, param, limit = 16) {
    let r = new Map()
    let isWait = (cell) => (cell.reason.startsWith('timeout') ? 0 : 1)
    let rest = [...cells].sort((a, b) => isWait(a) - isWait(b))
    let work = async() => {
        while (rest.length > 0) {
            let cell = rest.shift()
            try {
                r.set(cell.key, await runCell({ ...param, ...cell }))
            }
            catch (err) {
                r.set(cell.key, { err })
            }
        }
    }
    await Promise.all(Array.from({ length: limit }, work))
    return r
}


export {
    listCells,
    captureClient,
    startProvider,
    runCells
}
