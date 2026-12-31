<p align="center">
  <a href="https://ethernity.cloud" title="Ethernity Cloud">
    <img src="https://ethernity.cloud/images/dark_gradient_logo.svg" alt="Ethernity Cloud logo" width="244" />
  </a>
</p>

<h3 align="center">The JavaScript implementation of the Ethernity CLOUD protocol</h3>

### Installation

To begin developing with the Ethernity Cloud Runner, you can easily set up your environment by installing the package
using npm:

```console
$ npm install @ethernity-cloud/runner --save
```

This command will install the Ethernity Cloud Runner package and save it as a dependency in your project. With the
package installed, you're ready to start utilizing the Ethernity Cloud Runner functionality and explore its capabilities
for your application development.

### Environment Prerequisites

#### 1. IDE

For a streamlined development process, we recommend using Visual Studio Code—a powerful and versatile code editor that
offers a seamless experience for developers. You can download Visual Studio Code from the
official [website](https://code.visualstudio.com/).

After running the IDE, a new workspace will be created, where you can start developing the framework and code.

#### 2. Framework

Using a Terminal within the IDE workspace, follow these steps to set up your framework of choice.

**Node.js:**
Node.js is an open-source, server-side JavaScript runtime environment that allows developers to execute JavaScript code
outside of a web browser. It uses an event-driven, non-blocking I/O model, making it highly efficient and suitable for
building scalable and real-time applications.

Install Node.js on your local machine by following the instructions provided
here: [Node.js Download](https://nodejs.dev/en/download/). The runner runs on Node.js 20.19.0 or later, the least version its dependency `@noble/post-quantum` declares; it draws each request's challenge with the global `crypto` of Web Crypto, which browsers define and Node.js defines from 19.0.0 on.

#### 3. Wallet Setup

A wallet is a crucial tool within the Ethernity Cloud ecosystem, empowering users to securely store and transfer their
data for processing. As a developer, having a Web3 dApp testing wallet is necessary.

The wallet setup process with Metamask is detailed
here: [Getting started with MetaMask](https://support.metamask.io/hc/en-us/articles/360015489531-Getting-started-with-MetaMask).

Ethernity Cloud runs on several networks. Set up your wallet for the network you intend to use (see the **Networks** section below for the full list and chain IDs). This release serves the PoX 2.0 testnets:

- Bloxberg testnet and Polygon Amoy
- IoTeX Testnet, Ethereum Sepolia, and LitVM LiteForge

The mainnets run the PoX 1.x contracts, which `npm install @ethernity-cloud/runner@1` serves.

### 4. Code execution

To execute a new task using the Ethernity Cloud Runner, follow the template below. A task runs on a dApp's securelock, the image its developer published (with the SDK's `ecld-publish`), against the trustedzone the securelock was built against; the runner seals the code for the trustedzone, adds it to an IPFS API of your own, sends the request and reads the result.

```javascript
import EthernityCloudRunner from "@ethernity-cloud/runner";
import { ECRunner, ECStatus } from "@ethernity-cloud/runner/enums.js";

// The name the dApp's securelock was published under.
const PROJECT_NAME = "my-dapp";

const executeTask = async () => {
    const code = `___etny_result___("Hello, World!")`;

    // Progress updates (encrypting, submitting, waiting for a node, reading the result, ...).
    const onProgress = (e) => {
        console.log(`[${e.detail.progress}] ${e.detail.message}`);
    };

    // Fired once, at the end of a run whose result is a success; the result is on the runner then.
    const onSuccess = async () => {
        const result = await runner.getResult();
        console.log(`Task Result: ${result}`);
    };

    // Fired once, at the end of a run that failed.
    const onError = (e) => {
        console.error(e.detail.message);
    };

    // No network address -> Bloxberg testnet + the browser wallet. Under Node.js
    // pass a wallet: new EthernityCloudRunner(undefined, { privateKey }).
    // To target another network pass its token address, e.g.
    //   new EthernityCloudRunner(ECAddress.POLYGON.TESTNET_ADDRESS, { contracts: { pox, token } });
    const runner = new EthernityCloudRunner();
    // The task's files are added to an IPFS API of your own (a Kubo RPC API).
    await runner.initializeStorage('http://127.0.0.1:5001');

    // Events are dispatched named by the runner's status (the ECStatus values).
    runner.addEventListener(ECStatus.DEFAULT, onProgress); // "Running" updates
    runner.addEventListener(ECStatus.SUCCESS, onSuccess);
    runner.addEventListener(ECStatus.ERROR, onError);

    const resources = { cpu: 1, memory: 1, storage: 40, bandwidth: 1, duration: 1 };
    // run(resources, secureLockEnclave, code, nodeAddress = '', trustedZoneEnclave = null, options = {})
    await runner.run(resources, PROJECT_NAME, code, '', ECRunner.BLOXBERG.PYNITHY_RUNNER_TESTNET);
}

await executeTask();
```

The package's `package.json` names `runner.js` as its main file and no exports map, so a file of the package is imported by its name: `@ethernity-cloud/runner/enums.js`.

### Choosing the trustedzone

`run()` and `runSession()` take `trustedZoneEnclave`, the trustedzone the securelock was built against. It defaults to the one `setNetwork()` chose, else the network's pynithy trustedzone (`etny-pynithy-testnet-pox20` on the bloxberg testnet); a nodenithy dApp passes `etny-nodenithy-testnet-pox20` (`ECRunner.BLOXBERG.NODENITHY_RUNNER_TESTNET`).

A securelock published without a CAS (`<project>-unsafe`) runs on an `-unsafe` network, which a runner made with its network's address chooses by name with `await runner.setNetwork(<network>, 'TESTNET_UNSAFE', { pox, token })`. The runner's table holds four, beside the testnets of Bloxberg (`'BLOXBERG'`), Polygon Amoy (`'POLYGON'`), Ethereum Sepolia (`'SEPOLIA'`) and LitVM LiteForge (`'LITVM'`); IoTeX's testnet has none. An `-unsafe` network has the chain of the network it is named after, and its contracts are the ones the third argument names; its trustedzone is `ECRunner.<network>.PYNITHY_RUNNER_TESTNET_UNSAFE` (`etny-pynithy-testnet-pox20-unsafe`, `ecld-pynithy-amoy-pox20-unsafe`, `ecld-pynithy-ethereum-sepolia-pox20-unsafe`, `ecld-pynithy-litvm-testnet-pox20-unsafe`), and a nodenithy dApp passes `ECRunner.<network>.NODENITHY_RUNNER_TESTNET_UNSAFE`. The runner runs an `-unsafe` trustedzone only on an `-unsafe` network and runs nothing else there, so a task that runs without a CAS always says so in the network it names.

### Session inputs and outputs

`runSession()` returns a session handle; a session's request buys `relaysPerHour` x its hours rows in each direction, and one of fewer than 2 (an input and the close row) is refused before anything is sent. `session.sendInput(text)` seals the input to the trustedzone for this order, adds it to your own IPFS API, which must answer the CID the runner gives its bytes before any row names it, and writes its input row with the seq the enclave expects and its tag; it returns the input's handle, `{ orderId, position }`, the order and the position of its row. It waits for the order's start and for its own earlier input, and for a read of the session's state and rows made for it (no output's object is fetched for it); it sends nothing from 600 s before the order's end on, by that read's block time and by the head's time read once more after the input is added to your IPFS API, past 256 messages, or where the rows bought leave no output row for an answer or only the close row's place. A message above the bound the validators check is told before it is sent: above the bound of a message (the parameter set's `messageMaxBytes`, else 20,971,520 bytes), or above what is left of the 1,073,741,824 bytes of a session's inputs together (`SESSION_BYTES`), counted over the sealed inputs the handle itself sent: a handle `attachSession` gives counts from its making, and the inputs sent before the attach are not in its count. `session.awaitOutput({ orderId, position }, timeoutSeconds)` waits for the output that answers the input row at that position of the order, `session.pollOutputs()` gives the outputs not given before, `session.waitOutputs(count, timeoutSeconds)` waits for `count` new ones and gives what it holds at its time-out, and `session.onOutput(callback)` delivers each one as it arrives. The session is read at one block of the chain, its rows walked back from the blocks `sessionOf` names, and every wait counts the chain's time. An output is `{ position, ack, rowAck, status, code, name, cid, data, block, why }`: `position` its row's, `status` `ok`, `error` or `late` (a row of status `save` gives no output), `code` a task code or a session notice and `name` the name of an error row's code (`SESSION_ERROR_CODE_NAMES`, else the task code's), `ack` the position of the input row it answers (-1 for none; `rowAck` the row's 64-bit ack as a decimal string), and `data` the output's text, opened with the request's result key, and `why` `null` where its object opens. The runner uses no output before the session's start has verified against the trustedzone's certificate and the order's proof key, and uses a row only once it is 119 bytes of version 2 and its tag verifies at its position. An output whose stored object does not open carries `data: null` and `why`, the test it failed; an object not served 600 s of chain time after the runner first found it so is given with `why: 'pointer'`, and the outputs after it wait with it. An answer that cannot come ends `awaitOutput` with a `SessionError` whose `reason` is `rows-used`, `terminated`, `closed` or `program-ended`.

`await runner.listSessions({ hours })` gives the entries of `listRequests({ hours })` that are session requests whose order is processing, and `await runner.attachSession(orderId)` gives the handle of such a session of the wallet, in a process that made none of it: its request's strings and keys are read again (the key store holds its keys), no securelock is named, and the trustedzone's certificate and key set are those of the build of the request's trustedzone under which the session's start verifies, the newest build first and then the name's builds from its first. `session.handles()` gives the handles of the order's input rows. `attachSession(orderId, { approve = true } = {})` acts on the order it names and on no other: an order that runs, and one that has ended, gets its handle and nothing is sent. An open order is approved first: where it ends unapproved meanwhile (its node rejected it, or it ended), the call ends with a `RequestError`, makes no handle and cancels nothing: `Order <order> ended unapproved: attachSession() approves no other order and makes no handle. At block <block> request <id> ` and what stands of the request at that block (`is AVAILABLE with its escrow: listRequests() names the order a node places on it, and cancelRequest(<id>) returns the escrow.`, `is booked by order <placed>: attachSession(<placed>) approves it and gives its handle.` or `is canceled: ` and what came back of its escrow, see "Task resources"); an order another send approved meanwhile gets its handle. Where its end lies too near to run it is rejected and its request cancelled, a `NoNodeError` (`Order <order> ends too near to run: it is rejected, and request <id> was cancelled; its escrow is in your balance inside the PoX.`; where its node's rejection ended the request first, no cancel is sent and the message says what came back of the escrow); where a node placed an order on the request before the cancel, a `RequestError` (`Order <order> ends too near to run: it is rejected, and a node placed order <placed> on request <id> before its cancel: attachSession(<placed>) serves that order.`); where the rejection is refused because the order is not open by then, nothing is cancelled and its status decides. With `{ approve: false }` an open order is neither approved nor rejected, nothing is sent for it and the runner tells `Order <order> waits for its approval and was not approved: its handle sends nothing until the order is approved, which attachSession(<order>) does.`; the handle's `sendInput()` and `close()` end with a `SessionError`, `Order <order> waits for its approval: nothing was sent. attachSession(<order>) approves it.`, until the order holds an approval time, and then count its start deadline from it. A request whose keys the key store does not hold ends the call with a `RequestError`, `The keys of request <id> are not in <location>: its result could not be opened. Attach where they are`, then `, or cancelRequest(<id>).` for a request available or whose order is open, `, or terminateOrder(<order>).` for an order that runs, and `.` for an order that has ended or a request canceled. Of an order that is processing at its last read, `attachSession` tells the bill (`CLOSE_BILLS`, see "Closing a session") once it has made the handle, which reads the order at a block not below that read.

### Closing a session

`session.close(wait = true)` writes the session's close row, or terminates the order where the rows bought leave no place for it among the inputs; nothing is sent to a session whose inputs are closed or that is closed. The close row stands once the PoX records its block's time (`orderCloseRowAt`); a close row the network refuses or that reverts has the session read again, and where its inputs are closed or it is closed by then the refusal is told and `close()` goes on as for such a session, else the refusal ends `close()`. A session's order is billed as the runner tells it in one line (`CLOSE_BILLS`): "A paying verdict without a bound bills order <order>: closed by its close row and not terminated, from its placement to the latest of that row, its session's last output row and its result, in whole hours rounded up, one at least and its <hours> booked hours at most; with a result, no close row and no termination, the same to the time of its result, and no hours where its session never started; with no result, no close row and no termination, its <hours> booked hours; terminated, to its termination, whatever close row it holds; and it refunds the rest of the escrow. terminate() ends the bill at the termination, and so does terminateOrder(<order>)." The line is told by `runSession()` once its handle is made, by `attachSession()` once it has made the handle of an order that is PROCESSING, and by `close()` before its close row where 3,600 s or more of the order are left: with less than an hour left a paying verdict bills the booked hours whatever lands. With a wait, `close()` then waits for the order's result. Where the order holds none once the limit of a final result has passed since the close row's block time (`limitSeconds` of the parameter set in force at the order's approval, else the seconds of the network's run allowance) and while 3,600 s or more of the order are left, it tells once (`CLOSE_AWAITS`), with the hours the reader's `settlementOf` answers at that block where that read answers, and goes on waiting; `terminate()` and `terminateOrder(<order>)` can be called meanwhile. `terminate()` of an order that is processing and not terminated says what a termination pays, and how long, in seconds and in blocks, the lowest input no output answers has been on its way where that input is not late at a termination (its limit `inputSeconds` and `inputBlocks` of the parameter set in force at the order's approval, else the network's; late is its seconds above the limit's seconds and, where the limit's count of blocks is not 0, its blocks above that count as well; of any other order it says neither, and the answer or the refusal of `terminateOrder` stands); its seconds count from the later of its input row's block time and the run's start (`sessionOf`'s `startedAt`) plus the order's run allowance (the seconds of the parameter set in force at the order's approval, else the network's), and are 0 before that time; its blocks count from its input row's block to the block of the read. With `wait` true `close()` and `terminate()` then wait until the order has ended and return its result, read as a task's is with the keys of the session's request, with `outputsCounted` (the output rows the result counts), `unanswered` (the handles of the inputs no output answers) and `foldMatches` (whether the result's field 9 is the start head folded over those rows; a difference is told and changes nothing else), and `sessionStarted` `true`; the result's text is the securelock's session summary. Of a session that never started (its order ended before its start, terminated, expired or given a result), the summary is the result's members with `unanswered` `[]`, `foldMatches` `null` and `sessionStarted` `false`, which `terminate()` returns once the order has ended; `close()` of a session with no start at its start deadline ends with a `SessionError` (`Order <order> has no start at its start deadline <deadline>: nothing was sent.`). A handle answers one summary: `close()` and `terminate()` do not wait for it behind each other, both answer the same summary, and once it is answered a later `close()` or `terminate()` sends nothing and returns it (`null` with `wait` false); a read of the result that ends with an error keeps nothing, and the next call reads again. An application that does not read it calls `session.close(false)`, which returns once the close row is mined. A program that ended before its session opened ends `awaitOutput` with `program-ended` and its code, and the handle terminates the order unless `session.setTerminateEnded(false)` was called.

### The runner's and a session's status

`runner.getStatus()` gives the runner's `ECStatus`: `"Running"` from a run's start, `"Success"` or `"Error"` once a run of `run()` has ended or a run has thrown (a session's handle and `attachTask`'s answer leave it `"Running"`); an `attachTask()` that throws once it has begun leaves it `"Error"` and dispatches the error's message once, as `runSession()` does, and the error is thrown as it is. A session's handle reads the session at one block for each of these: `await session.getStatus()` gives `{ orderId, running, sessionStatus, terminated, remainingSeconds, admitted, inputs, outputs, unanswered, outputsGiven }`; `await session.isRunning()` whether the session has started, its status is 1 or 2, its order is not terminated and its end lies ahead; `await session.remainingSeconds()` the chain's seconds to the order's end, 0 at or past it.

### The result of a task

The runner waits for an order's end at one block of the chain and reads its stored result from the order's one `OrderResult` log, held to `orderResultDigest`. It accepts a result only where that stored result reads as the validators read it: a transaction of `_addResultToOrder` for this order, addressed to this network's protocol contract and signed for this chain by the wallet derived from the task's challenge, the result's form and its tag over the file it names, its twenty-two fields and its task code (`storedResult.READ_TESTS`); the first test that fails is the result's `resultReading`, and its file is then not read, but under `fields` and `noCode`, where the result's signer and its tag stand: such a result is the enclave's result of the order in no form the validators pay, and its file is read and given. What an end means is one row of `resultReport.ROWS` for each task code, class of the securelock and reading of the result: who the end lies with, what is paid, and whether the runner sends the task again as a new request, which it does only where the row says so, the order's request serves it no more and the order's session holds no output row. A result's `report` names its row and `resultTold` what the runner tells of it; a run whose result is not a success ends in `ECStatus.ERROR`, its result kept. A result that names no file (a task that ends under `CONFIG_ERROR` (32) because its challenge holds no result key) is given with its code alone.

The file the stored result names, `result.txt`, is opened with the request's result key and its text held to field 2 of the result string: field 2 is the result's digest (HMAC-SHA-256) of the text under the result digest key, a key derived from the request's challenge, over the order's head (the chain id, the protocol contract, the order and the task wallet, the signer of the stored transaction); where the trustedzone itself ended the order over a fixed text of the specification under that text's task code (`resultReport.FIXED_TEXTS`), field 2 is the text's SHA-256, which the runner takes only under that code and of a stored result whose every test stands. A `result.txt` that does not open, or whose text field 2 does not hold, is told in the log and gives the answer `result` and `resultValue` `null` and `resultNote` the reader's test it fails (`its result.txt does not open (checksum)` where field 2 does not hold the text), and the request is not sent again; `success` stands by the stored result's tests and its code alone, so a result of code 0 whose text does not open answers `success` `true` beside `result` `null`.

A payload ends by giving its result: `___etny_result___(value)`, or `ecld.result(value)`, which also attaches the states the task touched. The securelock gives the result as an envelope, one JSON object `{ ecld: 1, type, data, esr }` (`type` `json`, `text` or `base64`, `data` the value, `esr` the states it names), which the runner takes as an envelope only where it is bound to the order (its `order_id` the order's id and its `challenge` the run's enclave challenge); any other text is the result as it stands. `await runner.getResult()` gives the string view: of a `json` result the source text of its member `data`, of a `text` or `base64` result its `data`, of any other text the text. `runner.getStructuredResult()` gives the typed view `{ type, data, esr, raw }`: `data` the typed value (a JSON value, each number JavaScript does not write back as its text standing as that text; the bytes of base64; a string), `esr` the states the result names (see "What a result carries of states"), `raw` the result's text as received; and of a result read from the chain the members beside them: `resultReading`, `resultNote`, `runBlock`, `runStartedAt`, `startRecordedAt`, `report`, `resultTold`, `resultStates`, `outputsCounted`, `outputHead`, `landedAt`, and on an order canceled with no result `ended` and `outcome`. Every member is JSON's: `JSON.stringify` gives the view whole.

### Suite 2: the key sets, the seals and the result key

Every request this runner sends is of suite 2, the post-quantum suite, the only one a PoX 2.0 network takes; its payload and input strings begin `v4:` (a session's input string `v4s:`).

Before it seals anything, the runner reads the suite-2 key sets of the dApp's securelock image and of the trustedzone image in the Image Registry and, on a network that is not `-unsafe`, holds each to the validators' record of its digest, read through the protocol contract's approvals contract. An image whose key set is missing, malformed or not the recorded one is refused: the run fails with a `KeySetRefusedError` that names the image and the check, and no request is sent.

For each request the runner draws a challenge and makes a result key pair of its own (MLKEM768-X25519, 32 random bytes; nothing of it comes from the wallet). It seals the challenge and the result key's public half to the trustedzone's suite-2 key, and seals the code and the input dataset bound to the sending account, the chain, the protocol contract and that challenge: a sealed file opens only in an order of a request that carries the same challenge and is sent by the same account on the same chain. The enclave seals the result to the request's result key; only its holder can open it.

The result key and the challenge of a request are kept in the key store under the CID of the request's stored challenge, before the request is sent, as an entry sealed by the wallet: AES-256-GCM under a key made from the wallet's signature of a fixed text (`Ethernity Cloud result keys, version 1`, which names the account; signing it sends no transaction and costs no gas). The wallet is asked for that signature before its first request and when `listRequests()` reads whether the store holds a request's keys (`keysHeld`), and the runner holds it in memory; a wallet whose key the program holds signs it twice and the two must be equal, and a wallet that signs it differently each time sends no request. `configureResultKeyStore({ seal: 'none' })` keeps the entries not sealed, and no signature is asked. The store: in a browser IndexedDB (database `ethernity-cloud-runner-keys` of the dApp's origin, whose persistence the runner asks for), under Node one file an entry, `<challenge CID>.key`, under `~/.ethernity-cloud/keys` or the directory `ETHERNITY_CLOUD_KEY_DIR` names (readable by the user alone, flushed to the disk before the request is sent), elsewhere in memory; a run whose store can lose its keys (memory, or a browser that does not persist the database) says so before its request. A result can be opened later, or on another machine, only with its entry: there `await runner.attachTask(orderId)`, or `attachTask({ request: id })` of a request no order took yet, goes on with the task from where its request stands and answers its result's object. A lost entry cannot be recovered by anyone, and the results sealed to it cannot be opened. `runner.exportResultKey(challengeCid)` gives the entry not sealed, to keep where you choose; `configureResultKeyStore({ directory })` or `configureResultKeyStore({ store })` chooses another directory or a store of your own (`put(name, text)`, `get(name)`, `delete(name)`, `names()`, `location()`); the runner itself never calls `delete`: an entry is removed by your own call alone.

`await runner.exportResultDigestKey(challengeCid)` gives the request's result digest key, 64 lower-case hex digits, and nothing else of the entry (a request the store holds no keys of ends as `exportResultKey` does, with a `ResultKeyStoreError`), for a party that is to hold a result's text to its field 2: `await taskDigest.textIsField2({ text, field2, resultDigestKey, chainId, pox, orderId, taskWallet })` (`@ethernity-cloud/runner/taskDigest.js`) answers whether `field2` is the result's digest of `text` (a string, taken as its UTF-8, or a `Uint8Array`) under that key, and needs no runner and no key store. It takes the key as 64 hex digits, `0x` before them or not, or as 32 bytes. Such a party holds a text with the result digest key and the order's public values: the chain id, the PoX, the order's id and the task wallet, which is `sessionOf(orderId)`'s and the signer of the stored transaction; field 2 is field 2 of the result string of the order's stored result on the chain. It tests nothing of the request with the key, and the key gives neither the request digest key, nor the proof key, nor the client challenge. A fixed text the trustedzone ended an order over is told by its SHA-256 and needs no key; `textIsField2` answers of the keyed form alone. No call of the runner gives the request digest key.

`attachTask` never sends the task again (the runner does not hold its code). Before anything is approved it reads the request's strings, the keys the key store gives under its challenge's CID (else it ends naming where they are not and the call that serves the order, as `attachSession` does) and that an endpoint serves each file the strings name (else it ends naming the file); then a request no order took waits for a node, an open order is approved, or rejected and its request cancelled where its end lies too near to run (a `NoNodeError`; a `RequestError` naming the order a node placed on the request before the cancel, `attachTask(<placed>) serves that order.`; where the rejection is refused because the order is not open by then, nothing is cancelled and the order is approved or waited for as any other), and a running or ended order's result is read. A request that is canceled ends the call with a `RequestError`, `Request <id> is canceled; ` and what came back of its escrow (see "Task resources"). An order or a request of another wallet is refused. A run's request whose wait ends with an error names how its escrow comes back: `runner.cancelRequest(id)` while no order of it runs, and once a node has placed an order on it `listRequests()`, which names the request with its order and the order's status, and `attachTask(orderId)`, which goes on with the task, or for a session's request `attachSession(orderId)`, which approves the order and gives a handle that closes it, and `listSessions()`, which names the order once it is approved and runs.

### Events subscription

The runner extends `EventTarget` and, as a run moves through its lifecycle, dispatches `CustomEvent`s **named by the runner's status**. You therefore subscribe using the `ECStatus` values, not a separate event-name enum:

| Event name (`ECStatus`) | Value | When it fires |
| --- | --- | --- |
| `ECStatus.DEFAULT` | `"Running"` | Every event of a run before its end: encrypting, submitting, waiting for a node, approving, processing and reading the result. |
| `ECStatus.SUCCESS` | `"Success"` | The end of a run whose result is a success: one event, the last of the run. |
| `ECStatus.ERROR` | `"Error"` | The end of a run that failed (an order that ended without a result, a result that fails a test or carries a non-zero task code, a refusal, an error): one event, the last of the run. |

Every event's `detail` is `{ message, status, progress }`:

- `message` — a human-readable message for the current step.
- `status` — the `ECStatus` value (same as the event name).
- `progress` — a phase label from `ECEvent` (e.g. `"Encrypting task"`, `"Waiting for network"`, `"In Progress"`, `"Downloading result"`, `"Finished"`), useful for driving a progress UI.

```javascript
// Progress: use e.detail.progress for the phase and e.detail.message for detail.
const onProgress = (e) => {
    console.log(`[${e.detail.progress}] ${e.detail.message}`);
};

// Success: the result is available on the runner once this fires.
const onSuccess = async () => {
    const result = await runner.getResult();
    console.log(`Task Result: ${result}`);
};

// Error: something went wrong; e.detail.message explains what.
const onError = (e) => {
    console.error(e.detail.message);
};

runner.addEventListener(ECStatus.DEFAULT, onProgress);
runner.addEventListener(ECStatus.SUCCESS, onSuccess);
runner.addEventListener(ECStatus.ERROR, onError);
```

A run (`run()`, `runSession()`, `attachTask()`) begins, once the run before it on the runner has ended, from `ECStatus.DEFAULT` and `ECEvent.INIT`, as a first run does: its events are named `"Running"` until its end, and until it keeps a result of its own `getResult()`, `getResultTaskCode()` and `getStructuredResult()` answer null and `getLastError()` null. The log, its level and the storage stand across runs.

A run of `run()` on the chain ends with one end event, dispatched once its result, its task code and its typed view are kept: named `"Success"` where every test of the stored result stands and its code is 0, else `"Error"`. Its message is the end's sentence, a space and `The unused escrow returns to your balance inside the PoX when the validators judged the order; the next request draws on it, withdraw() takes it out.`; `getLastError()` gives the end's sentence alone, and the log holds the two sentences as two lines. A run that throws before a result (a refusal before anything is sent, an error after the request) ends with one `"Error"` event whose message is the error's, and its promise rejects with that error. In LOCAL mode a run ends with one event too, with no sentence of the money. `runSession()` answers its handle and `attachTask()` the result's object: neither keeps a result as the runner's last, and neither dispatches an end event where it answers.

After `ECStatus.SUCCESS`, call `await runner.getResult()` to obtain the decrypted task result.

A task the enclave reports with a non-zero task code, such as `BASE_EXCEPTION` for an exception raised in the dApp, ends in `ECStatus.ERROR`: `runner.getLastError()` is `The task failed in the enclave with <name> (<code>); the result holds its error report.`, `runner.getResultTaskCode()` returns `{ code, name }`, and `await runner.getResult()` still returns the result, whose value is the enclave's error report (for an exception, its traceback). A task its data owner terminated (task code 43) ends in `ECStatus.ERROR` with `getLastError()` `Order <order> was terminated by its data owner: the hours it served are billed, at least one once it started; at block <block> the reader's settlementOf answers hoursBilled <hours>. settlement(<order>) reads what the validators' verdict decides.`, without the clause of the block where the reader's `settlementOf` is not read. An order that ended without a result ends with `Order <order> ended without a result: <what ended it>.`, and a stored result that fails a test with `The stored result of order <order> fails its test <test>: it is not the enclave's result of this order.`

### The log

`runner.getLog()` gives the lines of the runner's log, `[<level>] <dd/mm/yyyy hh:mm:ss> <message>`, one for each message an event carries (two for the end of a run on the chain), at its level; `runner.setLogLevel(level)` keeps the lines up to `level` (`ECLog.ERROR` 1, `ECLog.WARNING` 2, `ECLog.INFO` 3, the default, `ECLog.DEBUG` 4). Events are dispatched whatever the level. A failed program's result read from the chain is named in the log and in the events by its order and its code, never by its text; in LOCAL mode the event of a failure holds the local test API's text.

### Input dataset

`run(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, { inputData })` sends a string to the task as its input dataset, read in the payload as `___etny_data_set___` (`ecld.input`). It is sealed for the trustedzone and stored like the code. The request's strings carry the code's and the input's digest (HMAC-SHA-256 of the plaintext the file seals) under the request digest key, a key derived from the request's challenge, and the trustedzone holds each file it opens to its digest before the securelock receives it; a task without an input dataset, and a session, carry the input's digest of the empty plaintext. An interactive session takes its inputs through `sendInput` instead.

Every artefact (challenge, code, input) is named by the CID an IPFS node with its default settings gives a file added with `--cid-version=1 --raw-leaves`: blocks of 256 KiB, a single block as it is, several under a UnixFS tree. The runner computes that CID itself and holds the API's add to it: an API that names the bytes otherwise is refused before anything names them. A sealed code or input above the bound of a file of the network's parameter set is refused before it is stored, unless `options.allowLargeFiles` is true.

### Task resources

```javascript
 const resources = { cpu: 1, memory: 1, storage: 40, bandwidth: 1, duration: 1 };
```
The `resources` parameter is the **first** argument to the `run` method: what the request asks of a node. Its keys, each a whole number, and any other key refused by its name before anything is read or sent:

1. `cpu`: the CPU cores, 1 to 255 (default 1).
2. `memory`: the memory in GB, 1 to 255 (default 1); the request's memory and enclave memory are the larger of it and the enclave memory the image's records name.
3. `storage`: the disk in GB, 1 to 255 (default 40).
4. `bandwidth`: the bandwidth in Mbps, 1 to 255 (default 1).
5. `execution`: the execution object, below.
6. `duration`: the execution object's `durationHours`, in hours, where the execution object gives none.
7. `taskPrice`: passed over in this release, with a warning: a request's price is its bid per CU-hour (see "The money inside the PoX").
8. `validators`: a request of this release takes no validators of its own: 1 is passed over with a warning, and any other value is refused before anything is sent.

The execution object, each key with its default where it gives none: `mode` (`'task'`; `'session'`), `durationHours` (1, up to 65,535 and the network's longest order), `parallelism` (1), `maxGflops` (0: any node; the ceiling of a node's GFLOPS), `headroomPercent` (25: the bid where none is given is the network's quote and this much of it), `session` (`{ expectedInputs: 1, keepOpen: false, renew: false, maxRenewals: 0 }`) and `esr` (`{ expectedCommits: 0, expectedNewKeys: 0 }`: the saves the run declares, at most 256, its new keys at most its saves); a value outside the schema is refused with its message.

`options.v2` holds the settings of the request, each standing before the execution object's value of it: `maxPricePerCuHourWei` (the bid per CU-hour, in wei), `maxGflops` (the ceiling of a node's GFLOPS, 0 for none), `requiredGflops` (the GFLOPS a node must hold, 0 for the network's rule of need), `relaysPerHour` (the rows of each direction an hour buys; by default 0 for a task with no save, else its saves over its hours, and for a session its inputs, the close row and a row every 16 saves over its hours, rounded up), `gasLevel` (the level of gas price the chain fee covers, 10^18 the average and the least taken), `commits` and `newKeys` (the saves and the new keys declared), `epcMiB` (the EPC the enclave needs, in MiB, rounded up to units of 64 MiB; the image's own units stand where they are more) and `escrowWei` (the largest escrow the run takes: above it the run is refused). Each is a bigint, a string of decimal digits or a safe integer of 0 or more; `maxPricePerCuHourWei`, `gasLevel` and `escrowWei` are taken as bigints. A run that declares no commits is told, before its add, `This run declares no commits (execution.esr.expectedCommits 0): a dApp that commits state ends under code 34.`

A run's options (the sixth argument of `run`): `inputData` (the input dataset), `v2`, `allowMarkedImage` (true takes an image the network's matching marks), `allowLargeFiles` (true takes a sealed file above the bound of a file), `orderWaitSeconds` (the chain's seconds a request waits for a node, default 1800), `maxRetries` (how many times a task is sent again as a new request where its end's row says so, default 2) and `retryDelayMs` (the pause before it, on the runner's clock, default 30000). `await runner.quoteTask(resources, secureLock, { v2, allowMarkedImage, allowLargeFiles, trustedZoneEnclave })` reads what a run would take, at one block, and sends nothing: `{ pricePerCuHourWei, bidWei, lowestBidWei, escrowWei, parts, servingGas }`, the quote's price, the bid, the lowest bid at which a listed node matches (null without one), the escrow and its parts, and the gas units of the chain fee. Resources whose execution object is of mode `session` are quoted as `runSession()` takes them, a session's request: its `relaysPerHour` (where `options.v2` gives none, its inputs, the close row and a row every 16 saves over its hours, rounded up), the chain fee `chainFeeOf` answers for a session's request and the escrow made from that fee, so that `escrowWei` is what the session's add pulls; such resources that buy fewer than 2 rows in each direction are refused as `runSession()` refuses them, before anything is read. Resources of mode `task` are quoted as a task's request. The call, not the mode, decides the request a run adds: `runSession()` adds a session's request also for resources left at mode `task`, whose quote is a task's, and `run()` adds a task's request also for resources of mode `session`, whose quote is a session's.

While a request waits for a node the run tells, every minute, `Request <id>: no node has placed an order on it for <m> min.`; where the runner added the request, the line adds what the PoX's reader (`cheapestOffer`) answers of the AVAILABLE offers, read at one block over the newest 1,024 offers in windows of 256, when the wait begins and at every tenth line after: nothing where an offer covers the request, else ` No AVAILABLE offer at block <block> covers it within its ceiling of <ceiling> GFLOPS; the cheapest AVAILABLE offer that covers its resources holds <gflops> GFLOPS.` or ` No AVAILABLE offer at block <block> covers its resources.` (`among the newest 1,024 offers at block <block>` where the PoX holds more). An offer covers a request where each of its resources is at least the request's and its GFLOPS at least the request's need (the stated figure, else a ceiling of 1 to 99, else 100) and at most its ceiling. The reader does not see an offer's templates, its node's record and liveness, its price against the bid or a request's pinned node; a read that fails changes nothing of the wait. A request attached with `attachTask` reads no offer.

When no node places an order on the request within `options.orderWaitSeconds` of chain time, the runner cancels the request, whose escrow goes to the wallet's balance inside the PoX, and the task fails with an error whose `code` is `ECError.NO_NODE`. If a node booked the request just before the cancel, the cancel is refused by the contract and the task goes on with that node's order; a cancel refused because the request is canceled by then is answered as a cancel. An order is approved while its end lies its start time-out and ten minutes ahead; one whose end lies nearer is rejected, and the request waits for another node. An error after the request is on chain names it (`doRequestId`, and `orderId` once an order is placed) and says how its escrow comes back.

A node's order on a request that names no node waits for this wallet to approve it, and the start time-out frozen on the order (`orderDeclared`'s third value) is also the time the wallet has to approve or reject it. From the order's placement plus that time-out on its node may reject the order: that rejection credits the node the gas of its placement and of the rejection out of the request's escrow, cancels the request and returns the rest of the escrow to the wallet's balance inside the PoX. A data owner that means to keep its request approves the order or rejects it within that time; its own rejection, at any time, credits nobody and leaves the request available with its whole escrow, and so does a node's rejection whose credit is 0. A run whose order was rejected, whoever rejected it, reads the request at the same block: where it is available, or booked by another order, the wait for a node goes on; where it is canceled, the run sends no cancel and ends as the run of a cancelled request does, with an error whose `code` is `ECError.NO_NODE`. A wait for a node that reads its request canceled ends in the same way. The error says what came back of the escrow, read from the logs of the request's end (`DORequestCancelled`, and in the same transaction `LedgerCredited` of kind 12, the node's credit): `Order <order> ended unapproved. Request <id> is canceled; order <order>'s rejection by its node ended it, which put <refund> wei of its escrow in your balance inside the PoX and paid the node <credit> wei of it, the gas of its placement and of that rejection.`; `its escrow is in your balance inside the PoX` in place of the rejection's clause where the data owner cancelled the request; and `its escrow is in your balance inside the PoX, less what the node of order <order> was credited of it where the node rejected that order (the logs that state it were not read)` where the request's order was rejected and the logs were not read.

### The money inside the PoX

A request's price is its bid per CU-hour, `options.v2.maxPricePerCuHourWei` in wei, else the network's quote and the execution object's headroom of it. Its escrow is the work W of that bid, bid x G x hours / 100 rounded down once (G the request's ceiling of GFLOPS, else the pricing's default), the fees of W, each rounded down by itself (5% for Ethernity, 2% for the validators, and the publishers' fees of the two images the task runs with: the trustedzone template's, 10% unless its publisher set another, and the securelock's, 0 unless its publisher set one), and the chain fee.

