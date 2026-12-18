# Evenlane: hackathon submission

*Show Me the Use Case: Fiber Network Product Hackathon* (Nervos Community Catalyst, via CKBoost)

## Project summary

Evenlane is a group tab that settles over Fiber. One person pays the bill and adds the receipt. Evenlane splits it exactly to the shannon, shows everyone a netted "who owes whom", and each person pays their share with one tap. The payment goes straight from their Fiber node to the payer's node, and the payment hash is the receipt. Evenlane keeps the tab, never the money.

## Team

- Team name: *[fill in]*
- Members: *[fill in]*

## Target audience, market and product-market fit

Groups who settle up with each other again and again: flatmates, friends on a trip, clubs. Bill-splitting apps are a proven category with tens of millions of users, but they stop at "who owes what" and send people off to a bank or a local wallet to pay, which breaks across borders. Evenlane adds the missing settle step on a rail that works the same everywhere. Full write-up: [docs/pmf.md](docs/pmf.md).

**How people find it:** the share link. Every receipt has one payer and several people who owe, and the payer invites them all with `/j/<code>`. Every tab brings in two to five new users.

## Hosted product interface

- URL: https://evenlane-production.up.railway.app (mock mode, labelled MOCK; health at /api/health links the live testnet payment hash)
- Mode: **mock**, labelled in the UI with a MOCK badge, plus a footer link to the live testnet proof hash. The hosted app runs the same code. Live mode needs two Fiber nodes next to the hub, and there is no shared public Fiber service for this hackathon, so the live run is shown in the video and documented in [docs/demo-notes.md](docs/demo-notes.md).

## Video demonstration

- [docs/evenlane-demo.mp4](docs/evenlane-demo.mp4) (59 s). *[Add a YouTube/Drive link if CKBoost needs a URL.]*
- It shows Ada, Bao and Cho on three phones. Ada creates a tab and shares the link, the others join, and Ada adds a 10 CKB dinner. Bao pays 3.33333333 CKB over a real Fiber testnet channel and the hash appears in both views. A closing card shows `get_payment` on the payer node returning `Success` for the same hash.

## Technical breakdown and how Fiber is used

**Stack:** TypeScript, Node 22, Fastify, SQLite (`node:sqlite`), React + Vite. Fiber node: fnn v0.10.1 over JSON-RPC.

**Money rules** (`packages/ledger`, pure functions, 9 tests):
- All amounts are integer strings of minor units (shannons); no floats anywhere, including the browser.
- Equal split by largest remainder: sort member ids, divide, hand out the remainder one shannon at a time. Shares always add up to the receipt. 10 CKB / 3 = 3.33333334 + 3.33333333 + 3.33333333.
- Exact split with validation (members, no duplicates, must add up, payer included).
- The payer's own share is never an obligation. Pairwise netting is a read-only view over open obligations.

**Ledger storage** (`apps/hub`): an append-only event log (`TripCreated`, `MemberJoined`, `ReceiptAdded`, `ObligationsIssued`, `PaymentStarted`, `PaymentInvoiced`, `PaymentSettled`, `PaymentFailed`, …). Every write is one SQLite transaction that appends the events and updates the projection tables. A test wipes the projection, replays the log, and checks the result matches. A sweeper settles payments left pending after a crash.

**Fiber** (`packages/fiber-port`, the only module that talks to a node):
1. Pay checks for a `ChannelReady` channel between the two members' nodes (`list_channels`).
2. The **creditor's node** creates the invoice: `new_invoice` with the exact amount (hex u128), `currency: Fibt`, a 32-byte random `payment_preimage` we generate, `hash_algorithm: sha256`, and `final_expiry_delta` of 16 h.
3. The **debtor's node** checks the invoice before paying: `parse_invoice`, and the amount must equal the obligation's remainder, or the payment fails with `AMOUNT_MISMATCH`.
4. The debtor's node pays: `send_payment` with `max_fee_amount` 1 CKB and a 120 s timeout.
5. The hub polls `get_payment` until `Success`, then records `PaymentSettled` and marks the obligation paid. The payment hash, which equals sha256(preimage), is shown to both people as the receipt.

Mock mode implements the same interface with `mock_`-prefixed hashes, so the product works and is testable without a node.

**Tests:** `npm test` runs 17 tests (ledger, Fiber adapter mapping, HTTP flows, replay, pending payments and the sweeper) with no network access.

## What is fully working and what is mocked

Fully working:
- Create and join tabs (share link), equal and exact splits, the netted summary, paying a share, the payment history.
- **Live Fiber payments on CKB testnet.** Two fnn v0.10.1 nodes, a 2000 CKB channel (funding tx `0x0615a108…8925`), and two real payments of 333333333 shannons, hashes `0xb0681bab…df81` and `0x3129f676…31c6`, both `Success` on the payer node. Details: [docs/demo-notes.md](docs/demo-notes.md).

Simulated or simplified, stated plainly:
- **The hosted URL runs in mock mode.** Its payments are simulated and labelled MOCK.
- **Both Fiber nodes run on the demo machine, and the hub holds RPC access to both.** In the demo the hub can tell the payer's node to pay. That is a demo topology, not the product: in production each member's own node or wallet signs and the hub only asks.
- In the live demo only two members (Ada and Bao) have nodes. Cho's share stays open and paying it returns `MEMBER_NODE_UNBOUND`.
- No accounts: a member's access is a token stored on their device. Losing it means joining again.
- One trip uses one asset (testnet CKB). Shares are paid one receipt at a time, not as a single net payment.

## Future roadmap and go-to-market

Roadmap:
1. Pay a whole net balance in one Fiber payment.
2. Multi-hop routing through public Fiber nodes, so each member needs one channel, not one per friend.
3. Member-held keys: a browser or mobile Fiber node or wallet signs, and the hub never holds node credentials.
4. Stablecoin tabs (RUSD on Fiber) so amounts don't move with the CKB price.
5. Recurring tabs (rent, subscriptions) and an agent/MCP interface.

Go-to-market: start with crypto-native groups who already hold CKB (hackathon teams, DAO contributors, event travel), grow through the share link, and partner with Fiber wallets so "settle with Evenlane" is one tap from a wallet people already use.

## AI tooling allowance

*[Claim if applicable.]* This project was built with Claude Code.

## Repository

- Code: this repository. Build contract: [docs/SPEC.md](docs/SPEC.md). Run instructions: [README.md](README.md).
