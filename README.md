<p align="center">
  <img src="docs/assets/mark.svg" width="88" alt="Evenlane" />
</p>

<h1 align="center">Evenlane</h1>

<p align="center">
  <strong>A shared tab where every share settles over Fiber.</strong><br/>
  One person pays. Everyone else pays them back in about two seconds, on a payment channel.
</p>

<p align="center">
  <a href="https://github.com/linoxbt/evenlane/actions/workflows/ci.yml"><img src="https://github.com/linoxbt/evenlane/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <img src="https://img.shields.io/badge/CKB-testnet-3cc68a" alt="CKB testnet" />
  <img src="https://img.shields.io/badge/Fiber-fnn%200.10.1-b8ec7c" alt="Fiber fnn 0.10.1" />
  <img src="https://img.shields.io/badge/tests-112%20passing-173d1f" alt="112 tests passing" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-c9d1e0" alt="MIT license" /></a>
</p>

<p align="center">
  <a href="https://evenlane.netlify.app">Live app</a> ·
  <a href="docs/testnet-evidence.md">Testnet evidence</a> ·
  <a href="docs/test-results.md">Test results</a> ·
  <a href="docs/live-checks.md">Live checks</a> ·
  <a href="docs/evenlane-demo.mp4">Demo video</a> ·
  <a href="docs/operations.md">Operations</a>
</p>

---