The PoX takes the escrow from the wallet's balance inside the PoX first and pulls the rest with `transferFrom`. A wallet whose tokens do not cover the rest draws the token's faucet (one transaction more), and is refused with both figures where its tokens then still do not cover it; on Polygon Amoy the faucet gives only while the wallet holds less than 100 tokens (the entry's `faucetBelow`), so a wallet that holds 100 or more is refused without it. The PoX is approved for the whole escrow (one approval transaction more) where the token's allowance of the PoX is below that rest; an allowance at or above it stands, and the add leaves what it does not pull; nothing is approved where the balance inside the PoX pays the whole escrow. An add refused at its estimate or mined reverted takes nothing: the escrow and the funds are read again and, where one of them moved, the cover and the add are made again, three times at the most (`ADD_ATTEMPTS`). The runner reports the escrow, the approval and the request as events.

The unused escrow returns to the wallet's balance inside the PoX when the validators judged the order, and the next request draws on it; no run withdraws by itself.

- `await runner.ledgerBalance()` gives the wallet's balance inside the PoX, in wei (a bigint), at the head.
- `await runner.withdraw(amountWei)` takes that much of the balance out to the wallet, all of it where no amount is given, and answers the amount withdrawn (a bigint; 0, with nothing sent, for a balance of 0); an amount above the balance is a `RangeError` and one of another form a `TypeError`, before anything is sent, and a withdrawal judged lost is not sent again.
- `await runner.settlement(orderId)` reads what was decided of an order, at one block, and sends nothing: `{ orderId, hoursBilled, workWei, feesWei, chainPaidWei, refundWei, outcome, outcomeName, verdictWord, judgedAt }`, the reader's `settlementOf` (the figures in wei as bigints; `outcome` 0 not judged yet, 1 validated, 2 invalidated, 3 expired, 4 rejected, 5 reclaimed) and the PoX's `verdictOf`. For an order no verdict has judged (outcome 0) `hoursBilled` is what a verdict that pays the order with no bound would bill on the record as it stands. A session's spot order that holds no termination answers its duration, the booked hours, until its session holds a close row or the order a result, and from then on the hours from its placement to the latest of the close row's time, its last output row's and its result's, rounded up, one at least and the duration at most, so that each output row that lands after the close row, and then the result, moves the answer; a session with no close row answers its duration until its result lands and the hours to its result from then on; an order that ended before its session's start answers 0, and a terminated one the hours to its termination. A rejected order (outcome 4) answers zeros whoever rejected it: what its node's rejection credited the node and returned to the wallet, `cancelRequest(<its request>)` tells, which sends nothing for a request that is canceled.
- `await runner.terminateOrder(orderId)` terminates a running order of this wallet: its result counts the hours served, at least one once it started, and the rest of its escrow returns to the balance inside the PoX with the validators' verdict; an order of another wallet or not running is refused, and nothing is sent.
- `await runner.reclaim(orderId)` takes back the whole escrow of an order closed with a result no verdict judged within the end terms' judging time-out, from its time on; it waits while the approvals contract holds a sealed verdict of the order, which then decides, and answers the order's settlement.
- An order that has no result at its deadline (with no start, its start time-out after its approval; else its end, or its termination, and the pricing's epoch) is expired by the run that waits for it, at a head at least 60 s of chain time past the first one read beyond the deadline, and not while the approvals contract holds a sealed verdict of it; on a chain whose pricing has a base fee a notice of the order comes first, each send within the order's gas price cap; an order whose session holds an output row is judged by the validators first and expired only at its late end. Its escrow, less the fixed pay of the notice and the expiry, is in the balance inside the PoX. `runner.setExpireOrders(false)` turns this off: the wait then ends with an error that names the order as live, and nothing is sent for it.

### A wallet's requests

`await runner.listRequests({ hours })` lists the wallet's requests of the last `hours` of chain time (by default the longest order the network takes and a day), read at one block, and sends nothing. Each entry is `{ doRequestId, status, escrowWei, orderId, orderStatus, outcome, session, keysHeld }`: the request's status and escrow, its order's id, status and outcome (null without an order), whether it is a session's, and whether the key store holds its keys. A request its data owner cancelled after rejecting its order and one its order's node ended by its rejection are listed alike: canceled, an escrow of 0, the rejected order and its outcome 4. The ids come from the wallet's `_addDORequestEV` logs up to the network's reading depth below that block, and from calls above it: a replica that answers a log query empty leaves out the requests below that depth. `await runner.cancelRequest(id)` cancels a request no order of which runs, and its escrow goes to the wallet's balance inside the PoX; an open order on it is rejected first. Of a request that is canceled already, by its order's node's rejection as by a cancel, it answers true, sends no cancel and tells `Request <id> is canceled; ` and what came back of its escrow (see "Task resources"). A request whose order runs is refused: `runner.terminateOrder(<order>)` ends it. Before an add the run tells each request of the wallet of the last two hours of chain time that is still open (available, or booked by an open order) and that no run of this process holds: `Request <id> of this wallet is still open with an escrow of <escrow> wei: attachTask or cancelRequest. This run adds another one.`

### Networks

The network is chosen by passing the network's token contract address (from `ECAddress`) as the first argument to the constructor. With no argument, the runner targets the **Bloxberg testnet**.

| Network | Type | Chain ID | Constructor address |
| --- | --- | --- | --- |
| Bloxberg | testnet | 8995 | `ECAddress.BLOXBERG.TESTNET_ADDRESS` |
| Polygon Amoy | testnet | 80002 | `ECAddress.POLYGON.TESTNET_ADDRESS` |
| IoTeX | testnet | 4690 | `ECAddress.IOTEX.TESTNET_ADDRESS` |
| Ethereum Sepolia | testnet | 11155111 | `ECAddress.SEPOLIA.TESTNET_ADDRESS` |
| LitVM LiteForge | testnet | 4441 | `ECAddress.LITVM.TESTNET_ADDRESS` |

`ECAddress.BLOXBERG.MAINNET_ADDRESS` and `ECAddress.POLYGON.MAINNET_ADDRESS` name networks of the PoX 1.x contracts: the constructor refuses them with an error that names `npm install @ethernity-cloud/runner@1`, the release that serves them.

The constructor address names the network. The PoX a request is posted to and its token are those of the network's deployment: the runner's table holds the Bloxberg testnet's (`ECAddress.BLOXBERG.TESTNET_PROTOCOL_ADDRESS` and the tETNY token), and the contracts of any other deployment are given as `{ contracts: { pox, token } }` in the wallet options, or as the third argument of `setNetwork`; a run on a network without them reads and sends nothing, and says how to give them. Before a request the runner checks that the PoX answers `VERSION()` 2.0, names the token and admits suite 2, and takes the image registry, the pricing, the matching and the other contracts from the PoX.

The table's entry of a testnet that has an ethernity-cas validator set runs the securelock in an enclave the set attests, on nodes whose platform the set can attest (DCAP), and the set validates the order in full, as on mainnet. Beside each testnet but IoTeX's the table holds an `-unsafe` network (see "Choosing the trustedzone"), chosen by name with `await runner.setNetwork('BLOXBERG' | 'POLYGON' | 'SEPOLIA' | 'LITVM', 'TESTNET_UNSAFE', { pox, token })`: the same chain, its contracts the ones the third argument names, for hardware SGX platforms the CAS cannot attest (EPID-only, SGX1); its enclaves are debug-signed and self-signed from their measurement, so a result proves which image ran, not that an enclave ran it, and the validators judge such an order without the challenge-derived signer check. Its enclaves are the `*_TESTNET_UNSAFE` entries of `ECRunner`. Mainnet has no `-unsafe` network.

```javascript
import { ECAddress, ECRunner } from "@ethernity-cloud/runner/enums.js";

// Run on Polygon Amoy, on the contracts of its deployment.
const runner = new EthernityCloudRunner(ECAddress.POLYGON.TESTNET_ADDRESS, { contracts: { pox, token } });
// ...
await runner.run(resources, PROJECT_NAME, code, '', ECRunner.POLYGON.PYNITHY_RUNNER_TESTNET);
```

The `ECRunner` enclave-image enum is keyed by network, so use the entry matching the network you constructed the runner with (e.g. `ECRunner.IOTEX.PYNITHY_RUNNER_TESTNET`).

The IoTeX and LitVM testnets share a single ECLD token address, so the runner reads the chain ID from your wallet/provider to distinguish them — automatic with a browser wallet or an injected `provider`. Ethereum Sepolia has a token of its own, so the runner selects its RPC (`https://sepolia.gateway.tenderly.co`) without an `rpcUrl`. On the raw-private-key path for IoTeX and LitVM, pass the chain ID as the **third** constructor argument, and the runner takes that testnet's RPC, or an `rpcUrl` in the wallet options, whose chain it reads before the run:

```javascript
const runner = new EthernityCloudRunner(
    ECAddress.IOTEX.TESTNET_ADDRESS,
    { privateKey: "0x…", rpcUrl: "https://babel-api.testnet.iotex.io" },
    4690 // IoTeX Testnet chain ID
);
```

No payload intake serves a network of this release: a run and a session need `runner.initializeStorage(<your own Kubo RPC URL>)` before they start (see **Storage and the result read**); without it they are refused before anything is read or sent, with an error that says so.

### Wallet options

The second constructor argument chooses the wallet: `{ privateKey, rpcUrl }` signs with a raw key on the network's RPC (or `rpcUrl`); `{ signer }` and/or `{ provider }` use a wallet you already hold; with neither, the runner uses the browser wallet at `window.ethereum`. `{ contracts: { pox, token } }` beside them names the contracts of a deployment the runner's table does not hold. The wallet signs and sends; results are sealed to a key the runner makes for each request (see **Suite 2**), never to a key of the wallet. The runner is built on ethers 6, so a `signer` or `provider` you pass must be an ethers 6 object; with a provider alone, the runner asks it for its account the first time it needs one.

### The fee ceiling

A send of a key the program holds on a network whose fees follow EIP-1559 names a `maxFeePerGas` of the newest base fee and a tenth of it, plus the network's priority fee, and is refused before anything is sent (`FeeCeilingError`, naming the base fee, the fee and the ceiling) where that is above the fee ceiling: the whole gwei `runner.setMaxFeePerGas(gwei)` sets (a positive whole number, else a `TypeError`), else the environment variable `ECLD_MAX_FEE_PER_GAS` (whole gwei), else the network's default (500 gwei on Polygon Amoy, 1,500 on IoTeX, 15 on Ethereum Sepolia, 2 on LitVM). A send still pending under a base fee above its fee is signed again at the same nonce, at least 12.5% above the last, within the ceiling. The approval of an order the ceiling refuses is told and tried again 5 s later while the order's end lies far enough ahead. On the Bloxberg testnet a send names the network's gas price.

### A node's errors and a read that reverts

Every read of a wait (for a node, for the approval, for the order's end and its result, for a session's rows) is made at one block, and a read that fails is made again 5 s later: a read that fails decides nothing. A node's JSON-RPC error answer to a read of the runner's waits, other than one of a block the answering replica does not hold and other than a revert, is told at `ECLog.INFO` naming the read, `The read of <function>(<arguments>) met the node's error (<message>); it is made again in 5 s.`, and every other failed read at `ECLog.DEBUG`; a session's read that fails is told at `ECLog.DEBUG`. Reads of a wait that have failed for 60 s of the runner's clock with none answering since the first are told once at `ECLog.WARNING`, `The reads of <wait> have failed for <seconds> s with none answering (<message>); they are made again.`, and the first read that answers after that line is told at `ECLog.WARNING`, `The reads of <wait> answer again after <seconds> s of failed reads.`; `<wait>` is `the wait` for one wait of the runner and `session <order>` for a session handle's reads (not the reads of a waited close's test of its close row, which are told at `ECLog.DEBUG` alone). A node's error answer to a send's gas estimate is told, `<what>: the node answered its gas estimate with an error (<message>); nothing was sent.`, and ends the call with that error; a node's refusal of the first hand-over of a send the program signs is told, `<what>: the node refused the transaction (<message>); nothing was sent.`, and ends the call with a `SendRefused`. An answer that the nonce is used or the transaction known (`nonce too low`, `already known`, `known transaction`, `OldNonce`, ...) is no refusal, since the node may hold these very bytes, and `replacement transaction underpriced` moves the send to the next nonce; each such phrase names an answer only where it stands in it whole (`unknown transaction` does not name `known transaction`). While the chain makes no block for 180 s, and while a send has no receipt 60 s after it was handed over, the runner says so once a minute and waits. A send's gas estimate, and its replay at the head of an estimate that reverted, is the contract's revert only where the node's answer carries revert data or names a revert: an answer of a block the answering replica does not hold, and an error no node answered, are none, and the estimate is made again 5 s later. A send's read of the newest block's base fee and of the wallet's pending count is made again every 5 s while it fails, until the run ends (`close()` ends it with `ECError.CLOSED`), and the pause between two reads of the pending count holds no other send of the process.

A read of an id you pass (`cancelRequest`, `terminateOrder`, `settlement`, `reclaim`, `attachTask`, `attachSession`) that the contract reverts with its reason at a block not below a head the reads read is the contract's answer: the call ends with a `ReadReverted`, `The contract reverts the read at block <block>: <reason>. Nothing was sent.`; a revert at a lower block, which a replica behind answered, is asked again.

### Closing the runner

`runner.close()` ends the runner's sends and waits: no further transaction is sent, and every wait of a run, of a session and of the state calls ends with an `Error` whose `code` is `ECError.CLOSED`, naming the transaction handed over where one was. A run's error after its request was added keeps that code and names the request and how its escrow comes back.

### LOCAL mode

`new EthernityCloudRunner('LOCAL', { localEndpoint })` runs tasks against the SDK's local test API (`ecld-test serve`), at `http://127.0.0.1:8745` unless `localEndpoint` names another: `run()` asks its `/v1/health` and posts the payload and `options.inputData` to its `/v1/task`, dispatches its events as a run does, one end event the last, and gives `getResult()`, `getResultTaskCode()`, `getLastError()` and `getStructuredResult()`, whose `resultStates` have no standing (`why`: `LOCAL mode reads no chain`); an envelope of the local test API is taken with no binding to an order. It reads no chain and uses no wallet, gas, SGX or IPFS API; sessions, `attachTask`, `esrVersion`, `esrNonce` and `esrWaitForVersion` are not available there, and every `esrRead` runs the task.

### Storage and the result read

A request's files (its sealed challenge, code and input) are added to the IPFS API of your own that `initializeStorage` names, as a URL or as host, protocol and port, before the request is sent. Each add goes out as a stream in chunks of 256 KiB through `fetch`, or as one body through `XMLHttpRequest` where the platform has it (a browser), and ends only once ten minutes pass in which the API takes no byte of it; an answer of 408, 409, 429 or 5xx is tried again 5 s apart for up to ten minutes, and 401 or 403 ends the run with an error that names the writer token. `runner.initializePublicIntake(baseUrl)` names the payload intake, under which a session handle `attachSession` gives reads its objects through the gateways; a run or a session after it is refused all the same, and so is a session's input.

```javascript
// Your own Kubo RPC API.
runner.initializeStorage('http://127.0.0.1:5001');
// The same, by host.
runner.initializeStorage('127.0.0.1', 'http', 5001);
// The public API, which answers add and pin with 403 without a writer token.
// The token is sent as given in the Authorization header of every request.
runner.initializeStorage('https://ipfs.ethernity.cloud', undefined, undefined, writerToken);
```

A result's file (`result.txt`) is asked of the API of your own (`POST <api>/cat`), of the network's gateway `https://ipfs.ethernity.cloud/ipfs` and of the public gateway `https://ipfs.io/ipfs`, in that order and every 5 s, until two hours of chain time after the result; the gateways are asked without credentials, and a request is abandoned once 60 seconds pass without an answer or a chunk of it. An answer is taken only where its bytes give the CID the stored result names: other bytes are not served yet, and the next endpoint is asked. A file no endpoint serves in that time leaves the result with its code, `resultNote` saying so.

### The state registry

A dApp's states stand in the state registry its network's PoX names (`stateRegistryAddress()`, one registry a PoX); no table of the runner names one. The runner reads it on its own provider, and every read takes the head first and names that block: a call reads the PoX's `stateRegistryAddress()` and the state at one block. A state of an ESR wallet and a key (keccak256 of the key's UTF-8 text) is the kind and the digest of its pointer, its version and the block of its last commit; the CID is rebuilt from the pointer (`ipfs.stateCid`: kind 1 a CIDv0, 2 a CIDv1 of codec raw, 3 a CIDv1 of codec dag-pb, each in its canonical spelling, to which `ipfs.statePointer` holds a text).

