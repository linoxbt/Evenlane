# Evenlane: hackathon submission

*Show Me the Use Case: Fiber Network Product Hackathon* (Nervos Community Catalyst, via CKBoost)

## Project summary

Evenlane is a group tab that settles over Fiber. One person pays the bill and adds the receipt. Evenlane splits it exactly to the shannon, shows everyone a netted "who owes whom", and each person pays their share with one tap. Each share is a real Fiber payment over a CKB payment channel, and both people see the same payment hash. Evenlane never pools money. (On the hosted demo the hub drives two shared testnet nodes; see below.)

## Team

CKBoost form answers, one per field, are drafted in [docs/ckboost-answers.md](docs/ckboost-answers.md).

- Team name: *[fill in]*
- Members: *[fill in]*

## Target audience, market and product-market fit

Groups who settle up with each other again and again: flatmates, friends on a trip, clubs. Bill-splitting apps are a proven category with tens of millions of users, but they stop at "who owes what" and send people off to a bank or a local wallet to pay, which breaks across borders. Evenlane adds the missing settle step on a rail that works the same everywhere. Full write-up: [docs/pmf.md](docs/pmf.md).

**How people find it:** the share link. Every receipt has one payer and several people who owe, and the payer invites them all with `/j/<code>`. Every tab brings in two to five new users.

## Hosted product interface

- URL: https://evenlane.netlify.app (frontend on Netlify; API and both Fiber nodes on Railway at https://evenlane-production.up.railway.app) (**live**: real Fiber payments on CKB testnet, badge `LIVE · testnet`)
- Mode: **live**. Each tab chooses how it settles when it is started:
  - **Hub nodes (no setup):** the two demo fnn v0.10.1 nodes (payer and payee, with their open 2000 CKB testnet channel) run in their own Railway service. Each tab's organizer is paid on the payee node and every guest pays from the payer node, so any visitor can start a tab, invite friends and settle a share as a real Fiber payment. First hosted payment: `0xebee1f9ec93501470917bed77236fc4cdbb6482221bb7e5522be19d3eebc0ab5` (1 CKB, `succeeded` in 2.1 s).
  - **Own nodes (non-custodial):** everyone is paid on and pays from their own Fiber node; the hub only checks invoices and payment secrets.

## Video demonstration

- [docs/evenlane-demo.mp4](docs/evenlane-demo.mp4) (3 min 28 s, 1080p, narrated). *[Add a YouTube/Drive link if CKBoost needs a URL.]*
- A narrated motion walkthrough recorded against the live app at https://evenlane.netlify.app. Ada starts a tab, Bao and Cho join from the invite link, Ada adds a 10 CKB dinner split three ways, Bao adds a 3 CKB taxi shared with Ada, the debts cancel out, and Bao pays the remaining 1.83333333 CKB as a real Fiber payment on CKB testnet (hash `0x9e43b766f05370606ceaf62935737b2a2772fa2d27a59d1e1844e15a8ba63f92`). It then covers what happens under the hood (`new_invoice`, `parse_invoice`, `send_payment`, `get_payment`), the public proof page, connecting your own Fiber node, the payment-safety rules, and why Fiber fits.
- Narration: the open-source Kokoro-82M text-to-speech model, voice `af_heart`. Music: "Wallpaper" by Kevin MacLeod (CC BY 4.0). Sound effects: Kenney and OpenGameArt CC0 packs. Full credits: [docs/video-credits.md](docs/video-credits.md).

## Technical breakdown and how Fiber is used

**Stack:** TypeScript, Node 22, Fastify, SQLite (`node:sqlite`), React + Vite. Fiber node: fnn v0.10.1 over JSON-RPC.

**Money rules** (`packages/ledger`, pure functions, 11 tests):
- All amounts are integer strings of minor units (shannons); no floats anywhere, including the browser.
- Equal split by largest remainder: sort member ids, divide, hand out the remainder one shannon at a time. Shares always add up to the receipt. 10 CKB / 3 = 3.33333334 + 3.33333333 + 3.33333333.
- Exact split with validation (members, no duplicates, must add up, payer included).
- Equal split among a chosen subset ("who shares this?"), for a taxi only two people took.
- The payer's own share is never an obligation.
- **Automatic offsets:** when Ada owes Bao and Bao owes Ada, the smaller amount cancels against the larger as soon as the second receipt is added, so the Pay button charges exactly what the netted summary shows. Shares with a payment in progress are left alone.

**Ledger storage** (`apps/hub`): an append-only event log (`TripCreated`, `MemberJoined`, `ReceiptAdded`, `ObligationsIssued`, `PaymentStarted`, `PaymentInvoiced`, `PaymentSettled`, `PaymentFailed`, …). Every write is one SQLite transaction that appends the events and updates the projection tables. A test wipes the projection, replays the log, and checks the result matches. Recording the node's answer about a payment twice changes nothing, and a database rule allows only one pending payment per share. A background sweeper finishes payments left pending after a crash or a dropped connection.

**Fiber** (`packages/fiber-port`, the only module that talks to a node):
1. Pay checks for a `ChannelReady` channel between the two members' nodes (`list_channels`).
2. The **creditor's node** creates the invoice: `new_invoice` with the amount being paid (hex u128; all that is left on the share, or part of it), `currency: Fibt`, `hash_algorithm: sha256`, a generic description (`evenlane share <id>`, so the public invoice names no receipt or person), and `final_expiry_delta` of 16 h. The node makes the payment secret; the hub never sees it before payment.
3. The **debtor's node** checks the invoice before paying: `parse_invoice`, and the amount must equal the amount being paid, or the payment fails with `AMOUNT_MISMATCH`.
4. The debtor's node pays: `send_payment` with `max_fee_amount` 1 CKB and a 120 s timeout. The hub refuses any single payment above a configurable cap (default 1000 CKB).
5. The hub polls `get_payment` until `Success`, then records `PaymentSettled`, stores the secret the payer node learned (only if it hashes to the payment hash) and settles that much of the share.

