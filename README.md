# Evenlane

**Split the bill. Settle each share over Fiber.**

Evenlane is a group tab. One person pays the merchant and adds the receipt. Evenlane splits it exactly (to the shannon, never with floating point), nets who owes whom, and each person pays their share straight to the payer over the [Fiber Network](https://github.com/nervosnetwork/fiber) on CKB. Evenlane keeps the tab, never the money. The payment hash is the receipt.

Built for *Show Me the Use Case: Fiber Network Product Hackathon* (CKB testnet).

- Hosted demo (mock mode): https://evenlane-production.up.railway.app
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

1. **Ledger** (`packages/ledger`): equal split by largest remainder, exact split validation, obligations toward the payer, pairwise netting as a view, settlement. Pure functions; all amounts are integer strings of minor units.
2. **Hub** (`apps/hub`): HTTP API over an append-only event log. Every write is one SQLite transaction that appends events and updates the projection; a test rebuilds the projection from events and checks it matches.
3. **FiberPort** (`packages/fiber-port`): the only Fiber boundary. `FIBER_MODE=mock` simulates payments (hashes prefixed `mock_`); `FIBER_MODE=live` drives two fnn v0.10.1 nodes over JSON-RPC. Pay = `new_invoice` on the creditor's node → `parse_invoice` amount check on the debtor's node → `send_payment` → poll `get_payment` until `Success`.
4. **Web** (`apps/web`): one-column, phone-first UI. Create a tab, share the `/j/<code>` link, add receipts, see the netted summary, tap Pay, watch the invoice → hash → settled.

## Run it (mock mode, no node needed)

Node 22.13+.

```bash
npm install
```

```bash
npm test
```

```bash
npm run build && npm start
```

Open http://127.0.0.1:8787. For UI development run `npm run dev:hub` and `npm run dev:web` (Vite on :5173 proxies `/api`).

## Run it live on Fiber testnet

1. Build or download `fnn` v0.10.1 ([releases](https://github.com/nervosnetwork/fiber/releases)).
2. Create two node folders with keys and testnet config, and print their funding addresses:
   ```bash
   npx tsx scripts/gen-node-keys.ts
   ```
3. Fund both addresses from the [Nervos Pudge faucet](https://faucet.nervos.org), then check:
   ```bash
   npx tsx scripts/balances.ts
   ```
4. Start both nodes (`FNN` = path to the binary):
   ```bash
   FIBER_SECRET_KEY_PASSWORD=change-me FNN=/path/to/fnn ./scripts/start-nodes.sh
   ```
5. Open a direct 2000 CKB channel from node a (payer) to node b (payee). Take node b's multiaddr from the "Started listening" line in `nodes/b/fnn.log`:
   ```bash
   EVENLANE_PAYEE_MULTIADDR=/ip4/127.0.0.1/tcp/8119/p2p/<id> npx tsx scripts/open-demo-channel.ts
   ```
6. Start the hub live:
   ```bash
   FIBER_MODE=live EVENLANE_MEMBER_NODE_MAP_FILE=./data/node-map.txt npm start
   ```
7. Run the end-to-end payment (creates Ada, Bao and Cho, binds Ada to node b and Bao to node a, adds a 10 CKB dinner, and Bao pays 3.33333333 CKB):
   ```bash
   FIBER_LIVE=1 npx tsx scripts/demo-payment.ts
   ```

## Layout

```
apps/web/              React + Vite UI
apps/hub/              Fastify API, SQLite event store, payment sweeper
packages/ledger/       money rules (pure)
packages/fiber-port/   FiberPort interface, mock and live adapters
packages/shared/       types and zod request schemas
scripts/               node keys, node start, channel open, live demo payment
docs/                  SPEC, pmf, demo notes
```

## What is real and what is simulated

See [SUBMISSION.md](SUBMISSION.md#what-is-fully-working-and-what-is-mocked). In short: the money rules, API, UI and the live Fiber payment path are real and tested on testnet. The demo runs both Fiber nodes on one machine, with the hub holding both nodes' RPC access, and the public deployment runs in mock mode.

## License

MIT
