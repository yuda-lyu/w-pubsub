# w-pubsub
A tool for publish(pub) and subscribe(sub).

![language](https://img.shields.io/badge/language-JavaScript-orange.svg) 
[![npm version](http://img.shields.io/npm/v/w-pubsub.svg?style=flat)](https://npmjs.org/package/w-pubsub) 
[![license](https://img.shields.io/npm/l/w-pubsub.svg?style=flat)](https://npmjs.org/package/w-pubsub) 
[![npm download](https://img.shields.io/npm/dt/w-pubsub.svg)](https://npmjs.org/package/w-pubsub) 
[![npm download](https://img.shields.io/npm/dm/w-pubsub.svg)](https://npmjs.org/package/w-pubsub) 
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-pubsub.svg)](https://www.jsdelivr.com/package/npm/w-pubsub)

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-pubsub/global.html).

## Installation

### Using npm(ES6 module):
```alias
npm i w-pubsub
```

### Breaking changes (strict options, versions after 1.0.87)
Options that decide authentication, where data is written, or where credentials are sent are now strict: when they are given with an invalid value, the constructor throws synchronously (before opening the storage, listening or connecting) instead of silently using a default.

- **`WPubsubServer` `opt.tokens`** must be an array of non-empty strings. Before, a string, a number, any other non-array, or a one-element array such as `['']` or `[undefined]` was treated as "no tokens" and **every connection was allowed**. Omitting it, `null` and `[]` still allow all connections (unchanged).
- The token list, and whether authentication is needed at all, are now fixed when the server is constructed. Emptying a non-empty array afterwards used to switch authentication off; it no longer does.
- **`WPubsubServer` `opt.storage`** must be a non-empty string (`''` and non-strings used to fall back to `./_db`).
- **`opt.port`** (server and clients) must be an integer from 1 to 65535, given as a number or a plain decimal string; anything else, including `0`, `70000`, `'0x10'` or `''`, is rejected (omit it or give `null` for 8080). Before, `0`, non-integers and non-numeric values meant 8080, `'0x10'` meant 16, and `70000` threw `ERR_SOCKET_BAD_PORT`.
- **`WPubsubClient` / `WPubsubClientComu` `opt.url`** must be exactly `<protocol>://<host>` (a host name, an IPv4 address or `[IPv6]`), where the protocol is `mqtt`, `mqtts`, `tcp`, `ssl`, `tls`, `ws` or `wss`. User info, a port, a path, a query or a hash is rejected: the port goes in `opt.port` and the credential in `opt.token`. Before:
  - another protocol such as `ftp://` or `http://` was silently replaced by plain `mqtt`;
  - `user:pass@` in the URL replaced `opt.token`;
  - a path, a query, a hash or even a trailing `/` made `opt.port` ignored, so the client connected to the port written in the URL, or else to 1883 (80 for `ws`), and sent the token there; `?clientId=` replaced the client id; a port alone in the URL was ignored or mangled;
  - a URL without `//`, such as `'localhost'`, connected to a host named after the port number.
- In browser builds the connection is always a WebSocket: `mqtts`, `ssl`, `tls` and `wss` are encrypted, `mqtt`, `tcp` and `ws` are not. `ssl` and `tls` used to become unencrypted `ws` in browsers; they are now passed on as `mqtts`.
- **`WPubsubClient` / `WPubsubClientComu` `opt.token`** must be a string (`''` means no token). Before, other values meant no token.
- **`opt` itself** must be a plain object (prototype `Object.prototype` or `null`; only own properties are read). Strings, arrays, class instances, objects that keep the settings on their prototype, `Map`, etc. are rejected (a class instance used to be read as usual by these constructors).
- Error messages (they never contain the given values): `invalid opt: must be a readable object`, `invalid opt.port: must be an integer from 1 to 65535`, `invalid opt.tokens: must be an array of non-empty strings`, `invalid opt.tokens[i]: must be a non-empty string`, `invalid opt.tokens: must be a readable array`, `invalid opt.storage: must be a non-empty string`, `invalid opt.url: must be a non-empty string`, `invalid opt.url: must use one of the protocols mqtt, mqtts, tcp, ssl, tls, ws, wss`, `invalid opt.url: must not contain user info (use opt.token)`, `invalid opt.url: must be <protocol>://<host> without port, path, query or hash (use opt.port)`, `invalid opt.token: must be a string`.
- Only the client options `clientId` and `timeReconnect` still use their default when invalid (including when reading them throws). `timeReconnect` is an integer from 1 to 2147483647 (a larger value used to make the reconnect timer fire every millisecond). Set `opt.debug: true` (optionally with `opt.funLog`) to be warned when a default replaces a given value (once per process for each option).
- Worker builds (`*.wk.umd.js`): the options are copied to the worker by structured cloning, so a class instance arrives as a plain object, and a function such as `funLog` cannot be passed (`DataCloneError`). An error thrown by the constructor inside the worker arrives as an `error` event, and later calls reject with the same message.
- `WPubsubClientComu` with an empty `funcs` array no longer calls `subscribe([])`, which used to print `Invalid topic empty_topic_list`.

To check your settings before upgrading:
```alias
import iseint from 'wsemi/src/iseint.mjs'

let given = (v) => v !== undefined && v !== null
let okPort = (v) => !given(v) || iseint(v, { use: 'port' })
let okTokens = (v) => !given(v) || (Array.isArray(v) && Array.from(v).every((t) => typeof t === 'string' && t !== ''))
let okStorage = (v) => !given(v) || (typeof v === 'string' && v !== '')
let okUrl = (v) => !given(v) || (typeof v === 'string' && /^(mqtt|mqtts|tcp|ssl|tls|ws|wss):\/\/(\[[0-9a-f:.]+\]|[\p{L}\p{M}\p{N}_.-]+)$/iu.test(v))
let okToken = (v) => !given(v) || typeof v === 'string'
```

### Upgrade notes (server now runs on aedes 1.x)
The server side was moved from aedes 0.51 to aedes 1.2 (0.x has unfixed security advisories, e.g. a single packet with `__proto__` or `constructor` as topic or clientId crashed the broker). The public API (`new WPubsubServer(opt)`, events, `clear()`, and the client classes) keeps its signatures; what you may need to adapt:

- **Node.js >= 20 is required** (aedes 1.x is ESM only). The UMD build (`dist/w-pubsub-server.umd.js`) loads aedes with `require`, so it needs Node.js >= 20.19 or >= 22.12 (`require(esm)`); on older Node use the ES module source.
- **Start-up is asynchronous inside, the constructor is still synchronous.** The port starts listening immediately as before; connections are held until the broker is ready, so clients may connect right after `server-listen`.
- **`clear()` now also closes the LevelDB storage**, so a new `WPubsubServer` can use the same `storage` right after `await wps.clear()` in the same process.
- **A broker that fails to start** (for example, `storage` is locked by another process) emits `broker-error` (connections are closed); it no longer ends the process with an unhandled error.
- aedes 1.x defaults: `drainTimeout` 60000 ms (a client that does not drain its socket within 60 s is disconnected) and `maxInflightInbound` 1000.
- Data written by older versions (`storage`) can be opened in place; subscriptions and offline QoS 1/2 messages are kept.
- `aedes`, `aedes-persistence` and `aedes-persistence-level` must be upgraded together (this package declares `^1.2.0`, `^11.0.0`, `^9.2.0`); the client uses `mqtt` `^5.16.1`. With `mqtt` 5.16 a client whose CONNECT is refused (for example a wrong token) gets `error` then `close` and does not reconnect automatically.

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
//   { 'server-listen': { port: 8080 } },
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