Evenlane is a group tab for trips, dinners and shared costs. One person pays the merchant and adds
the receipt. Evenlane splits it exactly, to the shannon, cancels out debts that run both ways, and
each person settles their share as a real payment over the
[Fiber Network](https://github.com/nervosnetwork/fiber), CKB's payment-channel network: all at once
or in parts, with a public proof for every payment.

Built for **Show Me the Use Case: Fiber Network Product Hackathon** (CKB testnet).

## Contents

- [The problem](#the-problem)
- [What Evenlane does](#what-evenlane-does)
- [Proven on CKB testnet](#proven-on-ckb-testnet)
- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Security model](#security-model)
- [Results](#results)
- [Running your own nodes](#running-your-own-nodes)
- [The web app](#the-web-app)
- [API reference](#api-reference)
- [Configuration](#configuration)
- [Operations](#operations)
- [Development](#development)
- [Verification status](#verification-status)
- [Hackathon requirements](#hackathon-requirements)
- [Documentation](#documentation)
- [License](#license)

## The problem

Splitting a shared bill is easy to calculate and annoying to finish. The maths takes seconds; the
paying back takes days. Somebody fronts the dinner, the taxi and the apartment, keeps a note, and
then chases five people across three payment apps, each with its own fees, limits and countries.
Small amounts are the worst: a bank transfer for 3.33 is not worth anyone's time, so it never
happens, and the person who paid quietly absorbs it.

The usual fix is an IOU app, which records the debt but does not move the money. Evenlane closes
the loop: the share is computed and paid in the same place, in seconds, for no fee, with a receipt
anyone can check. Fiber makes that possible, because a payment on an open channel costs nothing on
chain and settles as fast as two nodes can talk.

## What Evenlane does

| Capability | What it means |
| --- | --- |
| **Exact splits** | Amounts are integers in shannons (10⁻⁸ CKB), never floating point. An equal split uses the largest-remainder method, so the shares always add up to the receipt. Exact splits must add up to the total. |
| **Netting and offsets** | When two people owe each other, the smaller debt cancels against the larger, so Pay always charges what the netted summary shows. |
| **Settlement over Fiber** | Each share is paid as a Fiber payment on CKB testnet, in about two seconds, with no routing fee on the direct channel. |
| **Two ways to settle** | *Own nodes:* each person is paid on their own Fiber node and pays from it; Evenlane only checks the invoice and the payment secret and never holds money. *Hub nodes:* no setup; the demo's two nodes pay on everyone's behalf. |
| **Partial payments** | A share can be paid in parts. The rest stays open, and the app shows "0.4 paid, 0.6 left". |
| **Public proof** | Every payment has a page at `/proof/<hash>` that checks, in your browser, that SHA-256 of the payment secret equals the payment hash. Only the paid node can produce that secret. |
| **Never pays twice** | An unclear outcome (a timeout, a dropped connection) leaves the payment pending and is checked again on the node that sent it. It is marked failed only when that node confirms nothing was sent. |
| **Operator alerts in Slack** | A stuck payment, an overpayment, a late success, a failed rebalance, a Fiber node error or a failed deploy is posted to a Slack channel by the Evenlane alerts bot. Delivery is retried, falls back to posting straight to Slack, and a watchdog reports when the bot itself is down. |
| **Spending limits** | The hosted demo caps each payment, each tab per day and the whole hub per day, and tells people how much they can pay now. |
| **No account** | Join with a link or a code. Your device keeps a private token for the tab; the hub stores only its SHA-256. |

## Proven on CKB testnet

Everything below happened on CKB testnet with fnn v0.10.1, and every identifier is listed in
[docs/testnet-evidence.md](docs/testnet-evidence.md), written by `npm run evidence` from the live hub
and from CKB testnet itself.

| Step | Evidence |
| --- | --- |
| Two nodes funded from the faucet, 10,000 CKB each | [`0x5243e5c7…`](https://testnet.explorer.nervos.org/transaction/0x5243e5c76eeaa3dbf09742f36e5efb5541bce1d6629a1e324e3a1cb43799b9cb) |
| A 2,000 CKB channel opened between them, committed in block 23,427,449 | [`0x0615a108…`](https://testnet.explorer.nervos.org/transaction/0x0615a10877a1ff73b052249349464808426d1c3becccdedcb8695444c9018925) |
| First live share: Bao pays Ada 3.33333333 CKB for dinner (18 Dec) | `0xb0681bab…df81`, secret checks |
| The same flow from the web app on three phones, recorded in the demo video | `0x3129f676…31c6`, secret checks |
| A two-way debt offset first, then only the 1.83333333 CKB difference paid | `0xe91eac45…a912`, secret checks |
| Own-node mode: the invoice from the payee's node, the secret handed in by the payer and checked by the hub | [`0x0f3ca218…`](https://evenlane.netlify.app/proof/0x0f3ca21883a3acb6b4da1c6e1cbf13b3afe3c0ffc0c03598f7485ba9ec1c6db3) |
| A 1.5 CKB share paid in two parts through the API (1 + 0.5 CKB, 2.3 s and 2.1 s) | [`0x829de1b5…`](https://evenlane.netlify.app/proof/0x829de1b5601f232ff498b1ed24c01f84ed16fd4cf71459410581218495537e0e) · [`0x1ac3b636…`](https://evenlane.netlify.app/proof/0x1ac3b6360706f861ca50516598623b34fb26aca990cbf7ff59a33f3b5c7e0a9e) |
| 0.4 CKB of a 1 CKB share paid from the pay sheet on a phone (2.9 s), proof verified in the browser | [`0x3ccf0bb4…`](https://evenlane.netlify.app/proof/0x3ccf0bb4174dc8983ed0de7340a39baa53733a8045780cf89c6bb169341fc91d) |
| Two independent member nodes (not the hub's), funded from the faucet, pay 1 CKB node to node in 1.0 s; the hub sent nothing, refused a wrong secret, accepted the real one | [`0x51fe2a41…`](https://evenlane.netlify.app/proof/0x51fe2a4164580d97e2bfb49b6f5c335545c890738d0d9b7d86eadc81203d9c39) |
| A guest's debt to another guest settled through the organizer: Cho pays Ada 1 CKB, Ada pays Bao 2 CKB back over the channel (2.2 s each) | [`0x1c3719db…`](https://evenlane.netlify.app/proof/0x1c3719dbe74a64cc95bb1cb82920097f8ed082173fd525d36ed0c3d6e8a47450) · [`0xeb218627…`](https://evenlane.netlify.app/proof/0xeb218627f1df1c0f9c6bfefa5176750557ca94237b0e54258000f76152f2021f) |
| Rebalancing moved 500 CKB from the paying node to the receiving node, unattended (30 Dec) | `0x2405cd2c…2816`, payment succeeded |
| The nodes moved to their own service and restarted; payments carried on | [`0xc5981b1a…`](https://evenlane.netlify.app/proof/0xc5981b1a8620beb6ca866bab92fe14bb776e8e2a50ff7cd5ddf852cb44fbec97) |

In total, 30 payments have settled: 26 through the hosted hub (2 of them node to node in own-node
tabs) and 4 in the first local run. All paid no fee. 27 carry a payment secret, and for each one SHA-256 of the secret equals the payment
hash; the other three were made before secrets were recorded. No payment has failed after sending,
and none is pending. Amounts were deliberately small: testnet CKB, 0.4 to 3.33 CKB a payment.

![A share paid in part on a phone](docs/screens/pay-sheet.png)

## Quick start

### Try it in the browser

Open <https://evenlane.netlify.app>, start a tab, and send the link to a second phone (or a second
browser window). Add a receipt on one, then tap **Settle up** on the other. The payment is real: it
crosses a Fiber channel on CKB testnet, and the proof link checks its secret in your browser.

### Verify everything

```bash
pnpm install
```

```bash
pnpm install --dir integrations/slack --ignore-workspace
```

```bash
pnpm verify
```

`pnpm verify` runs every check in about 8 seconds: the type check, all 112 tests, the web build, the
Slack app's lint and a dependency audit. It records each test by file and name in
[docs/test-results.md](docs/test-results.md) (and as JSON in `docs/test-results.json`), and exits 1 if
anything fails. With npm, use `npm ci`, `npm ci --prefix integrations/slack` and `npm run verify`.

The 99 app tests cover the money rules, the Fiber adapter, the payment engine, the HTTP API, own-node
settlement, partial payments, alerts, the node log watcher and the node move; the Slack alerts app has
13 more. They need no Fiber node: a fake port in `packages/fiber-port/test/` stands in for one.

### Run the live checks against the hosted app

```bash
npm run live:api
```

```bash
npm run live:phone
```

The first pays a 1.5 CKB share in two parts through the API and checks both proofs; the second does
a part payment from the pay sheet in a phone-sized browser (Playwright with Chromium) and saves
screenshots to `docs/screens/`. Both make real testnet payments and append a row to
[docs/live-checks.md](docs/live-checks.md). With `EVENLANE_OPS_TOKEN` set they archive their test
tab afterwards.

### Regenerate the evidence

```bash
EVENLANE_OPS_TOKEN=<operator token> npm run evidence
```

## How it works

### Architecture

```mermaid
flowchart LR
  subgraph Phones
    A["Organizer<br/>(paid the merchant)"]
    G["Guests<br/>(owe a share)"]
  end
  WEB["Web app<br/>Netlify · React"]
  HUB["Hub<br/>Railway · Fastify<br/>ledger · payment engine · alerts"]
  DB[("Postgres (or SQLite)<br/>append-only event log<br/>+ projection")]
  subgraph NODES["fiber-nodes service (Railway)"]
    NA["fnn a<br/>paying node"]
    NB["fnn b<br/>receiving node"]
  end
  OWN["Members' own<br/>fnn nodes"]
  CKB[("CKB testnet<br/>channel funding tx")]
  S3[("Bucket<br/>encrypted node backups")]
  BOT["evenlane-slack (Railway)<br/>Bolt app · alert receiver"]
  SL["Slack<br/>#alerts channel"]

  A --> WEB
  G --> WEB
  WEB -- "HTTPS /api" --> HUB
  HUB <--> DB
  HUB -- "JSON-RPC + biscuit<br/>new_invoice · send_payment · get_payment" --> NA
  HUB -- JSON-RPC --> NB
  NA == "Fiber channel" ==> NB
  NA -. funding .-> CKB
  HUB -- "parse_invoice · check secret" --> OWN
  OWN == "Fiber" ==> OWN
  NODES -- "boot backup" --> S3
  HUB -- "POST /alerts · bearer token<br/>(private network)" --> BOT
  BOT -- "chat.postMessage<br/>(Socket Mode)" --> SL
```

| Component | Holds | Responsibility | Must never |
| --- | --- | --- | --- |
| Ledger (`packages/ledger`) | nothing | splits, obligations, netting, offsets, settling part or all of a share | use floating point, or settle more than is left |
| Hub (`apps/hub`) | the event log, hashed member tokens, the nodes' RPC tokens | API, payment engine, sweeper, limits, alerts, operator routes | mark a payment succeeded without the paying node's `Success`, or send a second payment while one is unresolved |
| Fiber port (`packages/fiber-port`) | the two nodes' RPC addresses | the only code that talks to fnn: invoices, payments, status, channel reads, rebalancing | expose node URLs or node error text to a browser |
| Fiber nodes (`fiber-nodes` service) | node keys and channel state | pay and receive for hub-node tabs | start from old channel state, or run the same keys twice |
| Web app (`apps/web`) | a private token per tab, on the device | the tab, receipts, pay sheet, proof page | hold node access or keys |
| Slack alerts app (`integrations/slack`) | the bot's Slack tokens, the shared alert token | take alerts from the hub over the private network and post them to the channel | accept an alert without the shared token, or reach the nodes or the ledger |
| Members' own nodes | their own keys and funds | issue invoices and pay them, in own-node tabs | (outside Evenlane's control) |

### Two ways to settle a tab

| | Own nodes | Hub nodes |
| --- | --- | --- |
| Who holds the money | each member, on their own node | the hub's two nodes (custodial; testnet demo) |
| Setup | each member connects their node's pubkey | none |
| A payment | the person owed creates an invoice on their node; the person who owes pays it from theirs and hands in the secret | the hub creates the invoice on node b and pays it from node a |
| What the hub checks | the invoice is signed by the connected node, on the right network, for no more than is left; SHA-256 of the secret equals the hash | the payer node's `get_payment` reports `Success`; the secret it learned hashes to the payment hash |
| Who can owe whom | anyone | anyone; a debt between two guests is settled through the organizer (guests share one paying node) |

### One payment, step by step (hub nodes)

1. Bao taps **Pay**. The request carries the amount Bao confirmed; the hub refuses to charge a different one.
2. The hub checks the limits, then the channel: ready, enough on the paying side.
3. Node b creates the invoice (`new_invoice`), and so makes the payment secret. The hub records the payment as pending *before* anything is sent.
4. Node a reads the invoice back (`parse_invoice`) and the hub checks amount and currency, then node a pays it (`send_payment`).
5. The hub polls `get_payment` on node a until `Success`, stores the secret node a learned only if it hashes to the payment hash, and settles that part of the share.
6. If the answer is unclear, the payment stays pending. The sweeper asks the same node again; after 30 minutes it alerts the operator and the share stays locked.

### Money rules

- All amounts are integer strings of shannons; parsing and display never use floating point.
- An equal split among chosen people uses the largest remainder: 10 CKB over three is 3.33333334, 3.33333333, 3.33333333.
- The payer's own share creates no debt. Debts between the same two people net to one.
- A payment settles at most what is left on its share; a share is paid when nothing is left.

## Security model

### Invariants

Each invariant is enforced in code and attacked by a named test.

| ID | Invariant | Enforced by | Tests |
| --- | --- | --- | --- |
| I-1 | **Exact money.** Shares add up to the receipt; no floating point anywhere | `packages/ledger` | splitEqual sum equals total; display formatting and parsing never use floats |
| I-2 | **Success only from the node.** A payment is succeeded only when the paying node says `Success` | `payments.ts` | audit #1, review H1 |
| I-3 | **Never pays twice.** One pending payment per share (a database constraint); an unclear outcome blocks a retry | `store.ts`, `payments.ts` | audit #1, #2, #3; a retry does not send after an earlier attempt settles the share |
| I-4 | **Checked on the node that sent it.** "Not found" counts only from that same node, after a grace period | `fiber-port`, `payments.ts` | review H1; audit #4 |
| I-5 | **Charged what was confirmed.** Pay carries the amount the person saw; anything else is refused | `payments.ts` | review L3/L4 |
| I-6 | **Never more than is left.** A part payment or an invoice can't exceed the open amount; an overpayment is recorded and alerted | `ledger`, `payments.ts` | settle takes part or all of what is left; audit #3b |
| I-7 | **Proof is checkable.** The stored secret must hash to the payment hash, and the proof page re-checks it | `payments.ts`, `Proof.tsx` | a preimage that does not match the hash is not stored |
| I-8 | **Own nodes stay non-custodial.** In an own-node tab the hub only checks invoices and secrets; a hub tab refuses member nodes; someone owed can't disconnect | `app.ts`, `payments.ts` | own-node tests in `direct.test.ts` |
| I-9 | **Deterministic state.** Replaying the event log rebuilds the projection exactly | `store.ts` | replay rebuilds the projection exactly; replaying rebuilds direct payments exactly |
| I-10 | **No secrets leave the server.** Node URLs and node error text never reach a browser; member tokens are stored hashed | `app.ts`, `fiber-port` | audit: node URLs never reach the client |
| I-11 | **Bounded spending.** Per-payment, per-tab and hub-wide daily caps, and an hourly pay limit per client | `payments.ts`, `app.ts` | limits tests |
| I-12 | **Node state moves once.** Retired only on a matching checksum; a node never starts from a stale copy | `fiber-transfer.mjs`, entrypoint | node state moves exactly once; a wrong checksum keeps it |

### Trust assumptions

These are stated, not hidden.

- **Hub-node tabs are custodial.** The hub controls both nodes, so it could pay itself. That is fine for a
  testnet demo and is why own-node tabs exist. The hub refuses hub-node tabs on mainnet
  (`EVENLANE_NETWORK=mainnet`, no override) and when `EVENLANE_HUB_TABS=0`; only own-node tabs run then.
- **The payer's node reports honestly.** The hub settles on `get_payment`. A proof page shows a secret that
  only the paid node could have made, but in a hub-node tab both nodes belong to the hub.
- **In own-node tabs the hub trusts the secret, not the person.** A secret that hashes to the invoice's hash
  proves the paid node released it, which it does only on payment.
- **One database file.** The event log lives on one Railway volume. It can be rebuilt from events, but
  there is no second copy of the database yet.
- **Channel backups are taken at boot.** Payments after the last boot are not in the newest backup;
  `scripts/backup-drill.mjs` checks a backup can be restored (it passed on the 30 Dec backup); see
  [docs/operations.md](docs/operations.md).

## Results

| Check | Runs | Result |
| --- | --- | --- |
| `pnpm verify`: type check, tests, build, lint, audit | every push, in CI (npm and pnpm installs) | 7 / 7 steps pass; [every test recorded](docs/test-results.md) |
| Unit and integration tests | every push, in CI | 99 / 99 pass |
| Slack alerts app tests | every push, in CI | 13 / 13 pass |
| Alert delivery to Slack (`POST /api/ops/alert-test`) | 30 Dec | delivered: the bot posted the test alert in the channel |
| Payments settled on testnet | 30 | 30 succeeded, 0 fees, 27 with a secret that checks |
| Live API check (`npm run live:api`) | see [live checks](docs/live-checks.md) | two-part payment, both proofs check |
| Live stablecoin check (`npm run live:token`) | see [live checks](docs/live-checks.md) | 6 tUSD share paid over the tUSD channel, proof names tUSD |
| Live phone check (`npm run live:phone`) | see [live checks](docs/live-checks.md) | part payment from the pay sheet, proof verified in the browser, no page errors |
| Payment time on the hosted app | every timed run | 2.1 to 2.9 s from request to settled |
| Nodes restarted with a fresh encrypted backup | 2 restarts on 29 Dec (22:19, 23:28 UTC) | backup uploaded each time; payments worked after each |

## Running your own nodes

1. Build or download `fnn` v0.10.1 ([releases](https://github.com/nervosnetwork/fiber/releases)) and put it on your `PATH` (or pass `FNN=/path/to/fnn`).
2. Create two node folders with keys and testnet config, and print their funding addresses. `FIBER_TESTNET_CONFIG` is `config/testnet/config.yml` from a fiber v0.10.1 checkout:
   ```bash
   FIBER_TESTNET_CONFIG=/path/to/fiber/config/testnet/config.yml npx tsx scripts/gen-node-keys.ts
   ```
3. Fund both addresses from the [Nervos Pudge faucet](https://faucet.nervos.org), then check:
   ```bash
   npx tsx scripts/balances.ts
   ```
4. Start both nodes:
   ```bash
   FIBER_SECRET_KEY_PASSWORD=change-me ./scripts/start-nodes.sh
   ```
5. Open a 2,000 CKB channel from node a to node b. Take node b's multiaddr from the "Started listening" line in `nodes/b/fnn.log`:
   ```bash
   EVENLANE_PAYEE_MULTIADDR=/ip4/127.0.0.1/tcp/8119/p2p/<id> npx tsx scripts/open-demo-channel.ts
   ```
6. Start the hub:
   ```bash
   EVENLANE_MEMBER_NODE_MAP_FILE=./data/node-map.txt npm start
   ```
7. Run the end-to-end payment (Ada, Bao and Cho; a 10 CKB dinner; Bao pays 3.33333333 CKB):
   ```bash
   FIBER_LIVE=1 npx tsx scripts/demo-payment.ts
   ```

For an own-node tab, each member connects the pubkey from their node's `node_info` when they create
or join the tab.

## The web app

Each page is its own module (`apps/web/src/pages/`) and its own bundle chunk, loaded only when visited.

| Path | Page |
| --- | --- |
| `/` | Landing page, with live counters and the latest payment hashes |
| `/new` | Start a tab (hub nodes or own nodes) |
| `/join`, `/j/:code` | Join with a code, or from an invite link |
| `/t/:tripId` | The tab: balances, receipts, shares, the pay sheet, payments |
| `/proof/:hash` | Public proof of one payment, checked in the browser |
| `/wallet` | Browser wallet: a Fiber node in the tab, its testnet CKB, its channel to Evenlane, backup |
| `/app` | Your tabs on this device |
| `/how-it-works`, `/fiber`, `/security`, `/network`, `/faq` | Information pages, in the menu |

### Browser wallet

Own-node tabs need a Fiber node per person. For people without one, `/wallet` runs a real Fiber node
in the browser tab ([fiber-js](https://www.npmjs.com/package/@nervosnetwork/fiber-js), fnn compiled to
WebAssembly):

1. **Keys stay in the browser.** They are made in the tab and kept in its storage; the channel state
   lives in its IndexedDB. A backup file restores the keys (and so the on-chain CKB), not open channels.
2. **Testnet CKB.** The faucet doesn't take requests from browsers, so the hub claims it for the
   wallet's address (`POST /api/wallet/faucet`): once a day per connection and per address, 30 an hour.
3. **A channel to Evenlane.** The wallet dials the hub's receiving node over `wss://` (fnn serves
   WebSocket on its P2P port, behind a public Railway domain) and opens a CKB channel of 200 CKB or
   more; that node adds 300 CKB on its side so the wallet can be paid as well as pay.
4. **In a tab.** "Use my browser wallet" makes it your node; "Ask … with my wallet" makes the invoice;
   "Pay … from my wallet" pays it, Bao → hub node → Ada, and hands in the payment secret. The hub only
   routes; it never holds the money, and the proof says `custody: member`.

It runs while the site is open in one tab (a browser lock stops two tabs running one node). The
Fiber node is a 16 MB chunk (7.4 MB compressed) loaded only by the wallet. The site is cross-origin
isolated (COOP/COEP) for it, and its CSP allows only WebAssembly, the node's worker, the testnet RPC
and the hub node's `wss://` address. Wallet channels are CKB only.

The pay sheet, menu and dialogs trap focus and close with Escape; every page has its own title and
heading; motion stops when the device asks for reduced motion.

| | | |
| --- | --- | --- |
| ![Start a tab](docs/screens/new-tab.png) | ![The tab](docs/screens/tab-organizer.png) | ![The proof page](docs/screens/proof.png) |

## API reference

| Route | Who | What |
| --- | --- | --- |
| `GET /api/health` | anyone | mode, network, settlement |
| `GET /api/stats` | anyone | settled totals and the latest payment hashes |
| `POST /api/trips` | anyone | start a tab; returns your token |
| `GET /api/join/:code` · `POST /api/trips/join` | anyone | preview and join a tab |
| `GET /api/trips/:id` | member | the tab, with what you can pay now |
| `POST /api/trips/:id/receipts` | member | add a receipt (equal among chosen people, or exact) |
| `POST /api/trips/:id/obligations/:ob/pay` | member | pay a share or part of it (hub nodes) |
| `POST /api/trips/:id/obligations/:ob/invoice` | member | post an invoice from your node (own nodes) |
| `POST /api/trips/:id/payments/:p/proof` · `…/cancel` | member | hand in the payment secret; withdraw an invoice |
| `POST /api/trips/:id/members/me/fiber-node` | member | connect, switch or disconnect your node |
| `GET /api/payments/:id` | member | one payment's status |
| `GET /api/proof/:hash` | anyone | a payment's hash, secret, amount and fee |
| `GET /api/ops/attention` | operator | stuck and overpaid payments |
| `GET /api/ops/evidence` | operator | node report and every payment (no names or tokens) |
| `GET /api/ops/trips` · `POST /api/ops/trips/:id/archive` | operator | list tabs; archive a test tab |
| `POST /api/ops/alert-test` | operator | send a test alert and report delivery (`primary` or `fallback`) |
| `POST /api/ops/node-alert` | operator | an `ERROR` line from a Fiber node, sent by the nodes service; raises a `node_error` alert |
| `POST /api/ops/railway/:secret` | Railway webhook | a failed or crashed deployment; raises a `deploy_failed` alert |

## Configuration

All settings are environment variables; [.env.example](.env.example) lists every one with its default.

| Variable | Purpose |
| --- | --- |
| `EVENLANE_PAYER_RPC_URL`, `EVENLANE_PAYEE_RPC_URL` | the two nodes' RPC (server only); the hub refuses to start without them |
| `EVENLANE_PAYER_BISCUIT`, `EVENLANE_PAYEE_BISCUIT` | biscuit token for each node's RPC |
| `EVENLANE_AUTO_BIND` | `organizer`: each tab's organizer is paid on node b and guests pay from node a |
| `EVENLANE_MAX_PAYMENT_MINOR` | largest single payment (hosted: 20 CKB) |
| `EVENLANE_DAILY_BUDGET_MINOR`, `EVENLANE_TAB_DAILY_CAP_MINOR` | most the hub sends per 24 h, in all (500 CKB) and per tab (60 CKB) |
| `PAY_LIMIT_PER_HOUR`, `RATE_LIMIT_PER_MIN` | payments per hour and requests per minute per client |
| `EVENLANE_PAYMENTS_FROZEN` | `1`: send nothing and pause the rebalancer (while restoring nodes) |
| `EVENLANE_REBALANCE`, `EVENLANE_REBALANCE_EVERY_MS` | top up whichever node's side of a channel falls below 40%, for the CKB channel and each token channel |
| `EVENLANE_WALLET_PEER_ADDR`, `EVENLANE_WALLET_PEER_PUBKEY` | hub: where browser wallets connect (node b's `wss://` multiaddr and key); unset = no wallets |
| `EVENLANE_WALLET_FAUCET`, `EVENLANE_WALLET_FAUCET_PER_HOUR` | hub: `0` turns the testnet faucet route off; claims per hour across the hub (30) |
| `EVENLANE_PAYEE_PUBLIC_P2P`, `EVENLANE_WALLET_CHANNEL_MIN_MINOR`, `EVENLANE_WALLET_CHANNEL_ADD_MINOR` | nodes: open node b's P2P port; least a wallet funds a channel with (200 CKB); what b adds (300 CKB) |
| `EVENLANE_HUB_TABS` | `0`: own-node tabs only (always the case on mainnet) |
| `EVENLANE_ALERT_WEBHOOK_URL`, `EVENLANE_ALERT_WEBHOOK_TOKEN` | where alerts go: the Evenlane Slack app on the private network (with its shared token, 32+ characters), or a Slack or Discord incoming webhook |
| `EVENLANE_ALERT_SLACK_BOT_TOKEN`, `EVENLANE_ALERT_SLACK_CHANNEL` | fallback: post straight to Slack when the Slack app can't take an alert |
| `EVENLANE_RAILWAY_WEBHOOK_TOKEN` | secret path segment for Railway's deploy-failure webhook |
| `EVENLANE_OPS_TOKEN` | bearer token (32+ characters) for the `/api/ops` routes |
| `EVENLANE_ROLE` | `nodes`: run only the two fnn nodes (the separate nodes service) |
| `DATABASE_URL` | Postgres for the hub; lets several hub instances share one database (hosted: 2 replicas) |
| `EVENLANE_MIGRATE_FROM_SQLITE` | `1`: on boot, copy the SQLite file at `DATABASE_PATH` into an empty Postgres, then check the copy |
| `EVENLANE_TOKENS` | stablecoins tabs can settle in (JSON: name, decimals, peg, type script, caps); unset = CKB only |
| `EVENLANE_NODE_UDTS` | nodes service: tokens added to both nodes' `udt_whitelist` at boot |
| `EVENLANE_PAYER_CHANNEL_BISCUIT` | a node token that may open channels; set only while opening a token channel |
| `DATABASE_PATH`, `WEB_DIST`, `CORS_ORIGINS` | SQLite file (when `DATABASE_URL` is unset), built web app, allowed browser origins |

The Slack alerts app (`evenlane-slack` service) takes `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `ALERT_TOKEN`
(the same value as the hub's `EVENLANE_ALERT_WEBHOOK_TOKEN`) and `ALERT_CHANNEL`; see
[integrations/slack](integrations/slack#configuration).
| `TRUST_PROXY`, `CLIENT_IP_HEADER` | how the client address is read behind a proxy (Railway: `1`, `x-real-ip`) |
| `BACKUP_S3_*`, `EVENLANE_BACKUP_KEY` | where encrypted node backups go, and their key |

## Operations

- **Hosting.** Netlify serves the web app; Railway runs the hub, a separate `fiber-nodes` service (so
  deploying the hub never restarts the nodes) and the `evenlane-slack` alerts app. The image checks the fnn binary's SHA-256 before installing it.
- **Deploys.** The hub and the Slack app are connected to `main` with watch paths; pushes deploy them
  once Railway's autodeploy is enabled in the dashboard. The nodes service is pinned to a commit and moved
  by hand, because a restart reloads channel state. Netlify deploys are manual until the repository is
  linked in Netlify. Steps: [docs/operations.md](docs/operations.md#deploys).
- **Alerts.** A stuck payment (30 minutes unresolved), an overpayment, a late success, a failed rebalance,
  a Fiber node `ERROR` line and a failed or crashed Railway deploy are logged as `NEEDS OPERATOR` and sent
  to `EVENLANE_ALERT_WEBHOOK_URL`, at most once an hour each. Delivery is retried for about 45 minutes and
  falls back to posting straight to Slack; a watchdog reports when the Slack app stops answering.
  In the hosted setup they go to Slack through the Evenlane alerts app
  ([integrations/slack](integrations/slack)), a Bolt app that takes them over Railway's private network
  and posts them with its bot; an incoming webhook works too. Setup and the delivery check
  (`POST /api/ops/alert-test`): [Sending alerts to Slack](docs/operations.md#sending-alerts-to-slack).
- **Stuck payments.** A flagged payment stays locked, because money may have moved. Read `get_payment` on the
  paying node, then record the answer:
  ```bash
  DATABASE_PATH=./data/evenlane.sqlite npx tsx scripts/resolve-payment.ts <paymentId> succeeded
  ```
- **Backups.** Every nodes-service boot takes a cold copy of the channel state, encrypts it with AES-256-GCM
  and uploads it to a bucket. The container refuses to start with no node state rather than guess.
- **Shutdown.** On `SIGTERM` the hub stops taking requests, lets payments in progress record their result
  (up to 10 s), then closes the database.

Runbook: [docs/operations.md](docs/operations.md).

## Development

### Repository layout

```
apps/web/              React + Vite web app: landing, tab, pay sheet, proof page, info pages
apps/hub/              Fastify API, SQLite event store, payment engine and sweeper, alerts, ops routes
packages/ledger/       money rules (pure, no I/O)
packages/fiber-port/   the Fiber boundary: fnn JSON-RPC adapter (test fake under test/)
packages/shared/       types and zod request schemas
scripts/               verify (every check, recorded), node keys and start, channel open, demo payment, evidence, resolve a payment,
                       container entrypoint, node move, encrypted backups
scripts/live/          live checks against the hosted app (API and phone browser)
integrations/slack/    Evenlane alerts: Bolt for JavaScript Slack app that posts operator alerts
docs/                  testnet evidence, live checks, operations, spec, product notes, screenshots, video
```

### Quality

- **Tests:** 99 cases with Node's test runner, including the audit and review findings as named
  regression tests; the Slack app adds 13. `npm test` runs the app's alone.
- **`pnpm verify`:** every check in one command, with each test recorded in
  [docs/test-results.md](docs/test-results.md).
- **CI:** `pnpm verify` on a fresh pnpm install and `npm run verify` on the npm install the deploys use,
  on every push ([workflow](.github/workflows/ci.yml)).
- **Live checks:** `npm run live:api`, `live:token`, `live:phone`, `live:guests` and `live:own-nodes` exercise the
  hosted app with real testnet payments and log every run.
- **Code:** strict TypeScript, a pure ledger, one module per page, one boundary to Fiber.

## Verification status

| Area | Tests (CI) | CKB testnet, live |
| --- | --- | --- |
| Splits, netting, offsets, part payments | Verified | Verified: offset then pay (`0xe91eac45…`), two-part payments |
| Hub-node payments: invoice, send, status, secret | Verified with the fake port | Verified: 24 payments, no fees, in both directions across the channel |
| Never paying twice on an unclear outcome | Verified (audit #1 to #4, review H1) | Not provoked live; no payment has been unclear |
| Own-node payments: invoice check, secret check | Verified | Verified with two independent member nodes the hub does not control (`0x51fe2a41…`, 30 Dec) |
| Guest-to-guest debts in hub tabs (through the organizer) | Verified | Verified: both legs paid live, including organizer to guest (`0x1c3719db…`, `0xeb218627…`) |
| Proof page | Verified | Verified in a phone browser on the live site |
| Alerts | Verified (Slack app, Slack and Discord webhooks, retries, direct-to-Slack fallback, watchdog, node log watcher, Railway webhook, token checks, hourly limit across restarts) | Verified on 30 Dec: the hub's test alert and Railway's test deploy-failure event were posted by the deployed bot in Slack; node log lines pass through the watcher after a restart. No real alert has fired (nothing has been stuck) |
| Rebalancing (both directions) | Verified with the fake port | Verified: moved 500 CKB toward the receiving node on 30 Dec; runs every 10 minutes |
| Rebalancing the tUSD channel | Verified: token invoice, token channel only, CKB channel untouched, one-token margin | Verified: moved 4,988 tUSD over the tUSD channel (`0xbf364143…`), leaving it at 5,000 / 5,000; the CKB channel was not touched |
| Node move and backups | Verified (move, checksum, S3 signing) | Verified: moved once; every restart uploads an encrypted backup; the restore drill passed on the 30 Dec backup |
| Postgres store, several hub instances | Verified on Postgres in CI: one payment and one refusal when two instances pay the same share at once; leader failover; SQLite copy check | Verified: 270 events copied from SQLite with identical totals; 2 hub replicas serve traffic; payments pass on both |
| Stablecoin tabs (token channels) | Verified: token invoices, token-only routing, wrong-token invoices refused, caps per token | Verified: 10,000 tUSD channel opened (`0x9e3b798b…`); a 6 tUSD share paid over it in 2.4 s, no fee (`0x7b153e20…`); the channel moved 6 tUSD, the CKB channel nothing |
| Mainnet | Verified: hub-node tabs refused | Not run. Only own-node tabs would run there |

## Hackathon requirements

| Requirement | How Evenlane meets it |
| --- | --- |
| A product that uses Fiber Network | Every share settles as a Fiber payment over a CKB testnet channel |
| Working demo with a hosted interface | <https://evenlane.netlify.app>, live on testnet, no login |
| Real Fiber transactions | 30 payments, listed with hashes and checkable secrets in [docs/testnet-evidence.md](docs/testnet-evidence.md) |
| Demo video | [docs/evenlane-demo.mp4](docs/evenlane-demo.mp4) |
| Public repository | this repository |
| Product-market fit and go-to-market | [docs/pmf.md](docs/pmf.md), [SUBMISSION.md](SUBMISSION.md) |

## Documentation

| Document | Contents |
| --- | --- |
| [docs/testnet-evidence.md](docs/testnet-evidence.md) | Nodes, channel, funding transaction and every payment, generated from the hub and CKB testnet |
| [docs/test-results.md](docs/test-results.md) | Every test and check from the last `pnpm verify`, written by the script |
| [docs/live-checks.md](docs/live-checks.md) | Every run of the live checks, written by the scripts |
| [docs/operations.md](docs/operations.md) | Running the nodes, backups, recovery, alerts, stuck payments |
| [integrations/slack](integrations/slack) | The Slack app that posts operator alerts |
| [docs/demo-notes.md](docs/demo-notes.md) | The first live run on 18 December 2026, step by step |
| [docs/SPEC.md](docs/SPEC.md) | The build specification (revision 2) and where the build differs |
| [docs/pmf.md](docs/pmf.md) | Who it is for and why they would keep using it |
| [SUBMISSION.md](SUBMISSION.md) | The hackathon submission write-up |
| [CHANGELOG.md](CHANGELOG.md) | Release history |
| [docs/video-credits.md](docs/video-credits.md) | Music, sound and voice credits for the demo video |

## License

Released under the [MIT License](LICENSE).

Built for the Show Me the Use Case: Fiber Network Product Hackathon, on
[Fiber Network](https://github.com/nervosnetwork/fiber) and [CKB](https://www.nervos.org).
