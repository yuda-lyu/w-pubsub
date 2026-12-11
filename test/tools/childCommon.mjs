import net from 'net'
import { guardPm } from './pubsubTestHelper.mjs'


//childCommon, 供各子行程工具(childLongTopic.mjs、childLongToken.mjs)共用: 子行程於Node預設行為下(不攔截uncaughtException與unhandledRejection)執行一情境, 最後印一行RESULT <json>


//bindLoopback, 使本行程建立之net.Server只綁127.0.0.1(測試不連外); 子行程啟動時呼叫一次
function bindLoopback() {
    let origListen = net.Server.prototype.listen
    net.Server.prototype.listen = function(p, ...args) {
        if (typeof p === 'number' && !args.some((a) => typeof a === 'string')) {
            let cb = args.find((a) => typeof a === 'function')
            return origListen.call(this, p, '127.0.0.1', ...(cb ? [cb] : []))
        }
        return origListen.call(this, p, ...args)
    }
}


//getFreePort, 取一個無人使用之埠(只綁127.0.0.1)
function getFreePort() {
    return new Promise((resolve, reject) => {
        let s = net.createServer()
        s.once('error', reject)
        s.listen(0, () => {
            let p = s.address().port
            s.close(() => resolve(p))
        })
    })
}


//settle, 呼叫之結果: ok(值)或err(拒絕值之文字); 逾時記pending(僅防懸置, 由父行程斷言)
function settle(pm, ms = 5000) {
    return guardPm(pm, ms, 'child').then(
        (v) => ({ ok: v === undefined ? null : v }),
        (e) => (e instanceof Error && e.message.startsWith('GUARD(') ? { pending: true } : { err: String(e && e.message ? e.message : e) })
    )
}


//finish, 安全上限與收尾: 仍有未釋放之資源而不結束時以代碼3結束(unref之計時器不撐住行程); 情境結束後讓可能之uncaughtException與unhandledRejection先行發生, 再印RESULT行並以代碼0結束
//getObs回傳目前之觀察物件(安全上限到時一併印出hang: true)
function armSafety(getObs, ms = 40000) {
    setTimeout(() => {
        process.stdout.write(`RESULT ${JSON.stringify({ ...getObs(), hang: true })}\n`, () => process.exit(3))
    }, ms).unref()
}


async function finish(obs) {
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    process.stdout.write(`RESULT ${JSON.stringify(obs)}\n`, () => process.exit(0))
}


export {
    bindLoopback,
    getFreePort,
    settle,
    armSafety,
    finish
}
