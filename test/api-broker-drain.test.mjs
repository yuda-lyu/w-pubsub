import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import { getTmpDir, cleanDir, guardPm } from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): 大量待派發之訊息一次排空時行程不結束, 對應規則帳本R-BROKER-13
//於子行程(test/tools/childDrain.mjs, 不掛uncaughtException處理器, 堆積上限512MB)執行, 以離開碼與RESULT行斷言
const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tools', 'childDrain.mjs')


//runChild, 執行子行程情境, 回傳{ code, obs, stderr }, obs為RESULT行之內容(無該行則null)
function runChild(dir, n) {
    return new Promise((resolve, reject) => {
        let cp = spawn(process.execPath, ['--max-old-space-size=512', CHILD, dir, String(n)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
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


describe('api-broker-drain', function() {

    this.timeout(60000)

    let dir = getTmpDir('api-broker-drain')

    before(function() {
        cleanDir(dir)
        fs.mkdirSync(dir, { recursive: true })
    })

    after(function() {
        cleanDir(dir)
    })

    //依賴之mqemitter以遞迴排空者, 約2500則即堆疊溢位而使行程結束(離開碼1); 取其2倍
    it('T-DRAIN-01: 派發名額被不讀取資料之訂閱者占滿期間累積5000則待派發之訊息, 該訂閱者中斷時一次排空: 行程不結束, 不發broker-error, 其後照常收發且clear()正常返回', async function() {
        let r = await guardPm(runChild(dir, 5000), 50000, '子行程')
        assert.equal(r.code, 0, `child exit ${r.code}: ${r.stderr.slice(0, 2000)}`)
        assert.ok(r.obs.nQueued >= 5000, `前提: 至少5000則排隊, 實得${r.obs.nQueued}(另含連線事件之訊息)`)
        assert.deepEqual({ ...r.obs, nQueued: null }, { n: 5000, nQueued: null, nLeft: 0, acked: true, after: 'ok', errors: [], clearRes: { ok: null } })
    })

})