- `await runner.esrVersion({ key, enclaveAddress })` answers `{ wallet, version, cid, committedBlock }`: version 0, `cid` null and block 0 for a key never committed. Without `enclaveAddress` (or `enclaveWallet`) the wallet is the one the results of the last run's securelock named.
- `await runner.esrNonce({ key, enclaveAddress })` answers `{ wallet, nonce }`, the version `getState` gives: the idempotency number of the key's next save is that and 1, and a save under any other number ends under task code 36.
- `await runner.esrWaitForVersion({ key, sinceVersion, enclaveAddress, timeoutMs = 120000, pollMs = 3000 })` reads the state at the head every `pollMs` until its version is above `sinceVersion`, and answers it as `esrVersion` does; the pauses and the time-out count on the runner's clock, `close()` ends the wait (`ECError.CLOSED`), and past `timeoutMs` it throws `The state of <key> did not pass version <sinceVersion> within <timeoutMs> ms`, the key as `JSON.stringify` writes it.

Each number of an answer is a number where JavaScript writes it back as its text, else its decimal text. A read the RPC does not serve is asked again (three times, two seconds apart; the wait asks again at its next interval, and says so at `ECLog.DEBUG`), and a read at a block the answering replica does not hold is asked again at that block. A registry address a caller gives (`registryAddress`) is held to the PoX's, compared without case: another address ends the call before any state is read and before anything is sent. A PoX whose `stateRegistryAddress()` is the zero address names no registry: each of the three calls, and `esrRead`, ends with `NoStateRegistry`, `The PoX <pox> names no state registry: its stateRegistryAddress() is the zero address until setStateRegistry links one. No state is read.`, and is not asked again. In LOCAL mode the three calls throw `<call> is not available in LOCAL mode`. A key that is no string, or the empty string, is refused with a `TypeError` before anything is read.

