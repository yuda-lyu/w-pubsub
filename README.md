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
- 限制:不限制每一來源之連線數;伺服端開放給不受信任之網路時,由防火牆或反向代理限制

## API 一覽
<!-- wpt:api:start files=WPubsubServer.mjs,WPubsubClient.mjs,WPubsubClientComu.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WPubsubServer | [opt], [opt.port], [opt.host], [opt.storage], [opt.tokens], [opt.maxSubscriptions], [opt.maxMessageBytes], [opt.debug], [opt.funLog] | 建立一個支援 Token 驗證與 LevelDB 持久化儲存的 MQTT Server |
| WPubsubClient | [opt], [opt.url], [opt.port], [opt.token], [opt.clientId], [opt.timeReconnect], [opt.maxMessageBytes], [opt.debug], [opt.funLog], [opt.handleMessage] | 建立一個 MQTT 客戶端，支援持久連線、Token 驗證、自動重連、訂閱與發佈功能 |
| WPubsubClientComu | serviceName, funcs, [opt], [opt.url], [opt.port], [opt.token], [opt.timeout], [opt.clientId], [opt.timeReconnect], [opt.maxMessageBytes], [opt.debug], [opt.funLog] | 建立一個 MQTT 客戶端，支援持久連線、Token 驗證、自動重連、訂閱與發佈功能 |

<!-- wpt:api:end -->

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
- Error messages (they never contain the given values): `invalid opt: must be a readable object`, `invalid opt.port: must be an integer from 1 to 65535`, `invalid opt.tokens: must be an array of non-empty strings`, `invalid opt.tokens[i]: must be a non-empty string`, `invalid opt.tokens[i]: must be a readable value` (the element is an accessor; it is never called), `invalid opt.tokens: must be a readable array`, `invalid opt.storage: must be a non-empty string`, `invalid opt.url: must be a non-empty string`, `invalid opt.url: must use one of the protocols mqtt, mqtts, tcp, ssl, tls, ws, wss`, `invalid opt.url: must not contain user info (use opt.token)`, `invalid opt.url: must be <protocol>://<host> without port, path, query or hash (use opt.port)`, `invalid opt.token: must be a string`.
- In these versions only the client options `clientId` and `timeReconnect` still used their default when invalid (including when reading them throws). In versions after 1.0.100 `clientId` is strict too (see "service call isolation and sessions" below), so only `timeReconnect` still falls back to its default. `timeReconnect` is an integer from 1 to 2147483647 (a larger value used to make the reconnect timer fire every millisecond). Set `opt.debug: true` (optionally with `opt.funLog`) to be warned when a default replaces a given value (once per process for each option).
- Worker builds (`*.wk.umd.js`): the options are copied to the worker by structured cloning, so a class instance arrives as a plain object, and a function such as `funLog` or `handleMessage` cannot be passed (`DataCloneError`). An error thrown by the constructor inside the worker arrives as an `error` event, and later calls reject with the same message.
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

### Breaking changes (service calls, versions after 1.0.89)
`reqServiceFunc` now always settles. The wire shape `{ func, id, mode, input }` / `{ func, id, mode, output: { state, msg } }` is unchanged, so old and new peers can still talk to each other (this no longer holds in versions after 1.0.100: requests carry `replyTo` and both ends must run the same version, see "service call isolation and sessions" below). Values are sent as JSON, as before: `undefined` and functions become `null` or are omitted, `NaN` becomes `null`, `Date` becomes an ISO string, `Map` becomes `{}`, and binary types are not preserved (`Buffer` becomes `{ type, data }`, `Uint8Array` an object with numeric keys).

