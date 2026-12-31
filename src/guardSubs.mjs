//guardSubs, 補正持久化訂閱之「依主題查訂閱者」(aedes發布QoS 1、2時以此決定替哪些持久session存一份, 在線者亦由該份送出), 規則帳本R-BROKER-14:
//aedes-persistence-level(9.2.0)於記憶體內之索引以「過濾式是否相符」找同一用戶端之既有訂閱, 新增重疊之過濾式時會把原有者移除或不加入新者:
//其後符合之訊息不存, 離線者收不到, 在線者以'no such packet'被中斷連線. 其資料庫內之訂閱紀錄正確, 啟動時由紀錄載入之索引亦正確.
//故凡於本行程內讀過或改過訂閱之用戶端, 改由本索引(過濾式逐一記錄, 互不影響)回答, 其餘仍用原索引; 只有QoS 0之訂閱者不存(送出時不用該份, 存了會於下次連線再送一次)


//newNode, 過濾式之一層: next為下一層(層名 -> 節點), subs為恰止於此層之訂閱(clientId -> 訂閱)
let newNode = () => ({ next: new Map(), subs: new Map() })


//newTrie, QoS大於0之過濾式之索引, match回傳與主題相符之全部訂閱(同一用戶端有多個相符者各一筆)
function newTrie() {
    let root = newNode()

    let add = (sub) => {
        let node = root
        for (let level of sub.topic.split('/')) {
            if (!node.next.has(level)) {
                node.next.set(level, newNode())
            }
            node = node.next.get(level)
        }
        node.subs.set(sub.clientId, sub)
    }

    let remove = (topic, clientId) => {
        let levels = topic.split('/')
        let nodes = [root]
        for (let level of levels) {
            let node = nodes[nodes.length - 1].next.get(level)
            if (!node) {
                return
            }
            nodes.push(node)
        }
        nodes[levels.length].subs.delete(clientId)
        for (let i = levels.length; i > 0 && nodes[i].subs.size === 0 && nodes[i].next.size === 0; i--) { //空節點自末層起移除
            nodes[i - 1].next.delete(levels[i - 1])
        }
    }

    let match = (topic) => {
        let subs = []
        let take = (node) => {
            if (node) {
                node.subs.forEach((sub) => subs.push(sub)) //不以push(...)展開, 同一過濾式之用戶端很多時會堆疊溢位
            }
        }
        let nodes = [root]
        for (let level of topic.split('/')) {
            for (let node of nodes) {
                take(node.next.get('#'))
            }
            nodes = nodes.flatMap((node) => [node.next.get(level), node.next.get('+')]).filter(Boolean)
        }
        for (let node of nodes) {
            take(node)
            take(node.next.get('#')) //a/#亦符合a
        }
        return subs
    }

    return { add, remove, match }
}