### What a result carries of states

A result's `esr` (`getStructuredResult().esr`) is the program's text: `{ wallet, entries }`, each entry `{ key, version, cid }` and, where the program attached it, `state`, as the securelocks of both SDKs write it; the trustedzones pass it on unread, and nothing outside the enclave holds an entry's `state` to its `cid`. A save lands with an output row of its order, and the state registry can pass it over (another order saved the key first) or a node can leave the row unsent: a result of code 0 does not say that its states stand. So the runner holds to the chain each entry of a result whose every test stands, whose code is 0 and whose text is an envelope bound to its order, and gives `resultStates`, on the object `getResultFromOrder` and `attachTask` answer and on `getStructuredResult()`, one item an entry, in their order: `key`, `version` and `cid` as the result holds them, `standing`, `registryVersion` and `registryCid` (the registry's state of the key at the head the order's end was read at, at or above the result's block), `refusedRows` and `why`. The standing is one of:

- `saved`: the registry's pointer of the wallet and the key is the entry's cid (an entry of version 0 with no cid: the registry answers version 0). Only a saved entry that holds a `state` enters the state cache;
- `replaced`: the pointer is another, and the key's own chain, read back from its last commit one block at a time (`StateCommitted` and its `previousKeyBlock`, at most 256 commits), holds a commit of the entry's version with the entry's cid: the state stood, and a later save took its place;
- `refused`: a `CommitRefused` of the order names the wallet and the key, read from the session's start block to the result's block; `refusedRows` names the output rows the PoX passed the save over in;
- `unsaved`: none of the three, also where the key's chain is longer than the 256 commits read.