**Safe retries.** If `send_payment` times out or the connection drops, the hub does not know whether money moved, so the payment stays *pending* and the hub keeps asking `get_payment`. A payment is always checked on the node that sent it (recorded with the payment), and is only marked failed when that same node confirms nothing was sent. That conclusion is re-checked for a day, and a late success is still recorded. A second tap on Pay while one is pending is refused, Pay charges only the amount the person confirmed, and a payment unresolved for 30 minutes (including one the node keeps reporting in flight) is flagged, alerted (log plus an optional Slack/Discord-compatible webhook, and `GET /api/ops/attention`) and resolved by the operator (`scripts/resolve-payment.ts`) instead of being guessed. The app warns both people not to pay that share another way. The payment hash and a public proof page are shown to both people.

There is no simulated payment mode in the product: the hub only starts with two Fiber node RPC addresses. The automated tests use an in-memory fake of the same interface, kept under `packages/fiber-port/test/`.

**Tests:** `pnpm verify` runs the type check, 112 tests (99 for the app, 13 for the Slack alerts app), the build, lint and an audit, and records every test in `docs/test-results.md` (CI runs it on every push) with no network access: the money rules and offsets, the live Fiber adapter against a stubbed node (invoice fields, timeouts, rejected payments, error text never leaking node URLs), HTTP flows, replay, concurrent and retried payments, the sweeper, rate limits and security headers.

**Hardening:** security headers and a strict Content Security Policy, per-IP rate limits (tighter on create, join and pay; counted per client address as reported by the proxy, e.g. Railway's `X-Real-IP`, so forged headers are ignored), input caps (u128 amounts, 50 members, 500 receipts per tab), unprivileged container user, clean shutdown on `SIGTERM`.

## What is fully working and what is simplified

Fully working:
- Create and join tabs (share link or code), equal splits (all or some members) and exact splits, automatic offsets, the netted summary, paying a share in full or in parts (Settle up walks through every share you owe), the payment history, leaving a tab once your shares are settled.
- **Live Fiber payments on CKB testnet.** Two fnn v0.10.1 nodes, a 2000 CKB channel (funding tx `0x0615a108…8925`), and four real payments, all `Success` on the payer node: three of 333333333 shannons (`0xb0681bab…df81`, `0x3129f676…31c6`, `0xe8299a3c…b9a1`) and one of 183333333 shannons after an automatic offset (`0xe91eac45…a912`, the one in the video). Details: [docs/demo-notes.md](docs/demo-notes.md).
- **Own-node tabs (no custody).** A tab can be started so that everyone uses their own Fiber node. Each member connects their node's key (at create, at join or later). The person owed posts an invoice their node signed, for all that is left or part of it; the other person pays it from their own node; and either side submits the payment secret, which the hub checks against the payment hash. Evenlane never holds that money, and anyone can owe anyone. A member who is still owed cannot disconnect, so no share is left with nowhere to be paid. Node-to-node payment was tested live on testnet between two independent nodes (`0x0f3ca218…6db3`).
- **Payment proof.** The payee's node creates each payment's secret, and `/proof/<hash>` lets anyone check in their browser that the secret hashes to the payment hash.
- **Operations.** The two shared Fiber nodes run in their own Railway service, so deploying the app doesn't restart them; their RPC is reachable only on the private network and requires a signed token. Channel state is backed up on every node start, a restore guard stops a node from starting on stale state, payments can be paused, and the channel rebalances itself back toward the paying node.

Simulated or simplified, stated plainly:
- **Hub-node tabs use two shared demo nodes.** Guests all pay from one node and organizers are all paid on the other, so in those tabs the hub holds the money (custodial) and a guest splits receipts with the organizer only (`GUEST_TO_GUEST` otherwise). Own-node tabs have neither limit.
- **Spending limits on the public demo,** so one visitor can't empty the shared channel: 20 CKB per payment, 60 CKB per tab per day, 500 CKB across the hub per day, and 20 payments per hour per client address. The pay screen shows what can be sent now, and a larger share is paid in parts.
- **The hub holds RPC access to both shared nodes** (in their own service, behind a signed token), so in hub-node tabs it can tell the payer's node to pay. Own-node tabs remove that.
- **Running your own node is manual today.** The app shows the exact `new_invoice` and `send_payment` calls to run on your node and where to paste the payment secret; there is no browser wallet yet, and payer and payee need a channel route between them.
- No accounts: a member's access is a token stored on their device. Losing it means joining again.
- One trip uses one asset (testnet CKB). After offsets, each remaining share is paid on its own, not as a single net payment per person.
- One hub process with one SQLite file. Fine for a demo; a larger deployment would need a shared database.

## Future roadmap and go-to-market

Roadmap:
1. Pay a whole net balance in one Fiber payment.
2. Multi-hop routing through public Fiber nodes, so each member needs one channel, not one per friend.
3. A browser or mobile Fiber wallet, so node-to-node mode needs no command line and becomes the default.
4. Stablecoin tabs (RUSD on Fiber) so amounts don't move with the CKB price.
5. Recurring tabs (rent, subscriptions) and an agent/MCP interface.

Go-to-market: start with crypto-native groups who already hold CKB (hackathon teams, DAO contributors, event travel), grow through the share link, and partner with Fiber wallets so "settle with Evenlane" is one tap from a wallet people already use.

## AI tooling allowance

*[Claim if applicable.]* This project was built with Claude Code.

## Repository

- Code: this repository. Build contract: [docs/SPEC.md](docs/SPEC.md). Run instructions: [README.md](README.md).