//guardSubs, 就地包裝持久化實例之訂閱方法, 須於交給aedes之前呼叫
//索引一律於呼叫當下(任何await之前)更新, 寫入資料庫亦於當下送出, 與原方法相同: aedes同時處理同一連線之各封包, 訂閱晚一步則緊接其後之發布查不到訂閱者而遺失
function guardSubs(persistence) {
    let orig = {}
    for (let name of ['addSubscriptions', 'removeSubscriptions', 'cleanSubscriptions', 'subscriptionsByClient', 'subscriptionsByTopic']) {
        orig[name] = persistence[name].bind(persistence)
    }
    let trie = newTrie()
    let own = new Map() //由本索引回答之用戶端, clientId -> { topics: 全部過濾式(含QoS 0), touched: 載入既有訂閱期間變更過之過濾式, 不在載入中者為null }
    let doing = new Map() //寫入中之變更, clientId -> { topics: 所及之過濾式, null為全部, pm }之集合

    let take = (clientId) => {
        if (!own.has(clientId)) {
            own.set(clientId, { topics: new Set(), touched: null })
        }
        return own.get(clientId)
    }

    let put = (clientId, sub) => {
        own.get(clientId).topics.add(sub.topic)
        if (sub.qos > 0) {
            trie.add({ clientId, topic: sub.topic, qos: sub.qos })
        }
        else {
            trie.remove(sub.topic, clientId)
        }
    }

    let drop = (clientId, topics) => {
        for (let topic of topics) {
            own.get(clientId).topics.delete(topic)
            trie.remove(topic, clientId)
        }
    }

    //tidy, 已無訂閱者交還原索引, 須待載入與寫入皆結束(原索引此時亦無其項)
    let tidy = (clientId) => {
        let st = own.get(clientId)
        if (st && st.topics.size === 0 && !st.touched && !doing.has(clientId)) {
            own.delete(clientId)
        }
    }

    //load, 改由本索引回答, 並以資料庫內之既有訂閱為起點(寫入中者結束後才讀), 回傳讀得者; 載入期間未變更過之過濾式仍由原索引回答, 讀取失敗者亦然
    let load = async (client) => {
        let st = take(client.id)
        st.touched = new Set()
        if (doing.has(client.id)) {
            await Promise.allSettled([...doing.get(client.id)].map((op) => op.pm))
        }
        let subs
        try {
            subs = await orig.subscriptionsByClient(client)
        }
        catch (err) {
            if (st.touched) { //其間未清空者交還原索引, 下次連線時重新載入
                drop(client.id, st.topics)
                own.delete(client.id)
            }
            throw err
        }
        if (st.touched) { //其間清空者不載入
            subs.filter((sub) => !st.touched.has(sub.topic)).forEach((sub) => put(client.id, sub))
            st.touched = null
            tidy(client.id)
        }
        return subs
    }

    //write, 執行一次寫入: 與寫入中者涉及同一過濾式時, 待其結束(不論成敗)後才開始, 使資料庫內之紀錄合於呼叫次序; 其餘立即開始
    let write = async (clientId, topics, f) => {
        if (!doing.has(clientId)) {
            doing.set(clientId, new Set())
        }
        let ops = doing.get(clientId)
        let before = [...ops].filter((op) => !topics || !op.topics || topics.some((topic) => op.topics.includes(topic))).map((op) => op.pm)
        let op = { topics, pm: before.length > 0 ? Promise.allSettled(before).then(f) : f() }
        ops.add(op)
        try {
            return await op.pm
        }
        finally {
            ops.delete(op)
            if (ops.size === 0) {
                doing.delete(clientId)
                tidy(clientId)
            }
        }
    }

    //aedes只於持久session連線時讀過其既有訂閱(下列subscriptionsByClient)之後才新增, 故此時不在本索引內者即無既有訂閱
    persistence.addSubscriptions = async (client, subs) => {
        let { touched } = take(client.id)
        for (let sub of subs) {
            put(client.id, sub)
            touched?.add(sub.topic)
        }
        return write(client.id, subs.map((sub) => sub.topic), () => orig.addSubscriptions(client, subs))
    }

    persistence.removeSubscriptions = async (client, topics) => {
        if (own.has(client.id)) { //仍由原索引回答者不必改由本索引回答: 原索引之移除只及於所給之過濾式
            drop(client.id, topics)
            topics.forEach((topic) => own.get(client.id).touched?.add(topic))
        }
        return write(client.id, topics, () => orig.removeSubscriptions(client, topics))
    }

    //原方法先讀資料庫再移除, 其間原索引仍查得到, 故一律改由本索引回答至寫入結束
    persistence.cleanSubscriptions = async (client) => {
        let st = take(client.id)
        drop(client.id, st.topics)
        st.touched = null
        return write(client.id, null, () => orig.cleanSubscriptions(client))
    }

    persistence.subscriptionsByClient = async (client) => {
        return own.has(client.id) ? orig.subscriptionsByClient(client) : load(client)
    }

    persistence.subscriptionsByTopic = async (topic) => {
        let subs = await orig.subscriptionsByTopic(topic)
        let isOrig = ({ clientId, topic }) => {
            let st = own.get(clientId)
            return !st || Boolean(st.touched && !st.touched.has(topic))
        }
        return [...subs.filter((sub) => sub.qos > 0 && isOrig(sub)), ...trie.match(topic)]
    }
}


export default guardSubs
