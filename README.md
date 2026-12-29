# Evenlane

**Split the bill. Settle each share over Fiber.**

Evenlane is a group tab. One person pays the merchant and adds the receipt. Evenlane splits it exactly (to the shannon, never with floating point), nets who owes whom, and each person pays their share as a real payment over the [Fiber Network](https://github.com/nervosnetwork/fiber) on CKB, all at once or in parts.

Each tab picks how it settles when it is started:

- **Own nodes (non-custodial).** Everyone is paid on their own Fiber node and pays from it. The person owed posts an invoice from their node; the person who owes pays it from theirs and hands in the payment secret. Evenlane only checks the invoice (signed by the right node, right network, no more than what is left) and the secret, and never holds the money. Anyone can owe anyone.
- **Hub nodes (no setup).** The hosted demo's two testnet nodes do the paying: the organizer is paid on one and guests pay from the other. Here the hub holds those funds, so guests split receipts with the organizer only.

Built for *Show Me the Use Case: Fiber Network Product Hackathon* (CKB testnet).

- App (**live** Fiber testnet payments, no login): https://evenlane.netlify.app
- API and the two Fiber nodes: https://evenlane-production.up.railway.app (Railway; also serves the same app)
- Product rationale: [docs/pmf.md](docs/pmf.md)
- Submission write-up: [SUBMISSION.md](SUBMISSION.md)
- Build contract: [docs/SPEC.md](docs/SPEC.md)
- Live testnet run log: [docs/demo-notes.md](docs/demo-notes.md)

## How it works

```
 browser (React)  ──HTTP──▶  hub (Fastify)  ──JSON-RPC──▶  payee fnn node: new_invoice
                              │ ledger (pure)               payer fnn node: parse_invoice, send_payment, get_payment
                              │ SQLite event log                     │
                              ▼                                      └── Fiber channel ──▶ payee node
                         tab, obligations, payments
```

1. **Ledger** (`packages/ledger`): equal split by largest remainder (optionally among a subset of members), exact split validation, obligations toward the payer, pairwise netting, automatic offsets (when two people owe each other, the smaller debt cancels against the larger), settlement. Pure functions; all amounts are integer strings of minor units.
2. **Hub** (`apps/hub`): HTTP API over an append-only event log. Every write is one SQLite transaction that appends events and updates the projection; a test rebuilds the projection from events and checks it matches. Recording the node's answer about a payment twice changes nothing, and the database allows only one pending payment per share.
3. **FiberPort** (`packages/fiber-port`): the only Fiber boundary. It drives two fnn v0.10.1 nodes over JSON-RPC; there is no simulated mode (the tests use an in-memory fake that lives under `packages/fiber-port/test/`). Pay in a hub-nodes tab = `new_invoice` on the payee node (which makes the payment secret) → `parse_invoice` amount check on the payer node → `send_payment` → poll `get_payment` until `Success`; the secret the payer node learns is stored only if it hashes to the payment hash, and `/proof/<hash>` lets anyone check it in the browser. In an own-nodes tab the hub only runs `parse_invoice` on the invoice a member posts and checks the secret they hand in. If the outcome is unclear (a timeout, a dropped connection) the payment stays pending and is checked again, always on the node that sent it. It is only marked failed when that same node confirms nothing was sent, so a retry can never pay twice. "Never sent" is re-checked for a day afterwards, and a late success is still recorded. Pay also carries the amount the person confirmed, and the hub refuses to charge a different one.
4. **Web** (`apps/web`): one-column, phone-first UI. Create a tab (hub nodes or own nodes), share the `/j/<code>` link or the code, add receipts (split equally among chosen people, or exact amounts), see the netted summary, pay a share in full or in parts, watch the invoice → hash → settled, and open the proof. Settle up walks through every share you owe. Members with nothing open can leave a tab.
5. **Alerts** (`apps/hub/src/alerts.ts`): a payment unresolved for 30 minutes (including one the node keeps reporting in flight), a payment that paid more than was left, a late success and a failed rebalance are logged as `NEEDS OPERATOR` and, with `EVENLANE_ALERT_WEBHOOK_URL`, POSTed to a webhook (Slack- and Discord-compatible JSON). `GET /api/ops/attention` lists stuck and overpaid payments for the operator.

## Pages

Each page is its own module (`apps/web/src/pages/`) and its own bundle chunk, loaded only when visited.

| Path | Page |
|---|---|
| `/` | Landing page (marketing only) |
| `/new` | Start a tab |
| `/join` | Join with a code |
| `/j/:code` | Join from an invite link |
| `/t/:tripId` | The tab: balances, receipts, shares, pay, payments |
| `/proof/:hash` | Public proof of one payment, checked in the browser |
| `/app` | Your tabs on this device |
| `/how-it-works`, `/fiber`, `/security`, `/network`, `/faq` | Information pages (in the menu) |

No login: you join a tab through its link or code, and your device keeps a private token for that tab (the hub stores only its SHA-256).

## Run it

Node 22.13+. The hub needs two running Fiber nodes (see *Live Fiber on testnet* below); it refuses to start without their RPC addresses. `npm test` needs no node.

```bash
npm install
```

```bash
npm test
```

```bash
npm run build && npm start
```

With `EVENLANE_PAYER_RPC_URL` and `EVENLANE_PAYEE_RPC_URL` set, open http://127.0.0.1:8787. For UI development run `npm run dev:hub` and `npm run dev:web` (Vite on :5173 proxies `/api`).

## Run it live on Fiber testnet

1. Build or download `fnn` v0.10.1 ([releases](https://github.com/nervosnetwork/fiber/releases)) and put it on your `PATH` (or pass `FNN=/path/to/fnn` below).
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
5. Open a direct 2000 CKB channel from node a (payer) to node b (payee). Take node b's multiaddr from the "Started listening" line in `nodes/b/fnn.log`:
   ```bash
   EVENLANE_PAYEE_MULTIADDR=/ip4/127.0.0.1/tcp/8119/p2p/<id> npx tsx scripts/open-demo-channel.ts
   ```
6. Start the hub live:
   ```bash
   EVENLANE_MEMBER_NODE_MAP_FILE=./data/node-map.txt npm start
   ```
7. Run the end-to-end payment (creates Ada, Bao and Cho, binds Ada to node b and Bao to node a, adds a 10 CKB dinner, and Bao pays 3.33333333 CKB):
   ```bash
   FIBER_LIVE=1 npx tsx scripts/demo-payment.ts
   ```

## Configuration

All settings are environment variables; see [.env.example](.env.example).

| variable | default | meaning |
|---|---|---|
| `CORS_ORIGINS` | none | browser origins allowed to call the API from another host (the Netlify frontend) |
| `HOST`, `HUB_PORT` (or `PORT`) | `127.0.0.1`, `8787` | where the hub listens |
| `DATABASE_PATH` | `./data/evenlane.sqlite` | SQLite file (event log + projection) |
| `WEB_DIST` | `./apps/web/dist` | built web app served by the hub |
| `CLIENT_IP_HEADER` | none | a header the proxy overwrites with the client address; rate limits count per that address (Railway: `x-real-ip`) |
| `TRUST_PROXY` | `0` | number of reverse proxies in front of the hub (Railway: `1`). The client address is read that many entries from the right of `X-Forwarded-For`, so a forged entry cannot dodge rate limits. Set it only when the hub is reachable solely through the proxy |
| `RATE_LIMIT_PER_MIN` | `300` | requests per minute per IP; creating, joining and paying get a tenth of that |
| `EVENLANE_MAX_PAYMENT_MINOR` | `100000000000` (1000 CKB) | largest single payment the hub will send |
| `EVENLANE_AUTO_BIND` | none | `organizer`: each tab's organizer is paid on the payee node and every guest pays from the payer node (hosted demo) |
| `EVENLANE_RUN_NODES` | none | `1`: the container also runs the two demo fnn nodes (single-container setup) |
| `EVENLANE_ROLE` | none | `nodes`: run only the two fnn nodes and a health endpoint (the separate nodes service; see [docs/operations.md](docs/operations.md)) |
| `EVENLANE_PAYER_RPC_URL`, `EVENLANE_PAYEE_RPC_URL` | none | the two nodes' RPC URLs (server only, never sent to the browser) |
| `EVENLANE_PAYER_BISCUIT`, `EVENLANE_PAYEE_BISCUIT` | none | Biscuit token sent to each node's RPC when it requires auth |
| `EVENLANE_MEMBER_NODE_MAP`, `EVENLANE_MEMBER_NODE_MAP_FILE` | none | which member uses which hub node (`memberId:payer,memberId:payee`), when `EVENLANE_AUTO_BIND` is not set |
| `EVENLANE_DAILY_BUDGET_MINOR`, `EVENLANE_TAB_DAILY_CAP_MINOR` | 500 CKB, 60 CKB | most the hub's nodes send per 24 hours, in all and per tab (`0` turns one off); people see what is left and pay in parts |
| `PAY_LIMIT_PER_HOUR` | `20` | payments an hour per client address (`0` turns it off) |
| `EVENLANE_PAYMENTS_FROZEN` | none | `1`: the hub sends no payments and the rebalancer pauses (while restoring nodes) |
| `EVENLANE_REBALANCE`, `EVENLANE_REBALANCE_EVERY_MS` | on, `600000` | `0` turns off moving funds back to the paying node; how often it checks |
| `EVENLANE_ALERT_WEBHOOK_URL` | none | https URL that receives operator alerts as JSON (`text` for Slack, `content` for Discord) |
| `EVENLANE_OPS_TOKEN` | none | bearer token (32+ characters) for `GET /api/ops/attention`, `GET /api/ops/trips` and `POST /api/ops/trips/:id/archive` |

**Own nodes.** In an own-nodes tab each member connects their node's pubkey (at create, at join, or later with `POST /api/trips/:id/members/me/fiber-node`). A member who is still owed cannot disconnect, and a hub-nodes tab refuses member nodes, so no share is left with nowhere to be paid.

## Payments that need a person

If the hub cannot resolve a payment for 30 minutes (the payer node is down, or it keeps reporting the payment in flight), it flags the payment, logs `NEEDS OPERATOR`, sends an alert to `EVENLANE_ALERT_WEBHOOK_URL` if set, lists it at `GET /api/ops/attention`, and the app tells both people not to pay that share another way. The share stays locked, because money may have moved. Check `get_payment` on the payer node for the payment hash, then record what it says:

```bash
DATABASE_PATH=./data/evenlane.sqlite npx tsx scripts/resolve-payment.ts <paymentId> succeeded
```

```bash
DATABASE_PATH=./data/evenlane.sqlite npx tsx scripts/resolve-payment.ts <paymentId> failed "payer node get_payment says Failed"
```

The script is in the container image too (`node --import tsx scripts/resolve-payment.ts …` from `/app`).

## Deploy

`Dockerfile` builds the web app in one stage and runs the hub in a second stage with production dependencies only. The container starts as root just long enough to give the database volume to the `node` user, then drops privileges; it refuses to run the hub as root if it cannot. `railway.json` uses that Dockerfile and checks `/api/health`. The hosted setup runs the image twice: the hub, and a `fiber-nodes` service (`EVENLANE_ROLE=nodes`) that runs both fnn v0.10.1 nodes under a small supervisor (`scripts/supervise-live.sh`) with RPC on the private network behind biscuit auth, so deploying the hub never restarts the nodes. The image checks the committed fnn binary against its sha256 before installing it. `EVENLANE_RUN_NODES=1` still runs everything in one container. The hub shuts down cleanly on `SIGTERM`: it stops taking requests, lets payments in progress record their result (up to 10 s), then closes the database.

## Layout

```
apps/web/              React + Vite UI
apps/hub/              Fastify API, SQLite event store, payment sweeper
packages/ledger/       money rules (pure)
packages/fiber-port/   FiberPort interface and the live fnn adapter (test fake under test/)
packages/shared/       types and zod request schemas
scripts/               node keys, node start, channel open, live demo payment, container entrypoint, resolve a stuck payment
docs/                  SPEC, pmf, demo notes
```

## What is real and what is simulated

See [SUBMISSION.md](SUBMISSION.md#what-is-fully-working-and-what-is-simplified). In short: the money rules, API, UI and the live Fiber payment path are real and tested on testnet. The demo runs both Fiber nodes on one machine, with the hub holding both nodes' RPC access and the operator binding members to nodes, and the public deployment runs those two nodes inside its container, so its payments are real testnet Fiber payments.

## License

MIT
