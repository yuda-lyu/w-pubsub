# w-pubsub
A tool for publish(pub) and subscribe(sub).

![language](https://img.shields.io/badge/language-JavaScript-orange.svg) 
[![npm version](http://img.shields.io/npm/v/w-pubsub.svg?style=flat)](https://npmjs.org/package/w-pubsub) 
[![license](https://img.shields.io/npm/l/w-pubsub.svg?style=flat)](https://npmjs.org/package/w-pubsub) 
[![npm download](https://img.shields.io/npm/dt/w-pubsub.svg)](https://npmjs.org/package/w-pubsub) 
[![npm download](https://img.shields.io/npm/dm/w-pubsub.svg)](https://npmjs.org/package/w-pubsub) 
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-pubsub.svg)](https://www.jsdelivr.com/package/npm/w-pubsub)

## 定位
MQTT之發布訂閱伺服端、用戶端與服務調用套件

## 何時用 / 不適用
- 適用:多個 Node.js 行程或主機以主題收發訊息,並自架 MQTT broker
- 適用:需以 token 驗證連線、離線訊息補收之訊息傳遞(用戶端重啟後要補收,須固定 `clientId` 並用 QoS 1 或 2;未給 `clientId` 者為 clean session,不補收)
- 限制:首次訂閱某主題之前發布至該主題之訊息不會送達(QoS 1、2 亦然;MQTT 之語意,非本套件之缺陷):broker 只為已訂閱該主題之 session 保存訊息,尚無訂閱即無處可存;需補收者,接收端須先以固定 `clientId` 訂閱一次(`subscribe`)後,發布端再開始發布,其後接收端離線期間之 QoS 1、2 訊息才由 broker 保存
- 適用:以發布訂閱做跨行程之服務調用(`WPubsubClientComu`;呼叫端只收自己之回應,收不到其他呼叫端之請求與回應)
- 適用:訊息處理完(如寫入收件匣)才向 broker 確認,處理中當掉、斷線或失敗者由 broker 重送(`WPubsubClient` 之 `opt.handleMessage`;須固定 `clientId`,訂閱用 `qos` 1,見下)
- 不適用:瀏覽器直接連線本伺服端(伺服端只開 TCP,無 WebSocket);瀏覽器與後端之通訊請改用 `w-conver-ws` 或 `w-comor-mqtt`(兩者各有自己之伺服端)
- 不適用:要求訊息依序送達
- 不適用:需防持 token 者讀取資料:持 token 者仍可明確訂閱讀取任何主題,含收件 topic(`wpubsub/res/<clientId>`);需防持 token 者時須待授權
- 限制:`procFun` 之事件物件恰為 `{ func, input, pm }`,不含呼叫者身分;`input` 內自報之身分(使用者名稱、`clientId` 等)任何能連線者皆可填寫,不可信,不得據以授權
- 限制:待送給用戶端之資料連續 `opt.stallTimeoutMs` 毫秒(預設 20000)沒有進度之連線會被伺服端中斷,有進度者不論送多久皆不中斷;用戶端自行重連,固定 `clientId` 者之 QoS 1、2 訊息於重連後補收.連線速度低於約每秒 32 KB 者,請加大此值
- 限制:不限制每一來源之連線數;伺服端開放給不受信任之網路時,由防火牆或反向代理限制

## API 一覽
<!-- wpt:api:start files=WPubsubServer.mjs,WPubsubClient.mjs,WPubsubClientComu.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WPubsubServer | [opt], [opt.port], [opt.host], [opt.storage], [opt.tokens], [opt.maxSubscriptions], [opt.maxMessageBytes], [opt.stallTimeoutMs], [opt.debug], [opt.funLog] | 建立一個支援 Token 驗證與 LevelDB 持久化儲存的 MQTT Server |
| WPubsubClient | [opt], [opt.url], [opt.port], [opt.token], [opt.clientId], [opt.timeReconnect], [opt.maxMessageBytes], [opt.debug], [opt.funLog], [opt.handleMessage] | 建立一個 MQTT 客戶端，支援持久連線、Token 驗證、自動重連、訂閱與發佈功能 |
| WPubsubClientComu | serviceName, funcs, [opt], [opt.url], [opt.port], [opt.token], [opt.timeout], [opt.clientId], [opt.timeReconnect], [opt.maxMessageBytes], [opt.debug], [opt.funLog] | 建立一個 MQTT 客戶端，支援持久連線、Token 驗證、自動重連、訂閱與發佈功能 |

<!-- wpt:api:end -->

## Installation

### Using npm(ES6 module):
```alias
npm i w-pubsub
```

### Upgrading
Changes that existing code or settings may have to adapt to. "After" is the last version without the change; read the rows from your version upwards. The current behavior of every option, event and rejected value is described in the documentation.

| After | Change | What to do |
| --- | --- | --- |
| 1.0.122 | The server closes a connection that has data waiting to be sent to the client and no progress for `opt.stallTimeoutMs` milliseconds in a row (new option, default `20000`), and emits `client-error` (`drain timeout`). A connection with progress is not closed, however long the sending takes | If clients use links slower than about 32 KB per second, set a larger value (an integer from 1 to 2147483647) |
| 1.0.122 | When a connection is closed before it is accepted (the other side closes right after accepting, or a proxy refuses the WebSocket handshake), the client emits `error` once for each period without a connection, with `Error('connection is closed before it is accepted, will reconnect')`. It keeps reconnecting | If an `error` listener ends the program or creates a new client, let this message pass |
| 1.0.122 | An `opt.storage` that contains a NUL character makes the constructor throw `invalid opt.storage: must not contain a NUL character` | Remove the character |
| 1.0.121 | A relative `opt.storage` is resolved when `new WPubsubServer(opt)` is called | Call `process.chdir()` before the constructor, or give an absolute path |
| 1.0.121 | A client whose subscriptions overlap gets each message once. Retained messages are sent once for each filter they match | Adjust code that expects one copy for each subscription |
| 1.0.121 | A connection with a fixed `clientId` can have at most 1000 unfinished QoS 2 messages, counted across reconnects. A process that ends in the middle of a publish leaves its message counted. Over the limit the connection is closed with `client-error` (`maxInflightInbound exceeded: …`) | Wait for `publish()` to resolve before the process ends. To reset the count, connect once with the same `clientId` and a clean session, or restart the server |
| 1.0.121 | Clients of other libraries: at most 42 packets may be sent before `CONNACK`, and a QoS 2 message is accepted only once `PUBREC` has been sent | Wait for `CONNACK` and for `PUBREC` |
| 1.0.120 | Only a request that had been sent can reject `'connection lost'`. One that had not been sent yet is sent once after reconnecting | Code that expects `'connection lost'` for every request made before a drop must also expect the normal result |
| 1.0.119 | A service request that has been rejected is not sent any more, but a rejection does not mean that it was not executed | Before sending a non-idempotent request again, check whether it was executed, or put an id of your own in `input` |
| 1.0.119 | Service requests and answers do not go through the `publish` method of the returned object | To observe service calls, use the `publish` event of the server |
| 1.0.119 | The `message` event and `opt.handleMessage` each get their own `raw` | Prepare the bytes for `opt.handleMessage` inside it, not in a `message` listener |
| 1.0.119 | `resubscribe` is an ordinary topic name in the object form of `subscribe` | Remove `resubscribe: true`. Subscriptions are restored after reconnecting without it |
| 1.0.118 | What `clear()` abandons rejects the string `'client cleared'` (calls that wait for the connection: `'exceeded attemptNum'`), not an `Error` | Compare the rejected value itself, for example `err === 'client cleared'` |
| 1.0.118 | `publish` turns the message into JSON when it is called | Fill in the message object before calling `publish` |
| 1.0.118 | Clients have `opt.maxMessageBytes` (default `104857600`) and refuse a larger message before sending it | Give the clients the same value as the server |
| 1.0.118 | Topics, `opt.clientId`, `opt.token` and the items of `opt.tokens` must be well-formed strings | Check your values with `v.isWellFormed()` |
| 1.0.118 | A message that was not published by this package also carries its bytes: `{ topic, message: '', raw }` on the client, and an additional last argument `raw` of the `publish` event on the server | Adjust code that compares the whole object or the number of arguments |
| 1.0.115 | The server prints one warning at start-up when `opt.tokens` is omitted, `null` or `[]` | Give `opt.tokens`. To send the warning to your own log, give `opt.funLog` |
| 1.0.115 | A packet from a client may be at most `opt.maxMessageBytes` bytes (default `104857600`, the whole MQTT packet, also `CONNECT`). A larger one closes the connection | Choose a limit that is larger than the largest message and the largest `CONNECT` packet of your clients |
| 1.0.115 | A service request that arrives while no `procFun` listener is registered is answered at once with `'no procFun listener'`. When several clients provide the same function, the caller takes the first answer | Register `procFun` right after `new WPubsubClientComu(...)`, before any `await`. Handle every function listed in `funcs`, and give `[]` in a client that only calls services |
| 1.0.115 | The provider stops waiting for `pm` after its own `opt.timeout` (default 300000 ms) and answers `'procFun timeout'` | For functions that take longer than 5 minutes, give both the provider and the caller a larger `opt.timeout` (or `0`) |
| 1.0.111 | A `CONNECT` whose will topic starts with `$SYS/`, is empty, contains `#` or `+`, or has more than 100 levels is refused with CONNACK `returnCode` 5 and reported as `broker-error` | Change the will topic of that client. To find affected clients, watch for `broker-error` |
| 1.0.106 | Node.js 22.19 or later is required | Update Node.js |
| 1.0.106 | A connection may hold at most `opt.maxSubscriptions` distinct topic filters (default `1000`, `0` means unlimited) | If a client needs more, set a larger value. `WPubsubClientComu` holds one for each function plus one |
| 1.0.102 | `subscribe` accepts only a string, an array of strings or a plain `{ topic: { qos } }` object, `unsubscribe` only a string or an array of strings, and `qos` must be the number 0, 1 or 2, also in `publish`. Anything else rejects before it is sent | Look for other argument types, and convert a `qos` read from a configuration file or an environment variable to a number |
| 1.0.102 | `opt.token` is at most 65535 UTF-8 bytes | Use a shorter token |
| 1.0.101 | Topics are at most 65535 UTF-8 bytes, and `opt.clientId` at most 65523 | Check your values with `Buffer.byteLength(v, 'utf8')` |
| 1.0.100 | The wire protocol of service calls changed | Update providers and callers together |
| 1.0.100 | `opt.clientId` must be a non-empty string without `+`, `#` or `/`, and `serviceName` must not start with `wpubsub/` | Rename them |
| 1.0.100 | A client without `clientId` uses a clean session: messages published while it is disconnected are not delivered later | Give a fixed `clientId` to catch up after reconnects |
| 1.0.100 | Persistent sessions that older versions left for clients without `clientId` stay in the `storage` of the server | Clear `storage` when upgrading. Clients with a fixed `clientId` then lose their offline messages and must subscribe again |
| 1.0.100 | The `server-listen` payload has an `address` field next to `port` | Adjust code that compares the whole payload |
| 1.0.97 | An error in a listener does not reach `uncaughtException` or `unhandledRejection`: it is emitted as an `error` event | Register an `error` listener on the server and on the clients. Do not return `pm` or another shared promise from a listener |
| 1.0.89 | Values of service calls are sent as JSON. An `Error` at any depth arrives as a plain object `{ name, message, code?, ... }` without `stack`, and credentials in it are replaced by `***` | Read `name`, `message` and `code` instead of using `instanceof Error`. Use a token of at least 4 characters, shorter ones are not masked |
| 1.0.89 | Service requests time out after 5 minutes by default, with `'request timeout'`. The work on the service side is not cancelled | Set `opt.timeout`, or `timeout` in the fourth argument of `reqServiceFunc` (`0` disables it) |
| 1.0.87 | `opt` must be a plain object, and the constructors throw when `port`, `url`, `token`, `tokens` or `storage` is given with an invalid value. `opt.tokens` must be an array of non-empty strings | Correct the option named in the message, or omit it to use the default |
| 1.0.87 | `opt.url` must be exactly `<protocol>://<host>` | Put the port in `opt.port` and the credential in `opt.token` |

#### Example for Server:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-pubsub/blob/master/srv.mjs)]
```alias
import w from 'wsemi'
import WPubsubServer from './src/WPubsubServer.mjs'

let test = () => {
    let pm = w.genPm()

    let ms = []

    let opt = {
        port: 8080,
        storage: './_db',
        tokens: ['token-for-test'],
    }
    let wps = new WPubsubServer(opt)
    wps.on('server-listen', (msg) => {
        console.log('server-listen', msg)
        ms.push({ 'server-listen': msg })
    })
    wps.on('client-in', (clientId) => {
        console.log('client-in', clientId)
        ms.push({ 'client-in': clientId })
    })
    wps.on('client-out', (clientId) => {
        console.log('client-out', clientId)
        ms.push({ 'client-out': clientId })
    })
    wps.on('subscribe', (clientId, subscriptions) => {
        console.log('subscribe', clientId, subscriptions)
        ms.push({ 'subscribe': clientId, 'subscriptions': JSON.stringify(subscriptions) })
    })
    wps.on('publish', (clientId, topic, payload, qos) => {
        console.log('publish', clientId, topic, payload, qos)
        ms.push({ 'publish': clientId, topic, 'payload': payload, qos })
    })
    wps.on('server-error', (err) => {
        console.log('server-error', err)
    })
    wps.on('broker-error', (err) => {
        console.log('broker-error', err)
    })
    wps.on('client-error', (clientId, err) => {
        console.log('client-error', clientId, err)
    })

    setTimeout(async () => {
        await wps.clear()
        console.log('ms', ms)
        pm.resolve(ms)
    }, 6000)

    return pm
}
await test()
    .catch((err) => {
        console.log(err)
    })
// => ms [
//   { 'server-listen': { port: 8080, address: { address: '::', family: 'IPv6', port: 8080 } } },
//   { 'client-in': 'id-for-client' },
//   {
//     subscribe: 'id-for-client',
//     subscriptions: '[{"topic":"task","qos":2}]'
//   },
//   { publish: 'id-for-client', topic: 'task', payload: 'result', qos: 2 },
//   { 'client-out': 'id-for-client' }
// ]
```

#### Example for Client:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-pubsub/blob/master/scl.mjs)]
```alias
import w from 'wsemi'
import WPubsubClient from './src/WPubsubClient.mjs'
// import WPubsubClient from './dist/w-pubsub-client.umd.js'
// import WPubsubClient from './dist/w-pubsub-client.wk.umd.js'

let test = async () => {
    let pm = w.genPm()

    let ms = []

    let clientId = 'id-for-client'

    let opt = {
        port: 8080,
        token: 'token-for-test',
        clientId,
    }
    let wpc = new WPubsubClient(opt)
    // console.log('wpc', wpc)

    let topic = 'task'

    wpc.on('connect', () => {
        console.log('connect')
        ms.push({ clientId: `connect` })
    })
    wpc.on('reconnect', () => {
        console.log('reconnect')
    })
    wpc.on('offline', () => {
        console.log('offline')
    })
    wpc.on('message', ({ topic, message }) => {
        console.log(`message`, topic, message)
        ms.push({ clientId: `receive topic[${topic}], message[${message}]` })
    })
    wpc.on('close', () => {
        console.log('close')
        ms.push({ clientId: `close` })
    })
    wpc.on('end', () => {
        console.log('end')
    })
    wpc.on('error', (err) => {
        console.log('error', err)
    })

    await wpc.subscribe(topic, 2)
        .then((res) => {
            console.log('subscribe then', res)
            ms.push({ clientId: `subscribe`, subscriptions: JSON.stringify(res) })
        })
        .catch((err) => {
            console.log('subscribe catch', err)
        })

    await wpc.publish(topic, 'result', 2)
        .then((res) => {
            console.log('publish then', res)
            ms.push({ clientId: `publish`, res })
        })
        .catch((err) => {
            console.log('publish catch', err)
        })

    setTimeout(async() => {
        await wpc.clear()
        try { //使用worker版時要另外呼叫terminate中止
            wpc.terminate()
        }
        catch (err) {}
        console.log('ms', ms)
        pm.resolve(ms)
    }, 5000)

    return pm
}
await test()
    .catch((err) => {
        console.log(err)
    })
// => ms [
//   { clientId: 'connect' },
//   {
//     clientId: 'subscribe',
//     subscriptions: '[{"topic":"task","qos":2}]'
//   },
//   { clientId: 'publish', res: 'done' },
//   { clientId: 'receive topic[task]' },
//   { clientId: 'close' }
// ]
```

## 用法
`import 'w-pubsub'` 之預設匯出為伺服端;用戶端請匯入 `w-pubsub/dist/w-pubsub-client.umd.js`,服務調用之 `WPubsubClientComu` 為 `w-pubsub/dist/w-pubsub-client-comu.umd.js`。伺服端未給 `opt.host` 時監聽全部網路介面;只供本機連線時給 `host: '127.0.0.1'`。

```alias
import fs from 'fs'
import WPubsubServer from 'w-pubsub'
import WPubsubClient from 'w-pubsub/dist/w-pubsub-client.umd.js'

let port = 18761
let storage = './_db_example'
let token = 'token-for-test'
fs.rmSync(storage, { recursive: true, force: true })

let wps = new WPubsubServer({ port, storage, tokens: [token] })
wps.on('server-error', (err) => {
    console.log('server-error', err)
    process.exit(1)
})
await new Promise((resolve) => wps.on('server-listen', resolve))

let wpc = new WPubsubClient({ port, token, clientId: 'id-for-client' })
let pmMsg = new Promise((resolve) => wpc.on('message', resolve))

await wpc.subscribe('task', 2)
await wpc.publish('task', 'result', 2)
console.log(await pmMsg)
// => { topic: 'task', message: 'result' }

await wpc.clear()
await wps.clear()
fs.rmSync(storage, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
```

## Acknowledge after processing (`opt.handleMessage`)
By default a `WPubsubClient` acknowledges a message as soon as it receives it, so a message that was being processed when the process crashed, or whose processing failed, is gone. Give `opt.handleMessage` to acknowledge (PUBACK for QoS 1, PUBCOMP for QoS 2; QoS 0 has no acknowledgement) **only after your function has finished successfully**, and let the broker deliver the message again otherwise.

```alias
import fs from 'fs'
import WPubsubClient from 'w-pubsub/dist/w-pubsub-client.umd.js'

let wpc = new WPubsubClient({
    port: 8080,
    token: 'token-for-test',
    clientId: 'inbox-worker', //required and must be kept: the broker stores unacknowledged messages for it
    handleMessage: async ({ topic, message }) => {
        await fs.promises.appendFile('./inbox.log', `${JSON.stringify({ topic, message })}\n`)
    },
})
wpc.on('error', (err) => {
    console.log('error', err)
})
await wpc.subscribe('task', 1) //use qos 1, see "QoS 2" below
```

- **Call and arguments.** The function is called once for every received message with `{ topic, message }`, the same values as the `message` event of that message, which is emitted first (a message that was not published by this package also has `raw`, the bytes of its payload as a `Uint8Array`, a copy separate from the one of the event). Its return value is only used to tell success from failure.
- **Success.** A synchronous return that is not thenable, or a thenable that fulfils. Then the acknowledgement is sent.
- **One at a time.** Until the function has settled, nothing else received on that connection is processed: not the next message, and not the acknowledgements of your own `publish`, `subscribe` and `unsubscribe`. So **do not await** `publish` (QoS 1 or 2), `subscribe` or `unsubscribe` of the same client inside the function (it would wait until the keepalive timeout breaks the connection, about 30 to 90 seconds later, and the message would then be processed again); start the call without awaiting it, or publish with QoS 0.
- **Failure** (the function throws, or the returned thenable rejects). The message is not acknowledged and the thrown value is given, unchanged, to the `error` listeners (without a listener, only a safe summary is printed). For QoS 1 and 2 the client first handles the other messages already delivered on this connection, then drops the connection (`offline`, `close`): once no new call has started for 200 ms. Under continuous traffic that pause never comes, so `max(1000, 5 × timeReconnect)` milliseconds after the failure (and, if a call is running then, once it has settled) the client stops handing over further QoS 1/2 messages of this connection and drops it 200 ms later, so that the acknowledgements already sent get through. It reconnects after `timeReconnect` (`reconnect`, `connect`), and the broker delivers the message again: the function is called with the same `topic` and `message`, and the `message` event is emitted again. A QoS 0 failure is only reported. **A message that always fails is retried after every reconnect** (every `timeReconnect` milliseconds plus the wait above); to discard it, record it yourself and return successfully.
- **At least once.** If the connection ends while the function is running (network failure, broker restart, keepalive timeout), the message is delivered again after reconnecting and the function is called again, possibly while the first call is still running. A success of the old call acknowledges the message only if it is being processed again on the new connection at that moment; otherwise nothing is sent and the redelivered call acknowledges it. A failure of the old call is reported but does not reconnect again. **Make the function idempotent.**
- **Keepalive.** While the function runs, nothing from the broker is processed, including the answer to the keepalive ping (default keepalive: 60 seconds). The connection can therefore be dropped once a call runs longer than about 30 seconds (it is dropped at about 90 seconds at the latest), and the message is delivered again. Short calls can also add up: when the messages queued ahead of that answer take more than about 30 seconds in total, the connection is dropped as well. Nothing is lost, but some calls run twice. Keep each call well under 30 seconds.
- **`clear()`** does not wait for the running function. The message is not acknowledged, so it is delivered again the next time a client connects with the same `clientId`. Messages received after `clear()` are not emitted, not passed to the function and not acknowledged.
- **QoS 2.** The broker gets PUBREC as soon as the message arrives, so from then on the message exists only in the memory of this process: a retry inside the same process works, but if the process ends (also after `clear()` followed by a new client) the message is lost. If messages must survive a restart, **subscribe with `qos` 1**.
- **Options.** `opt.handleMessage` must be a function (`invalid opt.handleMessage: must be a function`) and needs `opt.clientId` (`invalid opt.handleMessage: must be used with opt.clientId`; a client with a generated id uses a clean session, so the broker would not keep the message). `WPubsubClientComu` does not accept it (`invalid opt.handleMessage: must not be given to WPubsubClientComu`), and worker builds (`*.wk.umd.js`) cannot pass a function to the worker (`DataCloneError`). `undefined` and `null` mean not given: the client behaves as before.

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-pubsub/global.html).