- **Errors become plain objects.** An `Error` at any depth (input, resolved value, rejected value) arrives as a plain object `{ name, message, code?, cause?, errors?, ... }` holding its own enumerable properties except `stack`. `stack` is never sent, a `toJSON` defined on an `Error` is not used, and the caller does not reconstruct an `Error` instance. Before, most `Error`s arrived as `{}` (only a `code` survived). Only real `Error` instances (including cross-realm ones and `DOMException`) are treated this way; a plain object or class instance that merely has string `name` / `message` properties is sent as ordinary JSON.
- **Credentials are masked.** A rejected value as a whole, and every `Error` at any depth (also inside `input` and resolved values), is passed through `maskDiagErr` with the broker token: URL user info / passwords (for example `mongodb://u:pw123456@host/db`), password-like keys and the broker token become `***`. This includes a `DOMException` (for example an `AbortError`), which arrives as `{ name, message, code }`, and other errors whose `name` / `message` are getters on the class prototype. Exception (a limitation of `maskDiagErr`): if a custom `Error` class exposes `code`, `cause` or `errors` only through a getter on its prototype, and its `name`, `message` and own properties contain nothing to mask, those values are not checked (an `Error` inside `cause` / `errors` is still masked), so do not put credentials there. The broker token is found by comparing text: a token shorter than 4 characters (UTF-16 code units) is not masked, because it would match ordinary text; use a sufficiently long token. Other successful data and input are not masked. Masking is bounded: very large values are copied only up to an internal limit (for example a 100000-item array inside an `Error` keeps 5000 items), own accessor properties become `'[Getter/Setter]'`, and binary data in a rejected value becomes `'[Binary n bytes]'`.
- **Non-serializable values reject with a fixed message** (for example `BigInt`, a circular object, or an object whose `toJSON` throws). `input` rejects `'invalid input: must be serializable to JSON'` before subscribing or publishing (it used to reject with a native `TypeError`); a resolved value rejects `'invalid result: must be serializable to JSON'` and a rejected value `'invalid reason: must be serializable to JSON'` (both used to leave the caller waiting forever). A rejected `Error` whose own properties cannot be serialized falls back to `{ name, message, code }`.
- **Requests time out after 5 minutes by default.** `opt.timeout` (integer from 0 to 2147483647, `0` disables the timeout) sets the default and the fourth argument `optReq.timeout` overrides it per call. A timeout rejects the fixed string `'request timeout'`. `optReq.onTrace` observes the timer (`start`, `timeout`, `settle`; `by` of `settle` is `'timeout'` for a timeout and `'pm'` for every other outcome, `ok` tells success from failure). A timeout only stops the caller from waiting; it does not cancel the work on the service side. A request that has not been sent yet when it times out (the client is offline and waits for the connection) is not sent any more, also not after reconnecting (in 1.0.118 and earlier it was still sent when the client had already made a call before going offline).
- **`clear()` settles pending requests.** Requests waiting for a response reject `'client cleared'`, and calls made after `clear()` reject with the same string immediately. This used to be an unresolved promise.
- **Invalid service calls reject without touching the connection.** `serviceName` and `func` must be non-empty strings without `+` or `#` (`invalid serviceName: must be a non-empty string without + or #`, `invalid func: must be a non-empty string without + or #`), and the assembled topic must be at most 65535 UTF-8 bytes. `publish(topic, ...)` applies the same topic rule before waiting for the connection (`invalid topic: must be a non-empty string without + or # of at most 65535 bytes`); before, `clear()` never returned after such a publish, and for a wildcard, a number, an array or `''` the publish itself never settled either (a wildcard also caused endless reconnects). U+0000 in a topic is still accepted.
- **A failed subscription rejects the request and nothing is published** (it used to be logged and the request was still published).
- **A malformed response rejects `'invalid response'`.** While a request is waiting, a response with its `id` whose `func` is not a non-empty string, whose `mode` is not `output` (the client's own echoed `input` is ignored), or whose `output.state` is neither `success` nor `error`, rejects it with the fixed string `'invalid response'` and prints no response content. Before, the request was left pending (an unknown `state` also printed the response).
- **`invalid mode[...]` is now `invalid mode`** (the value is no longer echoed).
- **`procFun` listeners should report failures with `pm.reject(...)`.** A listener that throws or rejects also produces an error reply, unless the call has already been answered (see "event listeners" below); an unanswered `pm` is covered by the caller timeout (and, in versions after 1.0.115, by the timeout of the provider itself, see "startup notice, message size limits and service replies" below).

### Breaking changes (event listeners, versions after 1.0.97)
Events of `WPubsubServer`, `WPubsubClient` and `WPubsubClientComu` are now dispatched through `evEmit` of `wsemi`. While no listener fails, nothing changes (same events, order and arguments). The isolation relies on the emitter's own `emit`: if the application replaces `emit` on the returned object (for example to log every event), the package calls that `emit` once per event; a synchronous throw is still caught and reported, but it again skips the listeners registered after it, and an `async` rejection is not observed.

- **A failing listener no longer stops the other listeners or the process.** This covers a synchronous throw and a rejected native `Promise` (an `async` listener) on the server events `server-listen`, `server-error`, `broker-error`, `client-in`, `client-out`, `client-error`, `subscribe`, `publish` and the client events `connect`, `reconnect`, `message`, `error`, `offline`, `close`, `end`. Before, a synchronous throw skipped the listeners registered after it and became an uncaught exception, and an `async` rejection became an unhandled rejection; either one ended the process unless the application caught it globally. A global `uncaughtException` / `unhandledRejection` handler therefore no longer sees listener errors.
- **Where the error goes on a client.** The thrown value is emitted unchanged as an `error` event. If there is no `error` listener, or the failing listener is itself an `error` listener, only a safe summary without the message is printed: `console.error('[wsemi w-pubsub WPubsubClient] listener threw', { errType, errCode })`.
- **Where the error goes on the server.** The server has no `error` event of its own (`server-error` and `broker-error` are separate events). Only when one of your listeners fails: if you registered `wps.on('error', ...)`, it receives `{ fun: 'listener', name, msg, args }` (`msg` is the thrown value); otherwise only `console.error('[wsemi w-pubsub WPubsubServer] listener threw', { errType, errCode })` is printed. If that `error` listener fails too, the printed label ends with `listener threw, and reporting it also threw`.
- **A throwing `broker-error` listener while the broker fails to start** no longer leaves connections hanging. Before, if the application caught the rejection globally, pending connections stayed open without an answer and `clear()` rejected without closing the server.
- **`procFun` (`WPubsubClientComu`).** A synchronous throw still reaches the caller as the rejected value, and the `procFun` listeners after it are still not called. What changes:
  - an `async` listener that rejects now answers the caller with that value (before, the caller waited until the timeout, and the service got an unhandled rejection), unless the call has been answered by then: the listeners after an `async` one have already been called when it rejects, so a reply from one of them wins;
  - if the listener had already answered with `pm.resolve` / `pm.reject` before throwing, the caller now receives that first answer (before, the thrown value replaced it);
  - the thrown value is also reported on the service side, as an `error` event or, without an `error` listener, as the safe summary (label `[wsemi w-pubsub WPubsubClientComu]`).
- **Do not return `pm` (or another shared promise) from a listener**: its rejection would be reported as a listener failure.

### Breaking changes (service call isolation and sessions, versions after 1.0.100)
Callers of `WPubsubClientComu` no longer see each other's requests and responses, and clients without a `clientId` no longer leave sessions behind on the server.

- **Providers and callers must run the same version.** The wire protocol changed and there is no compatibility layer. A provider subscribes only to the request topic `<serviceName>:<func>`. A caller no longer subscribes to the request topic; it subscribes only to its own inbox topic `wpubsub/res/<clientId>` (at its first call), and each request carries `replyTo` set to that inbox. The provider answers only to `replyTo`, after checking that it is exactly one level under `wpubsub/res/` (non-empty, without `+`, `#` or `/`). A request without a valid `replyTo` is neither executed nor answered; the provider only prints the fixed text `invalid replyTo` (the value is not printed). An old caller gets no answer from a new provider and a new caller gets no answer from an old provider: both time out.
- **Trust boundary.** The isolation holds between clients that use this package's API. Any client holding a valid token can still explicitly subscribe to any topic, including other callers' inbox topics (for example with `#`). Protecting data from token holders needs an authorization mechanism, which this package does not provide yet.
- **`serviceName` must not start with `wpubsub/`** (reserved for inbox topics). `new WPubsubClientComu('wpubsub/...', ...)` throws and `reqServiceFunc('wpubsub/...', ...)` rejects, both with `invalid serviceName: must be a string not starting with wpubsub/`. Names such as `wpubsub` (without a slash) or `WPUBSUB/x` are still allowed.
- **`opt.clientId` is strict** (`WPubsubClient` and `WPubsubClientComu`). When given, it must be a non-empty string without `+`, `#` or `/`. Anything else (including `''`, a number, or a getter that throws) makes the constructor throw `invalid opt.clientId: must be a non-empty string without +, # or / of at most 65523 bytes` before connecting; before, an invalid value silently became a random id. Omitting it, `undefined` and `null` still generate a random id (`cl-...`). Versions after 1.0.101 also limit its length (see "length limits" below).
- **A client without `clientId` uses a clean session.** Messages published while it is briefly disconnected are not delivered after it reconnects, and the server no longer keeps its subscriptions and queued messages after it ends. Before, every client with a random id left a persistent session on the server that kept queuing messages after the client was gone. Give a fixed `clientId` to keep catching up after reconnects (unchanged).
- **Pending calls reject `'connection lost'` after a reconnect without a session.** When the connection drops and the server does not keep the client's session on reconnect (always the case without `clientId`), the requests that had been sent before the drop and were still waiting for a response reject with the fixed string `'connection lost'`, because their responses may have been lost while no session was kept (without this they would wait until the timeout, or forever with `timeout` `0`). The provider may already have executed such a request, so do not resend a non-idempotent request without checking. Requests that had not been sent yet, including those made while offline, are still sent after reconnecting, and with a fixed `clientId` whose session is kept, pending requests still receive their responses.
- **Old storage is not cleaned.** Callers of older versions left persistent subscriptions to request topics in the server's `storage`, and the messages queued for them keep growing when such a caller never comes back. Clearing the server's `storage` when upgrading is recommended. Clients with a fixed `clientId` then lose their offline messages and must subscribe again (a `WPubsubClientComu` provider subscribes when it starts).
- **`WPubsubServer` `opt.host`** (new, optional) limits listening to one address, for example `'127.0.0.1'` for local connections only. Omitting it (or `null`) listens on all interfaces as before. A given value that is not a non-empty string makes the constructor throw `invalid opt.host: must be a non-empty string` before opening the storage and listening; an address that does not exist on the machine emits `server-error`.
- **The `server-listen` payload has an `address` field**, the value of `server.address()` (`{ address, family, port }`), next to `port`. Code that compares the whole payload with `{ port }` must be adjusted.

### Breaking changes (length limits, versions after 1.0.101)
MQTT stores the length of a topic or `clientId` in two bytes, so no string field may exceed 65535 UTF-8 bytes. Longer values are now refused at the call, instead of breaking the connection.

- **`subscribe` and `unsubscribe` refuse topics longer than 65535 bytes.** This covers a string and an array of strings, and for `subscribe` also a `{ topic: { qos } }` object. The whole call rejects before anything is sent, `invalid topic: must be a string of at most 65535 bytes` (for an array element `invalid topic[1]: must be a string of at most 65535 bytes`; the topic itself is not printed), and it does not wait for the connection. Before, the call rejected with a `TypeError`, the half-written packet stalled the connection (later calls, including `clear()`, never returned), and when the connection closed (about 90 seconds later by keep-alive, even if the application did nothing else) the process ended with an unhandled rejection. The list of topics (array items or object keys) is copied when the call is made, so adding or replacing topics afterwards no longer changes what is sent; the per-topic `{ qos }` objects are not copied (versions after 1.0.102 copy them too, see below). `publish` already applied this limit.
- **`opt.clientId` is at most 65523 bytes** (`WPubsubClient` and `WPubsubClientComu`), because the reply topic `wpubsub/res/<clientId>` must fit in a topic. A longer one makes the constructor throw `invalid opt.clientId: must be a non-empty string without +, # or / of at most 65523 bytes` before connecting. In 1.0.101 it connected: `reqServiceFunc` rejected `invalid topic`, other calls worked up to 65535 bytes (and a longer id ended the process). To audit your ids before upgrading, check `Buffer.byteLength(id, 'utf8') > 65523` for each `clientId` you pass.
- **A `func` whose request topic `<serviceName>:<func>` is longer than 65535 bytes** is not subscribed by `new WPubsubClientComu(...)`; the other functions are served and the failure is printed with `console.log` (a fixed message, without the topic). Before, it ended the process.

### Breaking changes (token length, subscribe, unsubscribe and publish arguments, versions after 1.0.102)
- **`opt.token` is at most 65535 UTF-8 bytes** (`WPubsubClient` and `WPubsubClientComu`), because the token is sent in the user name field of the MQTT CONNECT packet, whose length is stored in two bytes. A longer token, like a given value that is not a string (`undefined` and `null` still count as not given and send no credential), makes the constructor throw `invalid opt.token: must be a string of at most 65535 bytes` before connecting (a fixed message, the token is not printed). Before, the constructor threw a raw `TypeError` (`The "chunk" argument must be of type string or an instance of Buffer, TypedArray, or DataView`) but had already started a connection that stayed at half a CONNECT packet; when the broker dropped it (about 30 seconds later) the client's reconnect timer threw again and the process ended with an uncaught exception. To audit your tokens before upgrading, check `Buffer.byteLength(token, 'utf8') > 65535`. The password field is always empty and no will message is used, so the strings with a two-byte length that this package puts into MQTT packets are the topics, `clientId` and `token`, all limited. The payload of a message is not such a string: it is sent as the rest of the packet and has no 65535-byte limit.
- **`unsubscribe` accepts only a non-empty string or an array of non-empty strings.** mqtt.js does not take the `{ topic: { qos } }` object that `subscribe` takes. Before, an object (also a number, a boolean, a bigint, a symbol, a `String` object, an array-like object, a `Date`, a `Map`, and an empty string, alone or as an array item) made mqtt-packet destroy the connection: the call rejected with `Connection closed` and the client reconnected; `null`, `undefined` and array items that are not strings rejected with a native `TypeError`. Now the call rejects before waiting for the connection and sends nothing, with a fixed message that never prints the value: `invalid topic: must be a string or an array of strings` (any other type), `invalid topic: must be a non-empty string` (empty string) or `invalid topic[1]: must be a non-empty string` (an array item, a hole in the array counts). This check comes before the 65535-byte topic limit above. An empty array still rejects with mqtt.js's own Error and nothing is sent. To audit your code, look for `unsubscribe(` calls whose argument is not a string or an array of strings.
- **`subscribe` accepts only a non-empty string, an array of non-empty strings, or a plain `{ topic: { qos } }` object, and `qos` must be 0, 1 or 2.** mqtt.js does not check these. Before, an empty string, a `String` object, an array item that is an empty string or a `String` object, an object with an empty key, an object value that is not an object with a numeric `qos` (`{}`, a number, a string, a boolean, an array, a function, or a `qos` that is a string, `null`, `undefined`, a boolean or a `Number` object), an array-like object, and a second argument that is not a number (a string, `null`, a boolean, an object) made mqtt-packet destroy the connection; because mqtt.js had already stored the list for re-subscribing after a reconnect, every reconnect sent it again and dropped the connection again (an endless reconnect loop). A `null` topic and array items that are not strings (a number, `null`, `undefined`, a hole, an object, a symbol, a bigint) rejected with a native `TypeError`; a number, a boolean, a bigint, a symbol, a function, a `Date`, a `Map`, a `Set` and `undefined` rejected with mqtt.js's `Invalid topic empty_topic_list`; a `qos` that is a number outside 0 to 2 (`3`, `-1`, `1.5`, `NaN`) subscribed silently with QoS 0. Now the call rejects before waiting for the connection and sends nothing, so the connection is not interrupted, with a fixed message that never prints the value: `invalid topic: must be a string, an array of strings or a { topic: { qos } } object` (any other type, including a `String` object, a `Date`, a `Map`, a class instance and any object that is not a plain object), `invalid topic: must be a non-empty string` (an empty string or an empty key), `invalid topic[1]: must be a non-empty string` (an array item, a hole in the array counts), `invalid topic: must be an object whose values are objects with qos 0, 1 or 2` (the value of an entry is not a plain object, or its `qos` is not 0, 1 or 2, also when missing) or `invalid qos: must be one of 0, 1, 2` (the second argument, checked for a string or an array; the object form takes `qos` from each topic and ignores the second argument, as before). These checks come before the 65535-byte topic limit above, and the `qos` argument check after it. The per-topic `{ qos }` objects are now copied one level deep when the call is made (like the list of topics), so changing a `qos` while the call waits for the connection no longer changes what is sent. Valid calls are unchanged; an empty array and `{}` still reject with mqtt.js's own Error and nothing is sent (when the client is not online yet, only after the wait for the connection), and a topic with a misplaced wildcard (`a#b`) is still judged by mqtt.js (`Invalid topic a#b`, after the wait, the connection is not interrupted). **Calls that worked before and are now refused:** a `qos` of `3`, `-1`, `1.5` or `NaN` (second argument of the string and array forms, or the `qos` of an entry; it was silently changed to QoS 0), an entry whose value is falsy (`null`, `undefined`, `0`, `false`, `''`, `NaN`, `0n`; mqtt.js used the second argument as `qos`), a topic object or an entry value that is a class instance or has another prototype than `Object.prototype` or `null` (it was read like a plain object), and an entry value whose `qos` is not an own enumerable property (for example inherited or defined with `enumerable: false`; it was read, but the copy made when the call is made drops it). To audit your code, look for `subscribe(` calls whose first argument is not a string, an array of strings or a plain `{ topic: { qos: 0 | 1 | 2 } }` object, and whose second argument is not 0, 1 or 2.
- **`publish` accepts only 0, 1 or 2 as `qos`** (third argument; omitted or `undefined` is still 2). mqtt.js does not check it. Before, a `qos` of `3`, `-1`, `1.5`, `Infinity`, `true`, `{}`, `[]`, a string such as `'x'` or `'3'`, `3n`, a symbol, a function or an object with a `valueOf` rejected with a native `TypeError` (`Cannot read properties of undefined (reading '0')`; a revoked `Proxy` gave `Cannot perform 'get' on a proxy that has been revoked`), while `null`, `''`, `NaN`, `false` and `0n` resolved with `done` and were sent as QoS 0, and `'1'`, `'2'`, `[1]`, `[2]`, `new Number(1)`, `new Number(2)`, `1n` and `2n` resolved with `done` and were sent with that QoS (`'0'`, `[0]` and `new Number(0)` resolved with `done` too, but their packet was malformed and never delivered: the broker misread the next packet on the same connection, closed it, and the client reconnected; apart from these three, the connection was not interrupted in any of these cases). Now the call rejects before waiting for the connection and sends nothing, with the fixed message `invalid qos: must be one of 0, 1, 2` (the value is never printed; it is the same check and message as the `qos` argument of `subscribe`). The topic check of `publish` comes first and the `qos` check before the message is processed. **Calls that worked before and are now refused:** a `qos` of `null`, `''`, `NaN`, `false`, `0n`, a digit string such as `'1'` or `'2'`, `[1]`, `[2]`, a `Number` object or a bigint of 1 or 2 (they resolved with `done` and were sent), and `'0'`, `[0]` or `new Number(0)` (resolved with `done`, but malformed and never delivered), typically a value read from a configuration file or an environment variable without converting it to a number. Valid calls are unchanged. To audit your code, look for `publish(` calls whose third argument is not 0, 1 or 2.

### Breaking changes (aedes 2.x and subscription limit, versions after 1.0.106)
The server side was moved from aedes 1.2 to aedes 2.x (the version needed now is in *Breaking changes (aedes 2.2 and the storage path)* below). The public API keeps its signatures; what you may need to adapt:

- **Node.js >= 22.19 is required** (`package.json` `engines`), by aedes 2.x.
- **A connection may hold at most 1000 distinct topic filters** (new server option `opt.maxSubscriptions`, a non-negative integer or a numeric string; `0` means unlimited). aedes has no limit by default, so one client could make the broker store any number of filters. Choose the limit for your use: `WPubsubClientComu` holds one filter per function plus one for its reply topic. A filter over the limit is refused (SUBACK 128) and the others in the same request still take effect, so `subscribe()` rejects with mqtt.js's `Subscribe error: Unspecified error` (`error.packet.granted` shows the result of each filter) and the server `subscribe` event lists the refused filters with `qos` 128. Subscriptions already stored for a persistent session are restored in full when the client reconnects, even over the limit. An invalid value makes the constructor throw `invalid opt.maxSubscriptions: must be a non-negative integer`.
- **MQTT 5 clients are refused** (CONNACK return code 1, `Unacceptable protocol version` — the same answer aedes 1.x gave). aedes 2.x accepts them; this broker only offers MQTT 3.1.1 (and 3.1), as before. The clients of this package always use 3.1.1.
- Data written by 1.0.106 and earlier (`storage`) can be opened in place; offline QoS 1/2 messages are delivered after the upgrade.

#### `clear()` fixes (`WPubsubClient`, `WPubsubClientComu`)
- **`clear()` now always finishes.** While the connection was down (or still being made), or when it dropped while `clear()` was waiting for unacknowledged QoS 1/2 messages, `clear()` never returned. Now it returns; a `publish()` that can no longer be confirmed rejects with `Error('Connection closed')` (before, it never settled either; versions after 1.0.118 reject the string `'client cleared'`, see "fixed reject values" below).
- **`clear()` called inside an `offline` or `reconnect` listener now stops the client.** Before, the client kept reconnecting (or finished the connection it was just making).
- **`clear()` settles calls that are still waiting for the connection, and the process can end right after it.** `subscribe`, `unsubscribe` and `publish` called while the client was offline wait for the connection for at most 201 seconds and then reject the string `'exceeded attemptNum'`. Before, `clear()` left them waiting: their promise stayed pending until that time, and the timer behind it kept the Node.js process alive for up to 201 seconds after `clear()` returned. Now `clear()` rejects them at once with the same string `'exceeded attemptNum'` (the reject value is unchanged, only the time is earlier), and a call made after `clear()` while the client is offline rejects at once with the same string (a call made after `clear()` while the connection is still up, before it has closed, does not wait for the connection and is rejected at once by mqtt.js with `Error('client disconnecting')`, as before; versions after 1.0.118 reject the string `'client cleared'`, see "fixed reject values" below). As with a `publish` that `clear()` abandons, a call that has no `catch` handler now ends in an unhandled rejection at `clear()`; before, it rejected 201 seconds later (or never, if the process had ended first). `WPubsubClientComu` no longer logs `subscribe topic[...] catch` for the functions it had not subscribed yet when `clear()` was called.

### Fixes (server, versions after 1.0.111)
- **A failed read of retained messages no longer ends the process.** When a client subscribes, the broker reads the retained messages from `storage` and hands them to the new subscription. If that read failed (the storage was closed by `wps.clear()` while it was still running, or a stored record cannot be decoded), the error had no listener and became an uncaught exception that ended the process (with a damaged record, at every `SUBSCRIBE` of an authorized client). Now `WPubsubServer` emits it as `broker-error` with the original error, the retained messages of that `SUBSCRIBE` are no longer delivered, and the subscription itself works as usual. Public API, events and arguments are unchanged.
- **A failed removal of an old will message no longer ends the process.** On every connection the broker removes the stored will of that `clientId` before it stores the new one. If the removal failed (the storage was closed by `wps.clear()` while a client was still connecting, or the stored record cannot be decoded), the error had no handler and became an unhandled rejection that ended the process (with a damaged record, at every connection of that `clientId`). Now `WPubsubServer` emits it as `broker-error` with the original error and the connection goes on as usual. A failed removal at a normal disconnect, which used to be silent, is now emitted the same way. Public API, events, arguments and the publishing of will messages are unchanged.
- **Will messages the broker is not allowed to publish are refused or dropped (behavior change).** A will whose topic starts with `$SYS/` can never be published. A `CONNECT` with such a will is now refused with CONNACK `returnCode` 5 (not authorized) and reported as `broker-error` (before, the connection was accepted). Such a will already held in `storage` is removed during the periodic will cleanup and reported as `broker-error` with a fixed message that does not contain the will (the same applies to a will topic with more than 100 levels; versions after 1.0.113 also refuse it at `CONNECT`, see below). If publishing a will fails during that cleanup, the error is emitted as `broker-error` and the will is kept for the next round. Before, any of these could end the process. Will messages that are allowed to be published are published and removed as before; public API and event names are unchanged.

### Breaking changes (will messages, versions after 1.0.113)
A will message is published by the broker itself, so the check that rejects an invalid topic in a normal `PUBLISH` was never applied to it. `WPubsubServer` now applies it when the client connects. Event names and the public API are unchanged. To find affected clients after upgrading, watch for `broker-error` messages that start with `connection refused: will topic`.

- **A `CONNECT` whose will topic is empty or contains `#` or `+` is refused** with CONNACK `returnCode` 5 (not authorized) and reported as `broker-error` (`connection refused: will topic is not a valid topic name`); nothing is stored. Before, the connection was accepted, and on an abnormal disconnect the will was published as it was: a subscriber of `#` received a message whose topic is literally `#`, and a retained will was also stored as a retained message. A client that sets such a will must change it. Such a will already held in `storage` is removed by the will cleanup (`will message dropped: topic is not a valid topic name`).
- **A `CONNECT` whose will topic has more than 100 levels is refused** the same way (`connection refused: will topic has too many levels`). Before, the connection was accepted and the will was silently discarded at the disconnect.
- **A will that the cleanup fails to remove is no longer reported as dropped.** Before, `will message dropped: …` was emitted although the record was still in `storage`. Now only the original error is emitted as `broker-error`, the record is kept and a later cleanup round removes it; `will message dropped: …` is emitted once it has been removed.

### Breaking changes (startup notice, message size limits and service replies, versions after 1.0.115)
Server:

- **`WPubsubServer` prints one warning at start-up when no verification is set**, that is, when `opt.tokens` is omitted, `null` or `[]`: `[w-pubsub WPubsubServer] no verification is set, anyone who can connect can use this service; set opt.tokens to require it`, with `{ fn, reason: 'noAuthenticate' }`. It is printed with `console.warn` just before the server starts listening and does not depend on `opt.debug`. Connections are still allowed as before. To send it to your own log, give the new option `opt.funLog` (`(msg, info) => {}`); an error thrown by it does not affect the start-up. With tokens nothing is printed.
- **A packet from a client may be at most `opt.maxMessageBytes` bytes** (new server option, default `104857600`; an integer from 1 to 2147483647 or a numeric string). There was no limit before, so one client could make the server hold a message of any size in memory. The size is that of the whole MQTT packet (header, topic and payload): a packet of exactly the limit is accepted, a larger one closes the connection without being delivered or stored, and `client-error` is emitted with `packet too large` (MQTT 3.1.1 has no reply for it). An invalid value makes the constructor throw `invalid opt.maxMessageBytes: must be an integer from 1 to 2147483647`. What to know when you choose a limit:
  - it also applies to the `CONNECT` packet, which carries the token, the `clientId` and the will message; a limit smaller than that packet refuses every client;
  - it does not apply to what the server sends;
  - a client resends an unconfirmed QoS 1 or 2 message after every reconnect. If that message is over the limit, the connection is closed again each time and the `publish()` stays pending until `clear()`. The limit must therefore be larger than the largest message your clients send. A QoS 0 message over the limit is lost and its `publish()` still resolves `done`. In versions after 1.0.118 the clients of this package have the same option and refuse such a message before sending it, see "fixed reject values" below.
- **A connection that has not passed verification may send at most 524288 bytes, in at most 4096 reads** (fixed). This is more than the largest valid `CONNECT` packet needs, and data sent after a complete `CONNECT` is not counted, so valid clients are not affected; a connection that sends more is closed without a reply.
- The size limits do not limit the number of elements or the nesting depth of the JSON inside a message, and the number of connections is not limited.

Service calls (`WPubsubClientComu`):

- **A request that arrives while no `procFun` listener is registered is answered at once** with the fixed string `'no procFun listener'`. Before, the caller waited until its own timeout, or forever with `timeout` `0`. Register the `procFun` listener right after `new WPubsubClientComu(...)`, before any `await`. **When several clients provide the same function, the caller takes the first answer**, so this answer (and `'procFun timeout'` below) can arrive before the real result: every provider must handle all the functions it lists in `funcs`, and a client that only calls services must give `funcs` as `[]`.
- **The provider stops waiting for `pm` after its own `opt.timeout`** (the option that already sets the default request timeout; 300000 ms when omitted, `0` waits without a limit) and answers with the fixed string `'procFun timeout'`. Before, a `pm` that was never settled was kept forever and nothing was answered. Settling `pm` later sends nothing, and the work inside the listener is not cancelled. **If a function of yours takes longer than 5 minutes, give the provider a larger `opt.timeout` (or `0`)**, in addition to the timeout of the caller. With equal timeouts the caller usually gives up first and gets `'request timeout'`.
- **After `clear()` of the provider, an unsettled `pm` is neither waited for nor answered**; its caller is settled by its own timeout.

Options:

- **`opt.debug: true` now also reports option names the package does not know**, for example a misspelled `opt.token` given to the server: a fixed message for each name, once per process, printed with `console.warn` or handed to `opt.funLog`; the value is never printed. This covers `WPubsubServer` (new option `opt.debug`), `WPubsubClient`, `WPubsubClientComu` and the fourth argument of `reqServiceFunc`. Unknown names are still ignored, not rejected, and without `opt.debug` nothing is printed.

### Breaking changes (fixed reject values, client message size, foreign payloads and server `clear()`, versions after 1.0.118)
Clients (`WPubsubClient`, `WPubsubClientComu`):

- **Everything that `clear()` abandons now rejects a fixed string, not an `Error`.** An unconfirmed `publish()` abandoned by `clear()` rejects `'client cleared'` (before: `Error('Connection closed')`), and `subscribe`, `unsubscribe` and `publish` called after `clear()` while the connection is still up reject `'client cleared'` (before: `Error('client disconnecting')`). Calls that wait for the connection, or are made after `clear()` once the client is offline, still reject `'exceeded attemptNum'`, and calls that fail because the connection dropped still reject the `Error` of mqtt.js. After `clear()` this is decided first, so an invalid argument gets the same string. What to change: code that reads `err.message` of these two errors must compare the rejected value itself, for example `err === 'client cleared'`.
- **`reqServiceFunc` called after `clear()` always rejects `'client cleared'`.** Before, invalid arguments were reported first.
- **`publish` turns the message into JSON when it is called**, not after the wait for the connection. Changing the message object afterwards no longer changes what is sent, and a message that cannot be serialized rejects at once also while offline (the native error, as before). What to change: code that filled in the message object after calling `publish` must do so before.
- **A message may be at most `opt.maxMessageBytes` bytes** (new client option, default `104857600`; an integer from 1 to 2147483647 or a numeric string; same name, default and way of counting as the server option: the whole MQTT packet). A larger `publish` rejects `'invalid msg: must make a packet of at most opt.maxMessageBytes bytes'` before it is sent and the connection is not interrupted. For service calls a request over the limit rejects `'invalid input: must make a packet of at most opt.maxMessageBytes bytes'`, and when the answer is over the limit of the provider, the caller receives `'invalid result: ...'` or `'invalid reason: ...'` with the same ending. An invalid value makes the constructor throw `invalid opt.maxMessageBytes: must be an integer from 1 to 2147483647`. What to change: **if you changed `opt.maxMessageBytes` of the server, give the clients the same value**; before, such a message closed the connection after every reconnect.
- **A request that times out before it is sent is not sent any more**, also when the client had made a call before going offline (before, that request was still sent after reconnecting).
- **Topics, `opt.clientId` and `opt.token` must be well-formed strings** (no unpaired surrogate, as in `String.prototype.isWellFormed`); MQTT text fields are UTF-8, so such a string arrived as a different one. `publish`, `subscribe`, `unsubscribe` and `reqServiceFunc` reject `'invalid topic: must be a well-formed string'` (an array item: `'invalid topic[1]: ...'`) before waiting for the connection, and the constructors throw `invalid opt.clientId: must be a well-formed string` or `invalid opt.token: must be a well-formed string`. `WPubsubClientComu` does not subscribe a function whose request topic is not well-formed; the others are served and the failure is printed with `console.log` (a fixed message, without the topic). The content of a message is not affected: it is sent as JSON and arrives unchanged. To audit your values, check `v.isWellFormed()`.
- **The package no longer uses the listeners of the returned object.** Removing listeners (also `removeAllListeners()`) no longer stops waiting calls, service requests or replies, and emitting an event such as `message` yourself only reaches your own listeners. The events, their order and their content are unchanged.
- **`WPubsubClientComu` reads each option once** and uses the same values for the connection and for masking credentials. Before, an option defined as a getter was read twice.
- **`toJSON` of an `Error` is no longer called** when a service call sends it (before, it was called and its result was discarded). One exception remains: when a rejected value is a plain object with its own `toJSON` and what that `toJSON` returns contains an `Error`, the `toJSON` of that `Error` is still called while the value is checked for secrets; its result is not sent. An own property named `__proto__` of an `Error` is now sent like any other property.

Messages that were not published by this package (`WPubsubClient`, `WPubsubClientComu` and `WPubsubServer`):

- **Such a message now also carries its bytes.** `message` is still `''`, and the `message` event and `opt.handleMessage` now receive `{ topic, message, raw }`, where `raw` is a copy of the payload (`Uint8Array`; for text use `new TextDecoder().decode(raw)`). The `publish` event of the server passes `raw` as an additional last argument, after `qos`. For messages published by this package nothing is added. A payload that is exactly `{}` is what publishing `undefined` produces, so it counts as a message of this package. What to change: only code that compares the whole object, or the number of arguments, of such an event.
- **Nothing about such a message is printed any more** (before, the error of `JSON.parse`, which quotes part of the content, went to the console).

Server (`WPubsubServer`):

- **`clear()` runs once.** Calls made at the same time or later share the same promise and get the same result (before, a second call could reject).
- **A step that fails no longer stops the others.** `clear()` closes the broker, the port and the storage in this order; when one step fails the remaining ones are still done, and `clear()` then rejects with the first error. Before, the port and the storage stayed open, so a new server could not use them.
- **`clear()` called before the server listens** (the name in `opt.host` is still being resolved) waits until listening has started or failed and then closes, so the port is free when it returns. Before, it returned earlier and the server started listening afterwards. `server-listen` is not emitted any more once `clear()` has been called.
- **`opt.tokens` must contain well-formed strings**, for the same reason as above; otherwise the constructor throws `invalid opt.tokens[i]: must be a well-formed string`.

### Breaking changes (rejected service requests and `raw`, versions after 1.0.119)
- **A service request that has been rejected is not sent any more**, whatever the reason (`'request timeout'`, `'connection lost'`, `'client cleared'`, a failed subscription). This covers a request that waits for the connection and, when the server did not keep the client's session (always the case without `clientId`), also a request that was sent but not yet confirmed by the server when the connection dropped. Before, only a request that timed out while waiting for the connection was covered. An ordinary `publish` is unchanged: an unconfirmed QoS 1 or 2 message is sent again after reconnecting.
- **A rejection does not mean that the request was not executed.** The provider may have received the request before the connection dropped. With a fixed `clientId` whose session the server keeps, a request that was sent but not confirmed before the drop is still delivered after reconnecting, even if it has timed out in the meantime. What to change: before sending a non-idempotent request again, check whether it was executed, or put an id of your own in `input` so that the provider can recognize a repeated request.
- **A request that is rejected while it waits for the connection releases its timer at once.** Before, the timer stayed until the client was online again, until `clear()`, or for about 201 seconds.
- **Requests and answers no longer go through the `publish` method of the returned object** (the message is turned into bytes once, for both the size check and sending). The bytes on the wire are unchanged. What to change: only code that replaced `publish` on a `WPubsubClientComu` object to observe service calls; use the `publish` event of the server instead.
- **The `message` event and `opt.handleMessage` each get their own `raw`.** Changing the bytes in place in one of them no longer changes what the other one gets. The listeners of the `message` event still share one object. What to change: only code in which a `message` listener prepared the bytes for `opt.handleMessage`; do it inside `opt.handleMessage`.
- **`mqtt` 5.18.1 or later is required, and `resubscribe` is an ordinary topic name in the object form of `subscribe`.** `{ resubscribe: { qos: 1 } }` subscribes to the topic `resubscribe`; `{ resubscribe: true }` now rejects with `invalid topic: must be an object whose values are objects with qos 0, 1 or 2` before waiting for the connection. Before, mqtt.js took this key as a flag and this package did not check it. What to change: remove `resubscribe: true` from the object; subscriptions are restored after reconnecting without it.

### Breaking changes (requests not sent yet, `clear()` while an argument is read, versions after 1.0.120)
- **Only a request that had been sent can reject `'connection lost'`.** A request that had not been sent yet when the connection dropped (made while offline, or the connection dropped again right after reconnecting) keeps waiting, is sent exactly once when the client is online again, and otherwise rejects `'request timeout'`. This holds with and without `clientId`. What to change: code that expects `'connection lost'` for every request made before a drop must also expect the normal result.
- **Calling `clear()` while an argument of the same call is read rejects `'client cleared'`** and sends nothing: in `toJSON` or a getter of the message given to `publish`, or in a getter of the topics given to `subscribe` or `unsubscribe`. The value is the same whether the client is online or offline, and whether or not the argument is valid or over `opt.maxMessageBytes`.
- **`by` of the `settle` event of `optReq.onTrace` is `'timeout'` when the request timed out**, and `'pm'` for every other outcome (a response, `'connection lost'`, `clear()`, a failed subscription or publish). The rejected value of a timeout is the fixed string `'request timeout'`.
- **The `message` event and `opt.handleMessage` also get separate `raw` bytes when the application replaces `emit`** on the returned object and has no `message` listener.

### Breaking changes (aedes 2.2 and the storage path, versions after 1.0.121)
The server side now needs aedes 2.2.1 or later (`package.json` declares it, a normal install gets it). Options, events and the public API are unchanged, and `storage` written by earlier versions can be opened in place. The clients of this package need no change unless one of the points below names them.

- **A relative `opt.storage` is resolved when `new WPubsubServer(opt)` is called.** Changing the working directory afterwards does not move the database. What to change: code that relied on calling `process.chdir()` after the constructor must call it before, or give an absolute path.
- **A client whose subscriptions overlap gets each message once.** This also holds after unsubscribing one of them, for messages kept while the client was offline, and after the server has been restarted. While the client is connected the message arrives with the highest `qos` among the matching subscriptions, never higher than its own; a message kept while the client was offline arrives with its own `qos`. Retained messages (published by a client of another library) are the exception: when subscribing, they are sent once for each filter they match.
- **A QoS 2 message is only accepted once the server has answered it.** A client of another library that sends a QoS 2 `PUBLISH` and disconnects without waiting for the answer (`PUBREC`) may not have the message delivered. With this package, wait for `publish()` to resolve before calling `clear()`.
- **A connection with a fixed `clientId` can have at most 1000 QoS 2 messages that the server has received and the client has not finished.** They are counted across reconnects. The clients of this package finish them by themselves after a reconnect in the same process. A process that ends in the middle of a publish leaves its message counted: when 1000 have piled up, the next QoS 2 publish with that `clientId` closes the connection and the server emits `client-error` (`maxInflightInbound exceeded: …`). What to do: connect once with the same `clientId` and a clean session, or restart the server.
- **A client may send packets before it has received `CONNACK`, but at most 42.** They are handled in order after the login succeeds, and none of them is handled when the login is refused. With more than 42 the connection is closed without `CONNACK`. The clients of this package wait for `CONNACK`.
- **Without `clientId`, a QoS 2 message whose connection drops before the server's `PUBREC` arrives can be delivered twice**, because the message is sent again in a new session. With a fixed `clientId` it is delivered once.

### Earlier upgrade notes (server moved from aedes 0.51 to 1.2)
The server side was moved from aedes 0.51 to aedes 1.2. The public API (`new WPubsubServer(opt)`, events, `clear()`, and the client classes) keeps its signatures; what you may need to adapt (the current Node.js requirement and versions are those of *Breaking changes (aedes 2.x and subscription limit)* above):

- **Node.js >= 22.19 is required** (aedes is ESM only). The UMD build (`dist/w-pubsub-server.umd.js`) loads aedes with `require`, which this Node version supports (`require(esm)`).
- **Start-up is asynchronous inside, the constructor is still synchronous.** The port starts listening immediately as before; connections are held until the broker is ready, so clients may connect right after `server-listen`.
- **`clear()` now also closes the LevelDB storage**, so a new `WPubsubServer` can use the same `storage` right after `await wps.clear()` in the same process.
- **A broker that fails to start** (for example, `storage` is locked by another process) emits `broker-error` (connections are closed); it no longer ends the process with an unhandled error.
- aedes 1.x defaults: `drainTimeout` 60000 ms (a client that does not drain its socket within 60 s is disconnected) and `maxInflightInbound` 1000.
- Data written by older versions (`storage`) can be opened in place; subscriptions and offline QoS 1/2 messages are kept.
- `aedes`, `aedes-persistence` and `aedes-persistence-level` must be upgraded together (this package declares `^2.2.1`, `^11.0.0`, `^9.2.0`); the client uses `mqtt` `^5.18.1`. With `mqtt` 5.16 a client whose CONNECT is refused (for example a wrong token) gets `error` then `close` and does not reconnect automatically.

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

- **Call and arguments.** The function is called once for every received message with `{ topic, message }`, the same values as the `message` event of that message, which is emitted first (a message that was not published by this package also has `raw`, a copy separate from the one of the event, see "foreign payloads" above). Its return value is only used to tell success from failure.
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