Each entry that is not saved is told once at `ECLog.WARNING`, with its key as `JSON.stringify` writes it, the version the result gives and the version the registry holds. An entry is a state only where its key is a string, its version a number literal with no fraction and no exponent whose value is a whole number of 0 to 2^64 - 1 (`true`, `"5"`, `5.0` and `5e0` are none), its cid a CID of a pointer kind in its canonical spelling, or null at version 0 alone, and the wallet 0x and 40 hex digits; any other entry, every entry past the first 256 of a result (the run says so once), and every entry on a PoX that names no state registry has no standing (`null`), `why` saying which. A result whose `esr` is `null`, or holds no array of entries, gives `[]`, and so does every other result. A number of an item is a number where JavaScript writes it back as its text, else its decimal text, so the whole object passes `JSON.stringify`.

The state cache keeps its entries in memory; `runner.enableStateCache(backend)` names a store of your own, any `{ get(k), set(k, v) }`, and `runner.disableStateCache()` turns the cache off until `enableStateCache` turns it on again. An entry is kept under `<chain id>|<state registry>|<securelock>|<wallet>|<key>`, the registry and the wallet in lower case and the securelock's name as `JSON.stringify` writes it, as `{ state, version, cid, wallet, chainId, registry, secureLock, savedAt }`: the securelock is the one the run named whose result carried the state, and a result `attachTask` reads, whose record names no securelock, enters none. `await runner.esrRead({ key, enclaveWallet, secureLockEnclave, resources, options })` serves a cached entry of the runner's chain, of the registry the PoX names and of the securelock it would run its task on (`secureLockEnclave`, else the last run's) where its cid is the registry's at the head, and, where a cid is missing on either side, where the two versions are equal: a free check, reads of the chain and no gas; `force: true` serves none. Its `checkedOnChain` then holds the entry's cid and version to the registry and its `state` to nothing: no reader outside the enclave holds a state's bytes to its cid. Otherwise it runs the state-fetch task by `run()` on the securelock, the node, the trustedzone, the resources and the options you give, its payload `ecld.fetch(<the key as a JSON string literal>)` or `readCode` as you wrote it, and answers `{ state, version, cid, wallet, fromCache, checkedOnChain, standing }`, the entry of the key held to the chain as every result's: only a saved one is cached. A free check that fails is told at `ECLog.DEBUG` and the task runs; an error the run throws passes as it is, and a run that ends otherwise than in `ECStatus.SUCCESS` throws `esrRead task failed for key <key>: <reason>`. In LOCAL mode no chain is read: every `esrRead` runs the task, a result's entries have no standing (`why`: `LOCAL mode reads no chain`), and its states are cached as it states them, under `LOCAL||""|<wallet>|<key>`.

### A plain task's rows

A task's saves land in output rows of its order, numbered from 0, and its result states them as a session's result states its own. Of a stored result whose every test stands, the object `getResultFromOrder` and `attachTask` answer, a session's summary and `getStructuredResult()` give `outputsCounted` (field 10, the count of the rows the run staged, a number of at most 2^32 - 1), `outputHead` (field 9, their head: the start head folded over them, 64 lower-case hex digits) and `landedAt` (field 15, the time the last of them landed); each is `null` where its field is absent or outside its form. The three are `null`, and `resultStates` is `[]`, on a stored result that fails a test and on an order with no stored result, an order canceled with no result among them. On a plain task's result (field 11 `0f`) fields 10 and 9 are held to the order's session (`sessionOf`'s `outputs` and `outputHead`) at the block the result is read at: the PoX takes a result only with a cover of the session's count and head, so a difference is told at `ECLog.WARNING` (`Order <order>: the result counts <count> output rows with the head <head>, and the order's session holds <outputs> with the head <session head>: its node posted a cover other than the result's. Nothing else of the result changes.`), and the result stands as read. A session's result is held to its rows themselves (`foldMatches`, see "Closing a session"). An end whose row sends the task again (a 39 of an answer not on the chain within its limit among them) is not sent again where the order's session holds a row: its saves stand.
