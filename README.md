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
official [website](https://code.visualstudio.com/.).

After running the IDE, a new workspace will be created, where you can start developing the framework and code.

#### 2. Framework

Using a Terminal within the IDE workspace, follow these steps to set up your framework of choice.

**Node.js:**
Node.js is an open-source, server-side JavaScript runtime environment that allows developers to execute JavaScript code
outside of a web browser. It uses an event-driven, non-blocking I/O model, making it highly efficient and suitable for
building scalable and real-time applications.

Install Node.js on your local machine by following the instructions provided
here: [Node.js Download](https://nodejs.dev/en/download/).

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

To execute a new task using the Ethernity Cloud Runner, follow the straightforward template provided below. Simply
insert your desired code into the designated section, and the runner will handle the rest, interacting with the IPFS
network and processing the task accordingly.

```javascript
import EthernityCloudRunner from "@ethernity-cloud/runner";
import { ECRunner, ECStatus, ECAddress } from "@ethernity-cloud/runner/enums";

const executeTask = async () => {
    const code = `___etny_result___("Hello, World!")`;

    // Progress updates (encrypting, submitting, matching, downloading, ...).
    const onProgress = (e) => {
        console.log(`[${e.detail.progress}] ${e.detail.message}`);
    };

    // Fired once the task completes; fetch the result from the runner.
    const onSuccess = async () => {
        const result = await runner.getResult();
        console.log(`Task Result: ${result}`);
    };

    const onError = (e) => {
        console.error(e.detail.message);
    };

    // No network address -> Bloxberg testnet + the browser wallet.
    // To target another network pass its token address, e.g.
    //   new EthernityCloudRunner(ECAddress.POLYGON.TESTNET_ADDRESS);
    const runner = new EthernityCloudRunner();
    // The task's files are added to an IPFS API of your own (a Kubo RPC API).
    await runner.initializeStorage('http://127.0.0.1:5001');

    // Events are dispatched named by task status (the ECStatus values).
    runner.addEventListener(ECStatus.DEFAULT, onProgress); // "Running" updates
    runner.addEventListener(ECStatus.SUCCESS, onSuccess);
    runner.addEventListener(ECStatus.ERROR, onError);

    const resources = { cpu: 1, memory: 1, storage: 40, bandwidth: 1, duration: 1 };
    // Execute a task with the Python testnet enclave on Bloxberg.
    // Signature: run(resources, secureLockEnclave, code, nodeAddress = '', trustedZoneEnclave)
    await runner.run(resources, ECRunner.BLOXBERG.PYNITHY_RUNNER_TESTNET, code);
}

await executeTask();
```

### Choosing the trustedzone

`run()` and `runSession()` take `trustedZoneEnclave`, the trustedzone the securelock was built against. It defaults to the one `setNetwork()` chose, else the network's pynithy trustedzone (`etny-pynithy-testnet-pox20` on the bloxberg testnet); a nodenithy dApp passes `etny-nodenithy-testnet-pox20`.

A securelock published without a CAS (`<project>-unsafe`) runs on an `-unsafe` network, which you choose by name with `await runner.setNetwork('BLOXBERG', 'TESTNET_UNSAFE', { pox, token })` (or `('LITVM', 'TESTNET_UNSAFE', { pox, token })`). An `-unsafe` network has the chain of the network it is named after, and its contracts are the ones the third argument names; its trustedzone is `etny-pynithy-testnet-pox20-unsafe` (`ecld-pynithy-litvm-testnet-pox20-unsafe` on LitVM), and a nodenithy dApp passes `ECRunner.BLOXBERG.NODENITHY_RUNNER_TESTNET_UNSAFE`. The runner runs an `-unsafe` trustedzone only on an `-unsafe` network and runs nothing else there, so a task that runs without a CAS always says so in the network it names.

### Session inputs and outputs

`runSession()` returns a session handle; a session's request buys `relaysPerHour` x its hours rows in each direction, and one of fewer than 2 (an input and the close row) is refused before anything is sent. `session.sendInput(text)` seals the input to the trustedzone for this order, adds it to your own IPFS API, which must answer the CID the runner gives its bytes before any row names it, and writes its input row with the seq the enclave expects and its tag; it returns the input's handle, `{ orderId, position }`, the order and the position of its row. It waits for the order's start and for its own earlier input, and sends nothing from 600 s before the order's end on, past 256 messages, or where the rows bought leave no output row for an answer or only the close row's place; a message above the bound the validators check is told before it is sent. `session.awaitOutput({ orderId, position }, timeoutSeconds)` waits for the output that answers the input row at that position of the order, `session.pollOutputs()` gives the outputs not given before, `session.waitOutputs(count)` waits for new ones, and `session.onOutput(callback)` delivers each one as it arrives. The session is read at one block of the chain, its rows walked back from the blocks `sessionOf` names, and every wait counts the chain's time. An output is `{ position, ack, rowAck, status, code, name, cid, data, block }`: `position` its row's, `status` `ok`, `error` or `late` (a row of status `save` gives no output), `code` a task code or a session notice and `name` the name of an error row's code (`SESSION_ERROR_CODE_NAMES`, else the task code's), `ack` the position of the input row it answers (-1 for none; `rowAck` the row's 64-bit ack as a decimal string), and `data` the output's text, opened with the request's result key. The runner uses no output before the session's start has verified against the trustedzone's certificate and the order's proof key, and uses a row only once it is 119 bytes of version 2 and its tag verifies at its position. An output whose stored object does not open carries `data: null` and `why`, the test it failed; an object not served 600 s of chain time after the runner first found it so is given with `why: 'pointer'`, and the outputs after it wait with it. An answer that cannot come ends `awaitOutput` with a `SessionError` whose `reason` is `rows-used`, `terminated`, `closed` or `program-ended`.

`await runner.listSessions({ hours })` gives the entries of `listRequests({ hours })` that are session requests whose order is processing, and `await runner.attachSession(orderId)` gives the handle of such a session of the wallet, in a process that made none of it: its request's strings and keys are read again (the key store holds its keys), no securelock is named, and the trustedzone's certificate and key set are those of the build of the request's trustedzone under which the session's start verifies, the newest build first and then the name's builds from its first. `session.handles()` gives the handles of the order's input rows. An open order is approved first, or rejected and its request cancelled where its end lies too near to run.

### Closing a session

`session.close(wait = true)` writes the session's close row, or terminates the order where the rows bought leave no place for it among the inputs; nothing is sent to a session whose inputs are closed or that is closed. A session's order is paid for the hours it was placed for unless it is terminated: closed by its close row it is paid for all of them, which `runSession()` and `close()` say, and `session.terminate()` or `runner.terminateOrder(<order>)` ends it at the hours served. `terminate()` says what a termination pays, and how long the lowest input no output answers has been on its way where it is not past its limit yet. With `wait` true `close()` and `terminate()` then wait until the order has ended and return its result, read as a task's is with the keys of the session's request, with `outputsCounted` (the output rows the result counts), `unanswered` (the handles of the inputs no output answers) and `foldMatches` (whether the result's field 9 is the start head folded over those rows; a difference is told and changes nothing else); the result's text is the securelock's session summary. An application that does not read it calls `session.close(false)`, which returns once the close row is mined. A program that ended before its session opened ends `awaitOutput` with `program-ended` and its code, and the handle terminates the order unless `session.setTerminateEnded(false)` was called.

The runner waits for an order's end at one block of the chain and reads its stored result from the order's one `OrderResult` log, held to `orderResultDigest`. It accepts a result only where that stored result reads as the validators read it: a transaction of `_addResultToOrder` for this order, addressed to this network's protocol contract and signed for this chain by the wallet derived from the task's challenge, the result's form and its tag over the file it names, its twenty-two fields and its task code (`storedResult.READ_TESTS`); the first test that fails is the result's `resultReading`, and its file is then not read. What an end means is one row of `resultReport.ROWS` for each task code, class of the securelock and reading of the result: who the end lies with, what is paid, and whether the runner sends the task again as a new request, which it does only where the row says so, the order's request serves it no more and the order's session holds no output row. A result's `report` names its row and `resultTold` what the runner tells of it; a run whose result is not a success ends in `ECStatus.ERROR`, its result kept. A result that names no file (a task that ends under `CONFIG_ERROR` (32) because its challenge holds no result key) is given with its code alone.

### Suite 2: the key sets, the seals and the result key

Every request this runner sends is of suite 2, the post-quantum suite, the only one a PoX 2.0 network takes; its payload and input strings begin `v4:` (a session's input string `v4s:`).

Before it seals anything, the runner reads the suite-2 key sets of the dApp's securelock image and of the trustedzone image in the Image Registry and, on a network that is not `-unsafe`, holds each to the validators' record of its digest, read through the protocol contract's approvals contract. An image whose key set is missing, malformed or not the recorded one is refused: the run fails with a `KeySetRefusedError` that names the image and the check, and no request is sent.

For each request the runner draws a challenge and makes a result key pair of its own (MLKEM768-X25519, 32 random bytes; nothing of it comes from the wallet). It seals the challenge and the result key's public half to the trustedzone's suite-2 key, and seals the code and the input dataset bound to the sending account, the chain, the protocol contract and that challenge: a sealed file opens only in an order of a request that carries the same challenge and is sent by the same account on the same chain. The enclave seals the result to the request's result key; only its holder can open it.

The result key and the challenge of a request are kept in the key store under the CID of the request's stored challenge, before the request is sent, as an entry sealed by the wallet: AES-256-GCM under a key made from the wallet's signature of a fixed text (`Ethernity Cloud result keys, version 1`, which names the account; signing it sends no transaction and costs no gas). The wallet is asked for that signature before its first request and when `listRequests()` reads whether the store holds a request's keys (`keysHeld`), and the runner holds it in memory; a wallet whose key the program holds signs it twice and the two must be equal, and a wallet that signs it differently each time sends no request. `configureResultKeyStore({ seal: 'none' })` keeps the entries not sealed, and no signature is asked. The store: in a browser IndexedDB (database `ethernity-cloud-runner-keys` of the dApp's origin, whose persistence the runner asks for), under Node one file an entry, `<challenge CID>.key`, under `~/.ethernity-cloud/keys` or the directory `ETHERNITY_CLOUD_KEY_DIR` names (readable by the user alone, flushed to the disk before the request is sent), elsewhere in memory; a run whose store can lose its keys (memory, or a browser that does not persist the database) says so before its request. A result can be opened later, or on another machine, only with its entry; a lost entry cannot be recovered by anyone, and the results sealed to it cannot be opened. `runner.exportResultKey(challengeCid)` gives the entry not sealed, to keep where you choose; `configureResultKeyStore({ directory })` or `configureResultKeyStore({ store })` chooses another directory or a store of your own (`put(name, text)`, `get(name)`, `delete(name)`, `names()`, `location()`).
### `___etny_result___` function
The `___etny_result___` function is a special function used in Ethernity Cloud Runner tasks. When executing a task, this
function allows the task code to send the result back from the Ethernity Cloud platform.

In the context of the Ethernity Cloud Runner, tasks are executed in a decentralized and distributed manner.
The `___etny_result___` function acts as a communication channel between the task code and the Ethernity Cloud platform.
When the function is called with the result data as its argument, it sends the result back to the platform, where it can
be processed and stored.

This special function plays a crucial role in ensuring that the results of executed tasks are properly recorded and
accessible. It enables seamless interaction with the Ethernity Cloud platform, making it a key component of the
Ethernity Cloud Runner's functionality.

### Events subscription

The runner extends `EventTarget` and, as a task moves through its lifecycle, dispatches `CustomEvent`s **named by the task status**. You therefore subscribe using the `ECStatus` values, not a separate event-name enum:

| Event name (`ECStatus`) | Value | When it fires |
| --- | --- | --- |
| `ECStatus.DEFAULT` | `"Running"` | Progress updates while the task is encrypting, being submitted, matched, processed, and the result downloaded. |
| `ECStatus.SUCCESS` | `"Success"` | The task finished successfully and a result is available. |
| `ECStatus.ERROR` | `"Error"` | The task failed (e.g. no matching node, insufficient balance, checksum error). |

Every event's `detail` is `{ message, status, progress }`:

- `message` — a human-readable message for the current step.
- `status` — the `ECStatus` value (same as the event name).
- `progress` — a phase label from `ECEvent` (e.g. `"Encrypting task"`, `"In Progress"`, `"Downloading result"`, `"Finished"`), useful for driving a progress UI.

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

After `ECStatus.SUCCESS`, call `await runner.getResult()` to obtain the decrypted task result.

A task the enclave reports with a non-zero task code, such as `BASE_EXCEPTION` for an exception raised in the dApp, ends in `ECStatus.ERROR`: `runner.getLastError()` names the code, `runner.getResultTaskCode()` returns `{ code, name }`, and `await runner.getResult()` still returns the result, whose value is the enclave's error report (for an exception, its traceback).

### Input dataset

`run(resources, secureLockEnclave, code, nodeAddress, trustedZoneEnclave, { inputData })` sends a string to the task as its input dataset, read in the payload as `___etny_data_set___` (`ecld.input`). It is sealed for the trustedzone and stored like the code, and the request carries its sha256, which the trustedzone verifies before the securelock receives it. An interactive session takes its inputs through `sendInput` instead.

Every artefact (challenge, code, input) is stored as an IPFS node with its default settings stores a file added with `--cid-version=1 --raw-leaves`: in blocks of 256 KiB, a single block as it is, several under a UnixFS tree. The runner computes that CID itself and holds the API's add to it: an API that names the bytes otherwise is refused before anything names them. A sealed code or input above the bound of a file of the network's parameter set is refused before it is stored, unless `options.allowLargeFiles` is true.

### Task resources

```javascript
 const resources = { cpu: 1, memory: 1, storage: 40, bandwidth: 1, duration: 1 };
```
The `resources` parameter is the **first** argument to the `run` method and is an object that defines the resource requirements for executing a new task using the Python/Node.js template. It specifies the amount of various resources needed for the task to be processed on the EthernityCloud network. The `resources` object contains the following properties:

1. `taskPrice`: passed over in this release, with a warning. A request's price is its bid per CU-hour, `options.v2.maxPricePerCuHourWei` in wei, else the network's quote and the execution object's headroom of it; its escrow is the work of that bid and the fees the network adds to it: 5% for Ethernity, 2% for the validator, and the publishers' fees of the two images the task runs with (the trustedzone template's, 10% unless its publisher set another, and the securelock's, 0 unless its publisher set one), and the chain fee.

2. `cpu`: This specifies the amount of CPU (Central Processing Unit) resources required for the task. It indicates the computational power needed to execute the task's code.

3. `memory`: This indicates the amount of RAM memory required for the task's execution. It represents the storage space in RAM memory needed to run the task.

4. `storage`: This property represents the storage space needed for the task's execution. It indicates the amount of disk space required for the task.

5. `bandwidth`: This defines the amount of network bandwidth required for the task's execution. It represents the data transfer capacity needed to perform the task.

6. `duration`: This specifies the time duration or the maximum time allowed for the task's execution. It sets a time limit for how long the task can run.

7. `validators`: a request of this release takes no validators of its own: 1 is passed over with a warning, and any other value is refused before anything is sent.

By providing these resource requirements in the `resources` object, the task execution engine (EthernityCloudRunner) can use this information to allocate the necessary resources and process the task accordingly on the selected network.

When no node places an order on the request within `options.orderWaitSeconds` of chain time (the sixth argument of `run`, default 1800), the runner cancels the request, whose escrow goes to the wallet's balance inside the PoX, and the task fails with an error whose `code` is `ECError.NO_NODE`. If a node booked the request just before the cancel, the cancel is refused by the contract and the task goes on with that node's order. An order is approved while its end lies its start time-out and ten minutes ahead; one whose end lies nearer is rejected, and the request waits for another node. An error after the request is on chain names it (`doRequestId`, and `orderId` once an order is placed) and says how its escrow comes back.

### A wallet's requests

`await runner.listRequests({ hours })` lists the wallet's requests of the last `hours` of chain time (by default the longest order the network takes and a day), read at one block, and sends nothing. Each entry is `{ doRequestId, status, escrowWei, orderId, orderStatus, outcome, session, keysHeld }`: the request's status and escrow, its order's id, status and outcome (null without an order), whether it is a session's, and whether the key store holds its keys. The ids come from the wallet's `_addDORequestEV` logs up to the network's reading depth below that block, and from calls above it: a replica that answers a log query empty leaves out the requests below that depth. `await runner.cancelRequest(id)` cancels a request no order of which runs, and its escrow goes to the wallet's balance inside the PoX; an open order on it is rejected first. A request whose order runs is refused: `runner.terminateOrder(<order>)` ends it.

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

The constructor address names the network. The PoX a request is posted to and its token are those of the network's deployment: the runner's table holds the Bloxberg testnet's (`ECAddress.BLOXBERG.TESTNET_PROTOCOL_ADDRESS` and the tETNY token), and the contracts of any other deployment are given as `{ contracts: { pox, token } }` in the wallet options, or as the third argument of `setNetwork`; a run on a network without them reads and sends nothing, and says how to give them. Before a request the runner checks that the PoX answers `VERSION()` 2.0, names the token and admits suite 2, and takes the image registry, the pricing, the matching and the other contracts from the PoX. The PoX takes the escrow from the wallet's balance inside the PoX first and pulls the rest with `transferFrom`. A wallet whose tokens do not cover the rest draws the token's faucet (one transaction more), and is refused with both figures where its tokens then still do not cover it; on Polygon Amoy the faucet gives only while the wallet holds less than 100 tokens (the entry's `faucetBelow`), so a wallet that holds 100 or more is refused without it. The PoX is approved for the whole escrow (one approval transaction more) where the token's allowance of the PoX is below that rest; an allowance at or above it stands, and the add leaves what it does not pull; nothing is approved where the balance inside the PoX pays the whole escrow. An add refused at its estimate or mined reverted takes nothing: the escrow and the funds are read again and, where one of them moved, the cover and the add are made again, three times at the most (`ADD_ATTEMPTS`). The runner reports the escrow, the approval and the request as events.

A testnet that has an ethernity-cas validator set -- Bloxberg testnet, LitVM LiteForge and Ethereum Sepolia -- comes in two kinds. The table's entry runs the securelock in an enclave the set attests, on nodes whose platform it can attest (DCAP), and the set validates the order in full, as on mainnet. Beside each is an `-unsafe` network, chosen by name with `await runner.setNetwork('BLOXBERG', 'TESTNET_UNSAFE', { pox, token })`, `('LITVM', 'TESTNET_UNSAFE', { pox, token })` or `('SEPOLIA', 'TESTNET_UNSAFE', { pox, token })`: the same chain, its contracts the ones the third argument names, for hardware SGX platforms the CAS cannot attest (EPID-only, SGX1); its enclaves are debug-signed and self-signed from their measurement, so a result proves which image ran, not that an enclave ran it, and the validators judge such an order without the challenge-derived signer check. Its enclaves are the `*_TESTNET_UNSAFE` entries of `ECRunner` (see "Choosing the trustedzone"). Mainnet has no `-unsafe` network.

```javascript
import { ECAddress, ECRunner } from "@ethernity-cloud/runner/enums";

// Run on Polygon Amoy, on the contracts of its deployment.
const runner = new EthernityCloudRunner(ECAddress.POLYGON.TESTNET_ADDRESS, { contracts: { pox, token } });
// ...
await runner.run(resources, ECRunner.POLYGON.PYNITHY_RUNNER_TESTNET, code);
```

The `ECRunner` enclave-image enum is keyed by network, so use the entry matching the network you constructed the runner with (e.g. `ECRunner.IOTEX.PYNITHY_RUNNER_TESTNET`).

The IoTeX and LitVM testnets share a single ECLD token address, so the runner reads the chain ID from your wallet/provider to distinguish them — automatic with a browser wallet or an injected `provider`. Ethereum Sepolia has a token of its own, so the runner selects its RPC (`https://ethereum-sepolia-rpc.publicnode.com`) without an `rpcUrl`. On the raw-private-key path for IoTeX and LitVM, pass the chain ID as the **third** constructor argument and an `rpcUrl` in the wallet options:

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

### Storage and the result read

A request's files (its sealed challenge, code and input) are added to the IPFS API of your own that `initializeStorage` names, as a URL or as host, protocol and port, before the request is sent. Each add goes out in chunks of 256 KiB and ends only once ten minutes pass in which the API takes no byte of it; an answer of 408, 409, 429 or 5xx is tried again 5 s apart for up to ten minutes, and 401 or 403 ends the run with an error that names the writer token. `runner.initializePublicIntake(baseUrl)` names the payload intake, under which a session handle `attachSession` gives reads its objects through the gateways; a run or a session after it is refused all the same, and so is a session's input.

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

The state cache keeps its entries in memory; `runner.enableStateCache(backend)` names a store of your own, any `{ get(k), set(k, v) }`, and `runner.disableStateCache()` turns the cache off. An entry is kept under `<chain id>|<state registry>|<wallet>|<key>`, the registry and the wallet in lower case, as `{ state, version, cid, wallet, chainId, registry, savedAt }`. `await runner.esrRead({ key, enclaveWallet, secureLockEnclave, resources, options })` serves a cached entry of the runner's chain and of the registry the PoX names where its cid is the registry's at the head, and, where a cid is missing on either side, where the two versions are equal: a free check, reads of the chain and no gas; `force: true` serves none. Otherwise it runs the state-fetch task by `run()` on the securelock, the node, the trustedzone, the resources and the options you give, its payload `ecld.fetch(<the key as a JSON string literal>)` or `readCode` as you wrote it, and answers `{ state, version, cid, wallet, fromCache, checkedOnChain, standing }`, the entry of the key held to the chain as every result's: only a saved one is cached. A free check that fails is told at `ECLog.DEBUG` and the task runs; an error the run throws passes as it is, and a run that ends otherwise than in `ECStatus.SUCCESS` throws `esrRead task failed for key <key>: <reason>`. In LOCAL mode no chain is read: every `esrRead` runs the task, a result's entries have no standing (`why`: `LOCAL mode reads no chain`), and its states are cached as it states them, under `LOCAL||<wallet>|<key>`.

### A plain task's rows

A task's saves land in output rows of its order, numbered from 0, and its result states them as a session's result states its own. Of a stored result whose every test stands, the object `getResultFromOrder` and `attachTask` answer, a session's summary and `getStructuredResult()` give `outputsCounted` (field 10, the count of the rows the run staged, a number of at most 2^32 - 1), `outputHead` (field 9, their head: the start head folded over them, 64 lower-case hex digits) and `landedAt` (field 15, the time the last of them landed); each is `null` where its field is absent or outside its form. The three are `null`, and `resultStates` is `[]`, on a stored result that fails a test and on an order with no stored result, an order canceled with no result among them. On a plain task's result (field 11 `0f`) fields 10 and 9 are held to the order's session (`sessionOf`'s `outputs` and `outputHead`) at the block the result is read at: the PoX takes a result only with a cover of the session's count and head, so a difference is told at `ECLog.WARNING` (`Order <order>: the result counts <count> output rows with the head <head>, and the order's session holds <outputs> with the head <session head>: its node posted a cover other than the result's. Nothing else of the result changes.`), and the result stands as read. A session's result is held to its rows themselves (`foldMatches`, see "Closing a session"). An end whose row sends the task again (a 39 of an answer not on the chain within its limit among them) is not sent again where the order's session holds a row: its saves stand.
