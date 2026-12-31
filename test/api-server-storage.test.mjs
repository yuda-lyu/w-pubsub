import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import { getTmpDir, cleanDir, guardPm } from './tools/pubsubTestHelper.mjs'


//整合測試(本機起broker與client, 不連外): opt.storage之相對路徑於建構當下定案, 其後呼叫端切換工作目錄不影響, 對應規則帳本R-ARCH-06
//於子行程(test/tools/childStorageCwd.mjs)執行: 切換工作目錄及於整個行程
const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tools', 'childStorageCwd.mjs')


//runChild, 執行子行程情境, 回傳{ code, obs, stderr }, obs為RESULT行之內容(無該行則null)
function runChild(args) {
    return new Promise((resolve, reject) => {
        let cp = spawn(process.execPath, [CHILD, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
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


//snapDir, 資料夾內全部檔案之相對路徑、修改時間與內容(base64)
function snapDir(fd) {
    return fs.readdirSync(fd, { recursive: true, withFileTypes: true })
        .filter((d) => d.isFile())
        .map((d) => path.join(d.parentPath, d.name))
        .sort()
        .map((fp) => [path.relative(fd, fp), fs.statSync(fp).mtimeMs, fs.readFileSync(fp).toString('base64')])
}


describe('api-server-storage', function() {

    this.timeout(60000)

    let dir = getTmpDir('api-server-storage')

    before(function() {
        cleanDir(dir)
    })

    after(function() {
        cleanDir(dir)
    })

    //名稱, opt.storage(null為未給), 資料庫相對於甲夾之位置
    let cases = [
        ['./data', () => './data', 'data'],
        ['data/sub', () => 'data/sub', 'data/sub'],
        ['../a/data', () => '../a/data', 'data'],
        ['未給', () => null, '_db'],
        ['絕對路徑', (fdA) => path.join(fdA, 'data'), 'data'],
    ]

    for (let [i, [name, getStorage, fdRel]] of cases.entries()) {
        it(`T-STORAGE-01[${name}]: 於甲夾建構後立即切換工作目錄至乙夾, 資料庫仍建於甲夾, 乙夾內之同名資料夾逐位不變`, async function() {
            let fdA = path.join(dir, `${i}`, 'a')
            let fdOther = path.join(dir, `${i}`, 'b')
            let fdB = path.join(fdOther, 'c') //較甲夾深一層, 使含..之相對路徑於兩處指向不同位置
            let storage = getStorage(fdA)
            let rel = storage === null ? './_db' : storage
            let fdWrong = path.isAbsolute(rel) ? path.join(fdB, fdRel) : path.resolve(fdB, rel) //以乙夾為準時之位置
            for (let fd of [fdA, fdB, fdWrong]) {
                fs.mkdirSync(fd, { recursive: true })
            }
            fs.writeFileSync(path.join(fdWrong, 'CURRENT'), 'not a database')
            fs.writeFileSync(path.join(fdB, 'other.txt'), 'other')
            let before = snapDir(fdOther)

            let r = await guardPm(runChild([fdA, fdB, storage === null ? '-' : storage]), 50000, '子行程')
            assert.equal(r.code, 0, `child exit ${r.code}: ${JSON.stringify(r.obs)} ${r.stderr.slice(0, 2000)}`)
            assert.deepEqual(r.obs, { cwd: '', got: 'v', errors: [], clearRes: { ok: null } })

            assert.match(fs.readFileSync(path.join(fdA, fdRel, 'CURRENT'), 'utf8'), /^MANIFEST-\d+\n$/, '甲夾內為LevelDB之資料庫')
            assert.equal(before.length, 2)
            assert.deepEqual(snapDir(fdOther), before)
            assert.deepEqual(fs.readdirSync(fdA), [fdRel.split('/')[0]], '甲夾內無其他產物')
        })
    }

})
