import { Aedes } from 'aedes'
import aedesPersistenceLevel from 'aedes-persistence-level'
import net from 'net'
import { Level } from 'level'
import get from 'lodash-es/get.js'
import isestr from 'wsemi/src/isestr.mjs'
import iseobj from 'wsemi/src/iseobj.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import chkValues from 'wsemi/src/chkValues.mjs'
import cstr from 'wsemi/src/cstr.mjs'
import j2o from 'wsemi/src/j2o.mjs'
import evem from 'wsemi/src/evem.mjs'
import evEmit from 'wsemi/src/evEmit.mjs'


//copyTokens, 逐元素檢測token白名單(須全為非空字串, 稀疏陣列之缺漏位置與存取器元素亦不合), 回傳檢測當下之副本; 不合者拋固定訊息(只帶索引, 不帶值)
function copyTokens(tokens) {
    let r = chkValues(tokens, 'S1', 'opt.tokens')
    if (!r.ok) {
        throw new Error(r.msg)
    }
    return r.vs
}


/**
 * 建立一個支援 Token 驗證與 LevelDB 持久化儲存的 MQTT Server
 *
 * 建構為同步, 內部非同步啟動 aedes broker(須Node.js 22.19以上); 埠於建構時即開始監聽, 連線待broker就緒才處理.
 * broker啟動失敗(如storage被他處占用)以'broker-error'事件通知; clear()依序關閉broker, server與LevelDB.
 * broker只接受MQTT 3.1.1(與3.1)之連線, MQTT 5之連線以CONNACK returnCode 1(Unacceptable protocol version)拒絕.
 * 每一連線可訂閱之相異topic filter數上限為opt.maxSubscriptions(預設1000, 0為不限); 超過者該filter之SUBACK回128(用戶端之subscribe()以Error reject), 同一次訂閱之其餘filter照常生效,
 * 'subscribe'事件之subscriptions含被拒者(qos為128). 已持久化之訂閱於重連還原時不受上限限制.
 *
 * 事件監聽器(server-listen, server-error, broker-error, client-in, client-out, client-error, subscribe, publish)彼此隔離: 一個監聽器同步拋錯或其回傳之Promise被reject(如async監聽器), 其餘監聽器照呼叫, 伺服端照常運作.
 * 有'error'監聽者時, 拋出值以{ fun: 'listener', name, msg, args }交給它; 否則只以console.error輸出安全摘要{ errType, errCode }(不含訊息).
 *
 * opt須為一般物件(原型為Object.prototype或null), 只讀其自有屬性.
 * 各鍵(監聽埠opt.port、監聽位址opt.host、寫入目標opt.storage、安全相關opt.tokens與opt.maxSubscriptions)給了而無效, 或opt本身非一般物件, 建構即同步拋出Error, 先於開啟資料庫與監聽.
 * 'server-listen'事件之內容為{ port, address }, address為實際之監聽位址(net.Server之address(): { address, family, port }).
 *
 * @param {Object} [opt={}] - 設定參數物件
 * @param {Number|String} [opt.port=8080] - 要監聽的 TCP 連接埠, 整數1~65535(可為數字字串), 給了而無效即拒絕建構
 * @param {String} [opt.host] - 監聽位址(如'127.0.0.1'只接受本機連線), 非空字串, 給了而無效即拒絕建構; 未給(undefined、null)則監聽全部介面; 位址不存在於本機時以'server-error'事件通知
 * @param {String} [opt.storage='./_db'] - 持久化資料儲存目錄 (LevelDB 路徑), 非空字串, 給了而無效即拒絕建構
 * @param {Array} [opt.tokens=[]] - 可接受的連線 token 列表(非空字串之陣列)；未給或空陣列則允許所有連線；給了而非非空字串之陣列(如字串、['']、[undefined])即拒絕建構；白名單與是否驗證於建構時定案, 其後改寫該陣列不影響
 * @param {Number|String} [opt.maxSubscriptions=1000] - 每一連線可訂閱之相異topic filter數上限, 非負整數(可為數字字串), 0為不限, 給了而無效即拒絕建構; WPubsubClientComu之每一連線訂閱數為funcs之數目加1(收件topic)
 * @throws {Error} opt本身非一般物件、opt.port、opt.host、opt.storage、opt.tokens或opt.maxSubscriptions給了而無效
 * @returns {Object} - Aedes broker 實例物件
 * @example
 *
 * import w from 'wsemi'
 * import WPubsubServer from './src/WPubsubServer.mjs'
 *
 * let test = () => {
 *     let pm = w.genPm()
 *
 *     let ms = []
 *
 *     let opt = {
 *         port: 8080,
 *         storage: './_db',
 *         tokens: ['token-for-test'],
 *     }
 *     let wps = new WPubsubServer(opt)
 *     wps.on('server-listen', (msg) => {
 *         console.log('server-listen', msg)
 *         ms.push({ 'server-listen': msg })
 *     })
 *     wps.on('client-in', (clientId) => {
 *         console.log('client-in', clientId)
 *         ms.push({ 'client-in': clientId })
 *     })
 *     wps.on('client-out', (clientId) => {
 *         console.log('client-out', clientId)
 *         ms.push({ 'client-out': clientId })
 *     })
 *     wps.on('subscribe', (clientId, subscriptions) => {
 *         console.log('subscribe', clientId, subscriptions)
 *         ms.push({ 'subscribe': clientId, 'subscriptions': JSON.stringify(subscriptions) })
 *     })
 *     wps.on('publish', (clientId, topic, payload, qos) => {
 *         console.log('publish', clientId, topic, payload, qos)
 *         ms.push({ 'publish': clientId, topic, 'payload': payload, qos })
 *     })
 *     wps.on('server-error', (err) => {
 *         console.log('server-error', err)
 *     })
 *     wps.on('broker-error', (err) => {
 *         console.log('broker-error', err)
 *     })
 *     wps.on('client-error', (clientId, err) => {
 *         console.log('client-error', clientId, err)
 *     })
 *
 *     setTimeout(async () => {
 *         await wps.clear()
 *         console.log('ms', ms)
 *         pm.resolve(ms)
 *     }, 6000)
 *
 *     return pm
 * }
 * await test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 * // => ms [
 * //   { 'server-listen': { port: 8080, address: { address: '::', family: 'IPv6', port: 8080 } } },
 * //   { 'client-in': 'id-for-client' },
 * //   {
 * //     subscribe: 'id-for-client',
 * //     subscriptions: '[{"topic":"task","qos":2}]'
 * //   },
 * //   { publish: 'id-for-client', topic: 'task', payload: 'result', qos: 2 },
 * //   { 'client-out': 'id-for-client' }
 * // ]
 *
 */
function WPubsubServer(opt = {}) {

    //keyMsg
    let keyMsg = '__msg__'

    //rd, opt之讀取(opt須為一般物件、只讀自有屬性且每鍵只取一次), 全部檢測先於任何副作用(開啟資料庫、監聽)
    //各鍵皆決定服務開在何處、寫入何處或誰可連線, 以嚴格讀取, 給了而無效即拋錯拒絕建構
    let rd = getOptReader('w-pubsub WPubsubServer', opt)

    //port, 監聽埠, 給了而無效即拒絕建構(改用預設會使服務開在另一埠)
    let port = rd.strictInt('port', 8080, { use: 'port' }, 'an integer from 1 to 65535')

    //host, 監聽位址, 給了而非非空字串即拒絕建構(改用預設會使服務開在全部介面); 未給則監聽全部介面
    let host = rd.strict('host', '', isestr, 'a non-empty string')

    //storage, 寫入目標, 給了而非非空字串即拒絕建構(改用預設會使持久化資料靜默寫往他處)
    let storage = rd.strict('storage', './_db', isestr, 'a non-empty string') //LevelDB路徑

    //tokens, 安全相關: 空陣列代表不驗證、全部放行, 故給了而非「非空字串之陣列」即拒絕建構, 不得改用預設
    //可用的合法 Token 列表取檢測當下之副本, 是否驗證與查詢皆只用此副本(建構後呼叫端改寫其陣列不影響)
    let stTokens = new Set(copyTokens(rd.strict('tokens', [], Array.isArray, 'an array of non-empty strings')))

    //maxSubscriptions, 每一連線可訂閱之相異topic filter數上限(aedes之同名選項, 0為不限), 超過者該filter之SUBACK回128, 同一封包內其餘照常;
    //aedes預設0(不限), 單一連線可用大量filter耗盡記憶體與持久化空間(GHSA-7rcr-g932-x8pv), 本套件預設1000. 安全相關, 給了而非非負整數即拒絕建構
    let maxSubscriptions = rd.strictInt('maxSubscriptions', 1000, { min: 0 }, 'a non-negative integer')

    //ev
    let ev = evem()

    //emit, 對外事件一律由此派發(wsemi evEmit): 逐一呼叫監聽器, 一個監聽器同步拋錯或其回傳之Promise被reject, 不影響其後之監聽器與broker、server之處理;
    //伺服端無error事件之契約, 出錯之通報用evEmit之預設(有error監聽者則emit('error', {fun:'listener', name, msg, args}), 否則診斷出口)
    let emit = (name, ...args) => {
        evEmit(ev, name, args, { tag: 'w-pubsub WPubsubServer' })
    }

    //db
    let db = new Level(storage)

    //persistenceInstance
    let persistenceInstance = aedesPersistenceLevel(db)

    //authenticate
    let authenticate = (client, username, password, callback) => {
        // console.log('authenticate', client.id, username, password)
        // console.log('client.id', client.id)
        // console.log('username', username)
        // console.log('password', password)

        //check
        if (stTokens.size === 0) {
            return callback(null, true)
        }

        //check
        if (!isestr(username)) {
            let err = new Error('missing token')
            err.returnCode = 4 // MQTT 3.1.1: "Connection Refused: bad username or password"
            return callback(err, false)
        }

        //token
        let token = cstr(username)

        //check
        if (stTokens.has(token)) {
            // console.log('client conn', `token[${token}]`, `client.id[${client.id}]`)
            return callback(null, true)
        }

        //err
        let err = new Error('invalid token')
        err.returnCode = 4
        // console.log('client deny', `token[${token}]`, `client.id[${client.id}]`)
        return callback(err, false)
    }

    //protectDedupe, 緩解aedes之派發去重缺陷(規則帳本R-BROKER-05; 2.1.0之lib/client.js dedupe仍在):
    //aedes以「已派發之最高brokerCounter」去重, 但brokerCounter於broker.publish起點指派, 其後才經持久化寫入(非同步)派發, 且QoS1之PUBACK先於發布;
    //同一發布者連續發布時, 前一則之寫入較慢而被後一則超車, 派發時其計數較小而被視為重複, 靜默丟棄(遺失).
    //改為以「已派發之計數集合」精確去重: 只丟棄真正重複者(同一訊息經重疊訂閱多次派發), 不丟棄計數較小而尚未派發者;
    //超出視窗(dedupeWindow)者不記錄, 寧可重複不遺失. 順序仍不保證(MQTT規範僅要求同一主題與QoS之送達順序, aedes於持久化寫入較慢時不維持, 見帳本).
    //須於連線最前(preConnect)掛接: aedes於registerClient之前即還原持久化訂閱, 其派發函數於訂閱建立時即被取用
    let dedupeWindow = 4096
    let wsProtected = new WeakSet()
    let protectDedupe = (client) => {
        if (wsProtected.has(client) || !client.duplicates) {
            return
        }
        wsProtected.add(client)

        let kpSeen = Object.create(null) //brokerId -> { max, set }
        let inner = false //deliverQoS於訊息降為QoS0時會同步再呼叫deliver0, 同一訊息不重複判定

        let wrap = (name) => {
            let orig = client[name]
            if (typeof orig !== 'function') {
                return
            }
            client[name] = (packet, cb) => {

                //無brokerId者(如保留訊息)aedes不去重; 內部再呼叫者已判定過
                let brokerId = packet && packet.brokerId
                if (!brokerId || inner) {
                    return orig(packet, cb)
                }

                //seen
                let counter = packet.brokerCounter
                let st = kpSeen[brokerId]
                if (!st) {
                    st = { max: 0, set: new Set() }
                    kpSeen[brokerId] = st
                }
                let dup = st.set.has(counter)
                if (!dup) {
                    st.set.add(counter)
                    if (counter > st.max) {
                        st.max = counter
                    }
                    if (st.set.size > dedupeWindow * 2) {
                        for (let c of st.set) {
                            if (c <= st.max - dedupeWindow) {
                                st.set.delete(c)
                            }
                        }
                    }
                }

                //調整aedes內建之最高水位, 使其放行未派發者(水位設為counter-1)並丟棄真正重複者(水位設為counter), 其餘處置(含清理持久化之佇列)仍由aedes執行
                client.duplicates[brokerId] = dup ? counter : counter - 1

                inner = true
                try {
                    return orig(packet, cb)
                }
                finally {
                    inner = false
                }
            }
        }
        wrap('deliverQoS')
        wrap('deliver0')
    }

    //preConnect
    let preConnect = (client, packet, callback) => {
        protectDedupe(client)
        //MQTT 5: 本broker只提供MQTT 3.1.1(與3.1); aedes 2.x起接受v5, 而持久化層不保留v5之屬性, 本套件之用戶端亦只用3.1.1.
        //aedes於preConnect拒絕即不回CONNACK地斷線, 於authenticate拒絕只得Not authorized(135); 改寫版本號使aedes以
        //「不支援之協定版本」(CONNACK returnCode 1, 與aedes 1.x相同)拒絕之
        if (packet.protocolVersion === 5) {
            packet.protocolVersion = 6
        }
        callback(null, true)
    }

    //broker, 於start內建立
    let broker = null

    //start, aedes須await Aedes.createBroker建立broker(持久化setup為async), 故broker啟動流程為非同步, 對外仍維持同步建構
    let start = async () => {

        //broker
        broker = await Aedes.createBroker({
            persistence: persistenceInstance,
            authenticate,
            preConnect,
            maxSubscriptions,
        })

        //客戶端連線
        broker.on('client', (client) => {
            // console.log('client in', `client.id[${client.id}]`)
            emit('client-in', client.id)

            //error
            client.on('error', (err) => {
                // console.error(`Client error [${client.id}]:`, err)
                emit('client-error', client.id, err)
            })

        })

        //客戶端訂閱
        broker.on('subscribe', (subscriptions, client) => {
            if (iseobj(client)) {
                // console.log('client subscribe', `client.id[${client.id}]`, `topics[${subscriptions.map(s => s.topic).join(', ')}]`)
                emit('subscribe', client.id, subscriptions)
            }
        })

        //客戶端發佈訊息
        broker.on('publish', (packet, client) => {
            if (iseobj(client)) {
                // console.log('client publish', `client.id[${client.id}]`, `topic[${packet.topic}]`, `qos[${packet.qos}]`, packet.payload.toString())
                let _message = ''
                try {
                    let j = packet.payload.toString() //mqtt接收payload時會變成Buffer, 得轉payload.toString()
                    // console.log('payload j', j)
                    let o = j2o(j)
                    // console.log('payload o', o)
                    _message = get(o, keyMsg, '')
                }
                catch (err) {
                    console.log(err)
                }
                emit('publish', client.id, packet.topic, _message, packet.qos)
            }
        })

        //客戶端斷線
        broker.on('clientDisconnect', (client) => {
            // console.log('client out', `client.id[${client.id}]`)
            emit('client-out', client.id)
        })

        //error
        broker.on('error', (err) => {
            // console.error('Broker error:', err)
            emit('broker-error', err) // 也可以轉發出去
        })

    }

    //pmStart, 啟動失敗(如持久化資料庫無法開啟)時以broker-error通知, 不使未捕捉之拒絕發生
    let pmStart = start()
        .catch((err) => {
            emit('broker-error', err)
        })

    //server, 與0.x相同於建構時立即監聽, 連線先暫停至broker就緒才交給broker.handle, 使server-listen後即可連線, 不會因broker啟動中而被拒絕
    let server = net.createServer({ pauseOnConnect: true }, (socket) => {
        pmStart.then(() => {
            if (broker && !broker.closed) {
                broker.handle(socket)
            }
            else {
                socket.destroy() //broker啟動失敗或已關閉
            }
        }, () => {
            socket.destroy() //啟動流程本身被reject(防線): 不得使連線停在暫停狀態
        })
    })

    //error
    server.on('error', (err) => {
        // console.error('Server error:', err)
        emit('server-error', err) // 也可以轉發出去
    })

    //listen, 有給host者只在該位址監聽; server-listen另帶實際之監聽位址
    let onListen = () => {
        // console.log(`Server started and listening on port ${port}`)
        emit('server-listen', { port, address: server.address() })
    }
    if (host) {
        server.listen(port, host, onListen)
    }
    else {
        server.listen(port, onListen)
    }

    //closeBroker
    let closeBroker = () => {
        return new Promise((resolve, reject) => {
            if (!broker) {
                return resolve()
            }
            broker.close((err) => {
                if (err) {
                    return reject(err)
                }
                resolve()
            })
        })
    }

    //closeServer
    let closeServer = () => {
        return new Promise((resolve, reject) => {
            if (!server || !server.listening) {
                return resolve()
            }
            server.close((err) => {
                if (err) {
                    return reject(err)
                }
                resolve()
            })
        })
    }

    //closeDb, aedes之broker.close不會關閉持久化資料庫, 須自行關閉才能釋放LevelDB鎖供同路徑重啟
    let closeDb = async () => {
        await db.close()
    }

    //clear
    let clear = async () => {
        await pmStart //等待啟動流程結束, 避免啟動中呼叫clear而殘留broker或埠
        await closeBroker()
        await closeServer()
        await closeDb()
    }

    //save
    ev.clear = clear

    return ev
}


export default WPubsubServer
