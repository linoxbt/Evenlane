# Evenlane

> **Status (December 2026): this is the build contract the first version was written against, kept for the record. The code has moved on, and where they differ the code and the README are right:**
> - There is no mock mode. The hub refuses to start without two real Fiber nodes; tests use an in-memory fake. `liveProofHash`, `FIBER_MODE=mock` and the MOCK badge are gone.
> - The payee's Fiber node makes each payment secret (`new_invoice` without `payment_preimage`); the hub never chooses it. The secret the payer node learns is stored only if it hashes to the payment hash, and `/proof/<hash>` checks it in the browser.
> - Each tab settles either over the hub's two nodes or with everyone on their own node (non-custodial: the hub only checks invoices and secrets).
> - A share can be paid in parts.
> - Stuck payments raise operator alerts (log, optional webhook, `GET /api/ops/attention`).


Fiber build spec. Shared tab, deterministic splits, settlement over Fiber.

Hand this file to a coding agent. It is the contract. Do not treat the Kit+ty repo as the thing to port. Take the money rules. Build a new product on Fiber. Canonical name: Evenlane.

Sources checked 18 Dec 2026: nervosnetwork/fiber RPC README at tag v0.10.1; docs/public-nodes.md on develop; npm @fiber-pay/sdk@0.3.3; npm @ckb-ccc/core@1.25.0; the hackathon announcement on talk.nervos.org (thread 11371). Fiber RPC is unstable. If a live node rejects a field, follow the closing rule at the end of this file; do not invent a third shape.

## Changes from the PDF version (rev 2)

- §11.5 `final_expiry_delta` for 16 hours is `0x36ee800`. The PDF had `0x36ee80`, which is 1 hour and below the node's minimum.
- §12 200 CKB is `0x4a817c800`. The PDF had `0x2e90edd000`, which is 2000 CKB.
- §11.5 currency: `Fibb` is mainnet, `Fibt` testnet, `Fibd` devnet (v0.10.1 RPC README). The PDF said `Fibd` was mainnet.
- §10 one mock format: `paymentHash = "mock_" + ulid`, `invoiceAddress = "mockinv_" + ulid`. The PDF had three different formats.
- §8 `MemberJoined` carries the full member (including `tokenHash`, `fiberPubkey`). New event `MemberPubkeySet`. Without these, replay cannot rebuild members and the replay test fails.
- §11.4 / §11.8 status mapping matches v0.10.1: channel `state` is a tagged object (`state_name`), payment statuses are `Created | Inflight | Success | Failed`, fee field is `fee`.
- §2 / §20 the demo story and demo script now match: three members, 10 CKB, Bao pays 333333333 shannons live.
- §3 / §21 / §22 submission deliverables added: hosted interface, video, SUBMISSION.md. The hosted page may run in labelled mock mode; the video and docs/demo-notes.md carry the live proof.
- §2 custody wording made honest for the demo topology.
- MCP server removed from scope. It does not score in this hackathon.
- §5 build order gains Step 0 (start Fiber nodes immediately, in parallel) and time boxes.

## 1. Names

Use Evenlane in code, UI, package names, and the repo. The other two are alternates only. Do not ship all three.

- Evenlane (canonical). A lane that keeps a group even. Neutral, product-like, not a meme of the original kitty.
- Fairpot. Emphasizes the shared pot. Weaker if the demo is about settlement, not the pot.
- Tabrail. Emphasizes the running tab and the rail it settles on. Harder to say.

Package scope: `@evenlane/*`. Repo folder name: `evenlane`. Product string in the UI: Evenlane. Do not use Kit+ty, kitty, RGB, or Lightning in user-facing copy. Fiber and CKB are fine in the settlement screen and the writeup.

## 2. What this product is

Evenlane is a group tab for people who already trust each other enough to split a bill: a trip, a flat, a dinner. One person pays the merchant. Everyone else owes that person a deterministic share. Settlement is a Fiber payment from the debtor's node to the creditor's node, not a balance the app holds.

The app stores the tab (who owes whom, and why) and asks the debtor's Fiber node to pay an invoice created by the creditor's Fiber node. The proof a judge can check is a real testnet payment hash, shown in the video and recorded in docs/demo-notes.md.

**Custody, stated honestly.** Evenlane never holds a pooled balance and never moves money between members itself. In the hackathon demo the hub holds RPC credentials for both demo nodes so one machine can drive the whole flow; that is a demo topology, and the writeup must say so. In the product, each member's own node (or wallet) signs their own payment and the hub only asks. Do not claim more than this in any copy.

### User story the demo must show

- Ada creates a trip, asset = testnet CKB, and shares a join link (`/j/<joinCode>`).
- Bao and Cho join. Three members.
- Ada adds a receipt: she paid 10 CKB for dinner, split equally.
- The tab shows Bao owes Ada 3.33333333 CKB and Cho owes Ada 3.33333333 CKB. Ada's own share (3.33333334) is not an obligation. Amounts sum exactly to the receipt. No floating point.
- Bao pays. The UI shows a Fiber invoice, then a payment hash, then the obligation marked paid.
- In `FIBER_MODE=live` that hash is from a real fnn testnet payment. In mock it is prefixed `mock_`.
- Cho has no node in the demo. Cho's obligation stays open; in live mode Cho's Pay returns `MEMBER_NODE_UNBOUND` with a clear message. That is honest and fine.

### What this product is not

- Not a Fiber node, not a channel explorer, not a router, not an LSP, not a wallet.
- Not a port of marco-pedron/kit-ty. Do not copy that repo, its RGB contracts, or its Lightning code.
- Not custodial. Do not pool member funds inside the hub.
- Not multi-asset inside one trip. One trip, one asset.
- Not per-item splitting in v1. One payer per receipt. Split modes: equal, or exact shares.
- Not an MCP server or agent tool in this build.

## 3. Hackathon constraints (do not violate)

Target: "Show Me the Use Case: Fiber Network Product Hackathon" (Nervos Community Catalyst, via CKBoost). Submissions close **Friday 18 December 2026, 23:59 UTC. No extensions.** Pool $20,000 (1st 6,500; 2nd 4,000; 3rd 3,000; 4th 2,000; 5th 1,000; five commendations at 500; best team 1,000).

Judging criteria (unweighted): functional completeness; user flow and experience; relevance to Fiber Network and CKB; technical soundness; user friendliness; market viability; documentation quality; practical usefulness; potential for further development.

Rules that bind this build:

- Only new projects are eligible. Do not submit the Kit+ty repo with a Fiber sticker.
- Must be a viable user-facing product. Infrastructure-only submissions are not eligible.
- Functional demos are required; written proposals alone do not qualify.
- Submissions must say what is fully working and what is mocked or simulated.
- A publicly hosted product interface plus a video demonstration is sufficient. The video must show the Fiber-connected functionality that the hosted interface may not expose.
- There is no shared public LSP. We run our own fnn nodes.
- Code must be available to judges (public repo is simplest).

Required deliverables (all must exist before submitting on CKBoost):

1. Hosted product interface (public URL). See §17a.
2. Video demonstration showing a real testnet Fiber payment. See §20.
3. `SUBMISSION.md` in the repo covering every CKBoost field. See §21.
4. `docs/pmf.md`: user, market, acquisition, why Fiber. See §21.
5. `docs/demo-notes.md`: fnn version, funding tx hashes, channel id, live payment hash, any RPC field that differed from this spec.

Build the demo path first (§5). Do not start with browser WASM, passkeys, MCP, or multi-hop.

## 4. Repo layout

```
evenlane/
  apps/web/                 React + Vite. Talks only to the hub.
  apps/hub/                 Fastify HTTP. Ledger + FiberPort. Port 8787.
                            In production also serves apps/web/dist.
  packages/ledger/          Pure functions. No I/O. The money rules.
  packages/fiber-port/      FiberPort interface, mock adapter, live adapter.
  packages/shared/          Zod schemas shared by hub and web.
  scripts/open-demo-channel.ts
  scripts/demo-payment.ts
  docs/SPEC.md              This file.
  docs/pmf.md
  docs/demo-notes.md
  SUBMISSION.md
  data/evenlane.sqlite      Created at boot. Gitignored.
  docker-compose.yml
  .env.example
```

TypeScript throughout. Node 22. ESM. Tests with node:test. No monorepo tool is required; npm workspaces are enough. The hub imports `@evenlane/ledger` and `@evenlane/fiber-port`. The web app does not import the Fiber SDK.

## 5. Build order (do this sequence)

It is a one-day build. Time boxes are hard stops; if one is blown, cut polish, not the live payment.

- **Step 0 (start immediately, runs in parallel with Steps 1–2).** Get fnn binaries or image, start two nodes against testnet, fund both from the faucet, wait for sync. This is slow and outside our control; start it first.
- **Step 1 (≤1.5 h).** `packages/ledger` with the split, netting, and replay tests in §19. No Fiber yet.
- **Step 2 (≤3 h).** Hub + SQLite + mock FiberPort. Web UI: create trip, join, add receipt, see obligations, pay (mock hash).
- **Step 3 (≤1.5 h, once nodes are funded).** `scripts/open-demo-channel.ts` opens one direct testnet channel from the payer node to the payee node.
- **Step 4 (≤1.5 h).** `FIBER_MODE=live`. Bao pays Ada. UI shows the real payment hash. Record the video.
- **Step 5 (≤1 h).** Deploy the hosted interface (§17a).
- **Step 6 (≤1.5 h).** `SUBMISSION.md`, `docs/pmf.md`, `docs/demo-notes.md`, empty states, mobile layout. Submit on CKBoost with at least 1 hour to spare.

If time runs out after Step 4: deploy (Step 5) and write the docs (Step 6) anyway, in minimal form. A submission without a hosted URL, video, and writeup does not qualify.

## 6. Domain model

All money fields are decimal integer strings of minor units. No floats. No hex in the product API. Hex exists only inside the Fiber adapter.

```ts
type Minor = string; // "100000000" means 1.00000000 CKB. Never "1.0".

type Asset =
  | { kind: "ckb"; displayDecimals: 8; network: "testnet" | "mainnet" }
  | { kind: "udt"; displayDecimals: number; name: string;
      script: { codeHash: string; hashType: "type" | "data" | "data1"; args: string } };

type Trip = {
  id: string;           // ulid
  name: string;
  asset: Asset;
  joinCode: string;     // 10 chars Crockford base32 from crypto.randomBytes (50 bits).
                        // Stored in plain: it is the invite, shown to members.
  createdAt: string;    // ISO-8601 UTC
};

type Member = {
  id: string;                 // ulid
  tripId: string;
  displayName: string;
  fiberPubkey: string | null; // compressed secp256k1 hex, NO 0x prefix
  tokenHash: string;          // sha256 hex of the member session token
  joinedAt: string;
};

type Receipt = {
  id: string;
  tripId: string;
  paidByMemberId: string;
  totalMinor: Minor;
  memo: string;
  splitMode: "equal" | "exact";
  // exact only: shares must sum to totalMinor and reference current members
  shares?: { memberId: string; amountMinor: Minor }[];
  createdAt: string;
};

type Obligation = {
  id: string;
  tripId: string;
  receiptId: string;
  fromMemberId: string; // debtor
  toMemberId: string;   // creditor (the receipt payer)
  amountMinor: Minor;
  settledMinor: Minor;  // starts "0"
  status: "open" | "paid";
  createdAt: string;
};

type Payment = {
  id: string;
  tripId: string;
  obligationId: string;
  amountMinor: Minor;
  invoiceAddress: string | null; // live: Fiber invoice string; mock: "mockinv_<ulid>"
  paymentHash: string | null;    // live: "0x" + 64 hex; mock: "mock_<ulid>"
  status: "pending" | "succeeded" | "failed";
  feeMinor: Minor | null;
  error: string | null;
  createdAt: string;
};
```

A member's own share of a receipt they paid is not an obligation. They already paid the merchant. Obligations are only from the other members toward the payer. Zero-amount obligations are not issued.

## 7. Money math (implement exactly)

### 7.1 Equal split, largest remainder

Sort member ids lexicographically (byte order, UTF-8). Divide the total. Give the remainder, one minor unit at a time, to the first members in that sorted order. The payer is included in the split, then their own share is dropped when issuing obligations. The split covers all members of the trip at the time the receipt is added.

```ts
export function splitEqual(total: bigint, memberIds: string[]): Map<string, bigint> {
  if (memberIds.length === 0) throw new Error("NO_MEMBERS");
  if (total < 0n) throw new Error("NEGATIVE_TOTAL");
  const ids = [...new Set(memberIds)].sort();
  const n = BigInt(ids.length);
  const base = total / n;
  let rem = total % n;
  const out = new Map<string, bigint>();
  for (const id of ids) {
    const share = base + (rem > 0n ? 1n : 0n);
    if (rem > 0n) rem -= 1n;
    out.set(id, share);
  }
  let sum = 0n;
  for (const v of out.values()) sum += v;
  if (sum !== total) throw new Error("SPLIT_INVARIANT");
  return out;
}
```

Note: `.sort()` with no comparator compares UTF-16 code units. Ids are ulids (ASCII), so this equals byte order. Do not use `localeCompare`.

### 7.2 Worked example (hard-code this test)

Receipt total = 10 CKB = 1000000000 shannons. Members Ada, Bao, Cho. Sort order is Ada, Bao, Cho (names are not ids; use these ids in the test so sort order is fixed).

```
ids sorted:  m_ada, m_bao, m_cho
total:       1000000000
base:        333333333
remainder:   1
shares:      m_ada 333333334
             m_bao 333333333
             m_cho 333333333
sum:         1000000000

payer m_ada. Drop ada's own share.
obligations:
  m_bao -> m_ada   333333333
  m_cho -> m_ada   333333333
```

Second receipt, so netting has something to do. Bao paid 3 CKB = 300000000. Equal split:

```
shares: m_ada 100000000, m_bao 100000000, m_cho 100000000
payer m_bao. Obligations:
  m_ada -> m_bao  100000000
  m_cho -> m_bao  100000000
```

### 7.3 Pairwise netting

Netting is a view, not a rewrite. Never delete issued obligations. A net edge is the sum of open remainders (`amountMinor - settledMinor`) in one direction minus the other.

```ts
type NetEdge = {
  debtorId: string;
  creditorId: string;
  amountMinor: bigint;
  obligationIds: string[]; // oldest first, the ones this edge will consume
};

// For each unordered pair, let A->B be the sum of open remainders from A to B.
// If A->B > B->A, emit one edge debtor=A creditor=B amount=(A->B - B->A).
// obligationIds: walk obligations that point the same way as the edge,
// oldest createdAt first (tie-break by id), and take ids until their
// remainders cover amount.
// Ties (equal sums) emit nothing.
```

After both receipts above, open remainders are:

```
bao -> ada  333333333
cho -> ada  333333333
ada -> bao  100000000
cho -> bao  100000000

Net:
  bao owes ada  233333333     (333333333 - 100000000)
  cho owes ada  333333333
  cho owes bao  100000000
Ada does not owe Bao.
```

### 7.4 Paying

The v1 Pay button pays one obligation, not a net edge. Show the net figure on the summary so people see the simplified tab. The pay action targets a single open obligation id. That is easier to prove on Fiber (one invoice, one hash). Paying net edges is a roadmap item; say so in pmf.md.

No partial payments in v1. The amount paid is always the obligation's full remaining amount (`amountMinor - settledMinor`). If the invoice amount (§11.6) differs, fail with `AMOUNT_MISMATCH`.

When a payment succeeds for amount A on obligation O: `settledMinor` becomes `settledMinor + A`; if `settledMinor == amountMinor`, status = paid.

Only one pending payment per obligation at a time. A second Pay while one is pending returns 409 `PAYMENT_PENDING`.

### 7.5 Exact split

Caller sends shares. Reject unless every share member is in the trip, every member appears at most once, amounts are >= 0, and the sum equals `totalMinor`. The payer must appear in the list (their share may be 0); reject a share list that omits the payer. The payer's own share is dropped the same way. Members not listed owe nothing for this receipt.

## 8. Ledger events

Append-only. The projection tables are a cache. Tests rebuild the projection by replaying events and assert it matches.

```ts
type LedgerEvent =
  | { type: "TripCreated"; trip: Trip }
  | { type: "MemberJoined"; member: Member }                     // full member incl. tokenHash, fiberPubkey
  | { type: "MemberPubkeySet"; memberId: string; fiberPubkey: string }
  | { type: "ReceiptAdded"; receipt: Receipt }
  | { type: "ObligationsIssued"; receiptId: string; obligations: Obligation[] }
  | { type: "PaymentStarted"; payment: Payment }
  | { type: "PaymentInvoiced"; paymentId: string; invoiceAddress: string; paymentHash: string }
  | { type: "PaymentSettled"; paymentId: string; paymentHash: string; feeMinor: Minor }
  | { type: "PaymentFailed"; paymentId: string; error: string };

// One SQLite transaction:
//   INSERT event
//   UPDATE projection
// PaymentSettled also updates the obligation's settledMinor/status in the projection.
// If the process crashes mid-payment, PaymentStarted exists and status stays pending.
// A sweeper runs at boot and every 10s: for each pending payment with a paymentHash,
// call getPayment and write PaymentSettled or PaymentFailed. A pending payment with no
// paymentHash older than 5 minutes is marked PaymentFailed("ABANDONED").
```

The trip creator is written as `TripCreated` followed by `MemberJoined`.

Corrections are new receipts, never edits. A bad receipt is reversed by a receipt with a memo like "void dinner" whose payer and amounts unwind the mistake. Do not add an edit endpoint.

## 9. FiberPort (the only Fiber boundary)

`packages/fiber-port` exports this interface. The hub depends on the interface. Mock and live are selected by `FIBER_MODE`. Default is mock.

```ts
export type FiberPayResult = {
  paymentHash: string;
  status: "pending" | "succeeded" | "failed";
  feeMinor: string | null;
  error: string | null;
};

export interface FiberPort {
  mode: "mock" | "live";

  // Creditor node creates an invoice for amountMinor of the trip asset.
  createInvoice(input: {
    creditorMemberId: string;
    amountMinor: string;
    memo: string;
    asset: Asset;
  }): Promise<{ invoiceAddress: string; paymentHash: string }>;

  // Debtor node checks then pays that invoice. Returns once the node accepts
  // the send. Status may still be pending.
  payInvoice(input: {
    debtorMemberId: string;
    invoiceAddress: string;
    amountMinor: string;
    asset: Asset;
  }): Promise<FiberPayResult>;

  // Poll. Succeeded only when the node says the payment succeeded.
  getPayment(input: { debtorMemberId: string; paymentHash: string }): Promise<FiberPayResult>;
}
```

In live mode the two demo members are bound to two RPC URLs in env (§16). Any other member id returns 409 `MEMBER_NODE_UNBOUND`. Do not silently fall back to mock.

## 10. Mock adapter

In-memory map of paymentHash to result.

- `createInvoice` returns `invoiceAddress = "mockinv_" + ulid` and `paymentHash = "mock_" + ulid` (same ulid). Status is not stored yet.
- `payInvoice` stores status succeeded immediately with `feeMinor "0"`.
- `getPayment` returns that record, or failed `UNKNOWN_PAYMENT`.

The UI must label mock payments as mock (badge next to the hash). The hosted deployment may run on mock only if it is labelled and links the live proof (§17a).

## 11. Live adapter and JSON-RPC

Prefer `@fiber-pay/sdk@0.3.3` `FiberRpcClient`. It sends `Authorization: Bearer <biscuit>` and exposes `nodeInfo()`. If a method you need is not on the client, POST JSON-RPC yourself. Do not block the build on guessing SDK method names.

```ts
import { FiberRpcClient } from "@fiber-pay/sdk";

const node = new FiberRpcClient({
  url: process.env.EVENLANE_PAYEE_RPC_URL!,
  biscuitToken: process.env.EVENLANE_PAYEE_BISCUIT,
});
const info = await node.nodeInfo();
```

Raw request shape. `params` is an array of one object. This is the mistake that wastes an hour.

```
POST {rpcUrl}
Content-Type: application/json
Authorization: Bearer {biscuit}     # omit the header if the node has no auth

{ "id": 1, "jsonrpc": "2.0", "method": "node_info", "params": [] }
```

Methods that take arguments use `params: [ { ... } ]`, not `params: { ... }`.

### 11.1 node_info

No params. Read `pubkey` (compressed hex, no 0x), `chain_hash`, `version`, `udt_cfg_infos`, `open_channel_auto_accept_min_ckb_funding_amount` (hex string). Call this on both demo nodes at boot in live mode and log the pubkeys. Persist nothing from it except into the log line the demo script prints. Record `version` in docs/demo-notes.md.

### 11.2 connect_peer

```json
{
  "id": 1, "jsonrpc": "2.0", "method": "connect_peer",
  "params": [{ "address": "/ip4/127.0.0.1/tcp/8119/p2p/<peer-multiaddr-id>", "save": true }]
}
```

v0.10.1: either `address` or `pubkey` is required. `pubkey` is the Fiber node identity. There is no `peer_id` field. Do not send `peer_id`.

### 11.3 open_channel

Peer must already be connected. `funding_amount` is a 0x hex u128. For a CKB channel omit `funding_udt_type_script`. `public` defaults to true. Returns `temporary_channel_id`. Open from the **payer** node (fnn-a) to the **payee** node (fnn-b) so the payer has outbound liquidity.

```json
{
  "id": 1, "jsonrpc": "2.0", "method": "open_channel",
  "params": [{
    "pubkey": "<payee node pubkey>",
    "funding_amount": "0x2e90edd000",
    "public": true
  }]
}
```

`0x2e90edd000` = 200000000000 shannons = 2000 CKB. `0x174876e800` = 1000 CKB. Do not use `0xE8D4A51000` (that is 10000 CKB).

Confirm the peer will accept. If its `open_channel_auto_accept_min_ckb_funding_amount` is above your funding, call `accept_channel` on the peer with `{ temporary_channel_id, funding_amount }` (`"0x0"` is allowed if the peer adds no funds). `accept_channel` returns `channel_id`, which differs from the temporary id.

### 11.4 list_channels

```json
{ "id": 1, "jsonrpc": "2.0", "method": "list_channels", "params": [{ "pubkey": "<counterparty pubkey>" }] }
```

Poll every 5s until ready, timeout 180s (on-chain funding may need longer; the script may be re-run). `state` is a tagged object in v0.10.1, e.g. `{ "state_name": "ChannelReady", "state_flags": ... }`. Normalize: take `state.state_name` if `state` is an object, else `state` itself; lowercase it and strip `_`; ready when it equals `channelready`. Pending names: `NegotiatingFunding`, `CollaboratingFundingTx`, `SigningCommitment`, `AwaitingTxSignatures`, `AwaitingChannelReady`. `only_pending: true` lists those (mutually exclusive with `include_closed`).

### 11.5 new_invoice (creditor / payee node)

v0.10.1 field is `final_expiry_delta`, in **milliseconds**, minimum 16 hours, maximum 14 days. 16 hours = 57600000 ms = `0x36ee800`.

Adapter rule: send `final_expiry_delta` only. If the node returns an error saying the field is unknown (other fnn versions), retry the same call once with `final_cltv` set to the same value and without `final_expiry_delta`. Never send both. Log which name succeeded and record it in docs/demo-notes.md. (`final_cltv` does not exist in v0.10.1.)

```json
{
  "id": 1, "jsonrpc": "2.0", "method": "new_invoice",
  "params": [{
    "amount": "0x13de4355",
    "currency": "Fibt",
    "description": "evenlane obligation ob_123",
    "expiry": "0xe10",
    "final_expiry_delta": "0x36ee800",
    "payment_preimage": "0x<64 hex chars>",
    "hash_algorithm": "sha256"
  }]
}
```

`0x13de4355` = 333333333 shannons = 3.33333333 CKB (the demo obligation). `expiry` `0xe10` = 3600 seconds. Currency: `Fibt` = testnet, `Fibb` = mainnet, `Fibd` = devnet. Read the node's chain if unsure; a wrong currency makes a useless invoice.

*(Superseded: the payee node now generates the preimage; see the status note at the top.)* Generate `payment_preimage` from 32 random bytes. Do not set `payment_hash` when the preimage is set. Response: `invoice_address` (string) and `invoice`. Store `invoice_address` on the Payment row. The payment hash is sha256(preimage); the SDK exports `hashPreimage` and `generatePreimage`; use those, and cross-check against `invoice.data.payment_hash` in the response.

### 11.6 parse_invoice

Call `parse_invoice` on the debtor node with `{ "invoice": invoiceAddress }` before paying. Result is `{ invoice: { currency, amount, data: { payment_hash, ... } } }`. Check `amount` (hex) equals the obligation remainder and `currency` matches the trip network. If not, fail the payment with `AMOUNT_MISMATCH` (or `CURRENCY_MISMATCH`) and do not call `send_payment`.

### 11.7 send_payment (debtor / payer node)

```json
{
  "id": 2, "jsonrpc": "2.0", "method": "send_payment",
  "params": [{
    "invoice": "<invoice_address from new_invoice>",
    "max_fee_amount": "0x5f5e100",
    "timeout": "0x78"
  }]
}
```

Amount comes from the invoice when omitted. Cap the fee at 1 CKB for the demo (`0x5f5e100`, in shannons). Do not set `allow_self_payment`. Do not use `keysend`. `timeout` is in seconds (`0x78` = 120) so a stuck route fails instead of hanging the HTTP request.

### 11.8 get_payment

```json
{ "id": 1, "jsonrpc": "2.0", "method": "get_payment", "params": [{ "payment_hash": "0x<64 hex>" }] }
```

v0.10.1 statuses: `Created -> Inflight -> Success | Failed`. Map case-insensitively: `Success` / `Succeeded` / `Paid` → succeeded; `Failed` / `Cancelled` → failed, store `failed_error`; anything else → pending. Read the fee from `fee` (hex) and store it as a decimal minor string. The hub polls every 2s for up to 90s inside the pay request. If still pending, return 202 with the payment; the UI polls `GET /payments/:id`.

### 11.9 list_payments

Optional debug route only. Not used by the product flow.

### 11.10 UDT invoice (do not build unless the CKB demo already works)

Same `new_invoice`, plus `udt_type_script`. Testnet RUSD values published in fiber docs/public-nodes.md (confirm on the node's `udt_cfg_infos` before using):

```json
"udt_type_script": {
  "code_hash": "0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a",
  "hash_type": "type",
  "args": "0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b"
}
```

One trip cannot mix CKB and RUSD.

## 12. Amounts

Product API: decimal strings of minor units. Fiber RPC: 0x-prefixed hex u128. Convert at the adapter edge only.

```ts
export function minorToHex(minor: string): string {
  if (!/^[0-9]+$/.test(minor)) throw new Error("BAD_MINOR");
  return "0x" + BigInt(minor).toString(16);
}
export function hexToMinor(hex: string): string {
  if (!/^0x[0-9a-fA-F]+$/.test(hex)) throw new Error("BAD_HEX");
  return BigInt(hex).toString(10);
}
```

```
1 CKB          = 100000000       = 0x5f5e100
3.33333333 CKB = 333333333       = 0x13de4355
10 CKB         = 1000000000      = 0x3b9aca00
200 CKB        = 20000000000     = 0x4a817c800
1000 CKB       = 100000000000    = 0x174876e800
2000 CKB       = 200000000000    = 0x2e90edd000
```

Display: group the last 8 digits as the fractional part. 1000000000 displays as 10.00000000 CKB. Never parse the display string back with parseFloat. The receipt form takes a CKB string and converts with string arithmetic (split on ".", right-pad to 8 digits, reject more than 8). The SDK helpers `ckbToShannons` and `shannonsToCkb` may be used for CKB only.

Channel reserve: a CKB channel locks about 99 CKB that cannot be sent (commitment cell + shutdown fee, per public-nodes.md). Fund the demo channel with at least 200 CKB (`0x4a817c800`) so a few CKB of payments fit. 1000–2000 CKB is safer if the faucet allows it.

## 13. HTTP API

Base URL `http://127.0.0.1:8787` (dev). JSON. All API routes are under `/api` in production; the Vite dev proxy maps `/api` to the hub. Auth: `Authorization: Bearer <memberToken>` on every route except create trip, join, and health. The token is 32 random bytes, base64url, returned once at create/join. Store only sha256(token). Missing or bad token: 401. Member not in this trip: 403.

Error body always: `{ "error": "CODE", "message": "human sentence" }`.

**GET /health** → `{ "ok": true, "fiberMode": "mock" | "live", "liveProofHash": string | null }`

**POST /trips** — Body: `{ name, displayName, asset }`. `asset` is `{ kind: "ckb", network: "testnet" }` for the demo. Response 201: `{ trip, member, token }`. `token` is the creator's session. `joinCode` is inside `trip`.

**POST /trips/join** — Body: `{ joinCode, displayName, fiberPubkey? }`. `fiberPubkey` if present must match `/^[0-9a-fA-F]{66}$/` and must not start with 0x. Response 201: `{ trip, member, token }`. Unknown code: 404 `JOIN_CODE`.

**GET /trips/:tripId** — Response: `{ trip, members, receipts, obligations, nets, payments }`. `nets` is the pairwise view from §7.3, amounts as decimal strings. Caller must be a member.

**POST /trips/:tripId/receipts** — Body: `{ totalMinor, memo, splitMode, shares? }`. `paidBy` is the authenticated member. Response 201: `{ receipt, obligations }`. Errors: `BAD_MINOR`, `SPLIT_INVARIANT`, `SHARES_DO_NOT_SUM`, `NOT_A_MEMBER`, `PAYER_NOT_IN_SHARES`, `EMPTY_TRIP`.

**POST /trips/:tripId/obligations/:obligationId/pay** — No body. Caller must be the debtor. Creditor must have a Fiber node bound in live mode. Creates the invoice, checks it, sends the payment, polls. Response 200 if succeeded: `{ payment }`. Response 202 if still pending: `{ payment }` with status pending. Response 409: `ALREADY_PAID`, `PAYMENT_PENDING`, `MEMBER_NODE_UNBOUND`, `CHANNEL_NOT_READY`. Response 422: `AMOUNT_MISMATCH`, `CURRENCY_MISMATCH`. Response 402 if the node rejects the payment; payment row is failed.

**GET /payments/:paymentId** — Member of that trip only. In live mode this polls `get_payment` once and may transition pending to succeeded or failed.

**POST /trips/:tripId/members/me/fiber-pubkey** — Body: `{ fiberPubkey }`. Writes `MemberPubkeySet`. For the hackathon, live pay looks up the node by member id in `EVENLANE_MEMBER_NODE_MAP`, not by this field. Store the field so the UI can show it; it is what a later build uses to route.

## 14. MCP

Out of scope for this build. It does not score in this hackathon. The HTTP API in §13 is the integration surface; an MCP wrapper is a roadmap item.

## 15. Web UI

One column, phone width, readable on a laptop. No marketing homepage. Routes:

- `/` — One sentence: "Split a bill with your group and settle each share over Fiber." Create a trip, or join with a code. Fiber mode badge in the corner: MOCK or LIVE. In mock mode, if `liveProofHash` is set, the badge links to it ("live testnet proof").
- `/j/:joinCode` — Join form with the code prefilled. This is the share link (the acquisition loop: every receipt payer invites the rest of the group).
- `/t/:tripId` — The tab. Members. Share-link copy button. Receipt form (memo, amount in CKB with up to 8 decimals, split equal or exact). Obligation list with Pay on rows where the logged-in member is the debtor and status is open. Net summary under it ("Bao owes Ada 2.33333333 CKB").
- Pay opens a panel: amount, then invoice address (truncated, copy button), then payment hash, then status. On success the hash is the visual focus. Copy button. Mock hashes get a MOCK badge. This is the screen the video lingers on.
- Empty states: no receipts yet, one sentence, the form directly under it.
- Session token in localStorage under `evenlane.token.<tripId>`. Loss of the token means they cannot act; show the join link path again. Do not build account recovery.

The web app calls the hub with fetch. It does not import `@fiber-pay/sdk`.

## 16. Environment

```
FIBER_MODE=mock
HUB_PORT=8787
DATABASE_PATH=./data/evenlane.sqlite
WEB_DIST=./apps/web/dist        # hub serves this in production if present

# shown in mock mode as a link to the live proof (optional)
EVENLANE_LIVE_PROOF_HASH=

# live only
EVENLANE_PAYER_RPC_URL=http://127.0.0.1:8227   # fnn-a
EVENLANE_PAYER_BISCUIT=
EVENLANE_PAYEE_RPC_URL=http://127.0.0.1:8237   # fnn-b
EVENLANE_PAYEE_BISCUIT=

# memberId:role pairs, comma-separated. role is payer or payee.
# Filled after the demo members exist. Example:
# EVENLANE_MEMBER_NODE_MAP=01J...ADA:payee,01J...BAO:payer
EVENLANE_MEMBER_NODE_MAP=

# direct channel peer (fnn-b as seen from fnn-a)
EVENLANE_PAYEE_PUBKEY=
EVENLANE_PAYEE_MULTIADDR=/ip4/127.0.0.1/tcp/8119/p2p/<id>
EVENLANE_CHANNEL_FUNDING_MINOR=200000000000
```

200000000000 shannons = 2000 CKB. Lower it if the faucet is tight, but stay above 200 CKB (the ~99 CKB reserve plus room for payments).

Biscuit: if the node was started with RPC auth, the SDK sends the bearer token. Do not put the token in the web bundle. Only the hub process reads it.

## 17. docker-compose and the demo channel

Do not guess a Docker image tag. Set `FIBER_IMAGE` to the fnn image you actually pulled. If you cannot find an image, run two fnn binaries from the nervosnetwork/fiber release instead and ignore compose. The RPC contract is what matters.

```yaml
services:
  fnn-a:   # payer
    image: ${FIBER_IMAGE:?set FIBER_IMAGE}
    ports: ["8227:8227", "8118:8118"]
    volumes: ["./data/fnn-a:/data"]
    command: ["-c", "/data/config.yml"]
  fnn-b:   # payee
    image: ${FIBER_IMAGE:?set FIBER_IMAGE}
    ports: ["8237:8227", "8119:8119"]
    volumes: ["./data/fnn-b:/data"]
    command: ["-c", "/data/config.yml"]
```

Each config.yml points `ckb_rpc` at the public testnet CKB RPC (https://testnet.ckb.dev/rpc is the usual one; confirm it answers before the demo). Each node needs a funded secp address. Use the Nervos testnet (Pudge) faucet. Record the tx hashes in docs/demo-notes.md.

`scripts/open-demo-channel.ts` does, in order: `node_info` on both, `connect_peer` from A to B, `open_channel` from A for `EVENLANE_CHANNEL_FUNDING_MINOR`, `accept_channel` on B if it did not auto-accept, poll `list_channels` until ready (§11.4), print the channel id. It does not run inside the request path of Pay. It is safe to re-run: if a ready channel to B already exists, print it and exit.

Optional multi-hop, only after the direct channel payment works. Testnet relay pubkeys from docs/public-nodes.md:

```
node1  02b6d4e3ab86a2ca2fad6fae0ecb2e1e559e0b911939872a90abdda6d20302be71
node2  0291a6576bd5a94bd74b27080a48340875338fff9f6d6361fe6b8db8d0d1912fcc
```

Mainnet relays (do not use for the hackathon demo): node1 `03a8d7da8d0934363dbc17f52c872e8d833016415266eabb3527439c5dd17adc6b`, node2 `033a69e5be369dab43aefa96fa729d83c571ccb066f312136c6ab2d354fcc028f9`.

### 17a. Hosted interface

The hub serves `apps/web/dist` and the API from one Node process, so the product deploys as one service with one disk for SQLite. Any Node 22 host with a persistent volume works.

- Preferred if available: one public VM running the hub in `FIBER_MODE=live` plus both fnn nodes. Then the hosted page is live.
- Otherwise: host in `FIBER_MODE=mock` with `EVENLANE_LIVE_PROOF_HASH` set to the real testnet hash. The MOCK badge is visible, it links the proof, and SUBMISSION.md says exactly this. The rules allow a hosted interface plus a video that shows the Fiber-connected part.

Never ship a hosted live hub whose biscuits or RPC URLs reach the browser.

## 18. SQLite

better-sqlite3. WAL mode. Tables: `events(id integer pk, trip_id, type, payload_json, created_at)`; plus projection tables `trips`, `members`, `receipts`, `obligations`, `payments` matching §6. Foreign keys on. Every write is one transaction that inserts the event and updates the projection. A test deletes the projection, replays events, and compares.

## 19. Tests the agent must run

- `splitEqual` of 1000000000 across m_ada, m_bao, m_cho matches §7.2 exactly, including which id gets the remainder.
- `splitEqual` sum equals total for totals 0, 1, 2, 10, 1000000000.
- Netting of the two-receipt example matches §7.3 exactly: bao owes ada 233333333; cho owes ada 333333333; cho owes bao 100000000; no ada→bao edge.
- Exact split rejects shares that do not sum, duplicates, unknown members, and a list without the payer.
- Replay test: delete projections, replay events (including `MemberJoined` and `MemberPubkeySet`), and the rebuilt trips, members (with tokenHash), obligations and payments equal the originals.
- HTTP: create, join, receipt, pay against mock. Hash starts with `mock_`. Second pay returns 409 `ALREADY_PAID`.
- `minorToHex('100000000000') === '0x174876e800'`. `minorToHex('100000000') === '0x5f5e100'`. `minorToHex('333333333') === '0x13de4355'`. `minorToHex('20000000000') === '0x4a817c800'`. `57600000` → `'0x36ee800'`.
- Live state normalization: `{state_name:"ChannelReady"}`, `"ChannelReady"`, `"CHANNEL_READY"` all count as ready.
- Live test is gated on `FIBER_LIVE=1`. It is not part of `npm test`. `scripts/demo-payment.ts` is the live check.

`npm test` must pass with `FIBER_MODE` unset. No test may dial the network.

## 20. Demo script and video (the submission)

1. Start two fnn nodes. Fund them from the testnet faucet. Run `scripts/open-demo-channel.ts`. Wait for ready.
2. `FIBER_MODE=live`. Create trip as Ada (payee node). Join as Bao (payer node) and Cho (no node) from the share link. Set `EVENLANE_MEMBER_NODE_MAP` to Ada:payee and Bao:payer, restart the hub.
3. Ada adds a receipt for 10 CKB (totalMinor 1000000000, memo "dinner"). Equal split. Bao owes Ada 333333333; Cho owes Ada 333333333.
4. Bao clicks Pay. Before `send_payment`, `parse_invoice` must show amount `0x13de4355`. The UI shows invoice, then hash, then paid.
5. Confirm with `get_payment` on the payer node: status Success. Put the hash in docs/demo-notes.md, in `EVENLANE_LIVE_PROOF_HASH`, and on screen in the video.

Video (2–3 minutes): the problem in one sentence; create, share link, join; add receipt; the tab and net summary; Bao pays live with the hash visible; terminal showing `get_payment` Success for the same hash; one line on what is mocked in the hosted version.

## 21. Writeup files

**SUBMISSION.md** has one heading per CKBoost field:

- Project summary (three sentences).
- Team name and members.
- Target audience, market research, product-market fit, user acquisition strategy (short; link docs/pmf.md).
- Hosted product interface (URL, and whether it is live or mock).
- Video demonstration (URL).
- Technical breakdown, including exactly how Fiber is used: which RPCs, which node creates the invoice, which pays, how the hash is verified, the ledger and netting rules.
- What is fully working vs mocked or simulated. Be explicit: live payments run on the demo machine with two local fnn nodes and a direct channel; the hub holds both nodes' credentials in the demo; the hosted page is mock if so.
- Future roadmap and go-to-market strategy.
- AI tooling allowance claim, if applicable.

**docs/pmf.md** (one page, not a novel):

- Who: groups who settle with each other again and again (flatmates, travel groups, clubs), not one-off strangers.
- How they find it: the share link. Every receipt payer invites the rest of the group.
- Why Fiber over a bank request: settlement is peer to peer with no app custody; the payment hash is the receipt both sides can check; small and frequent shares cost near nothing once a channel exists; works across borders where bank rails differ. Be honest that opening a channel has an on-chain cost and a ~99 CKB reserve, so the fit is repeat groups, not one dinner.
- Market viability: bill-splitting apps are a proven category; what they lack is settlement. Evenlane settles.
- Roadmap: pay a net edge in one payment; multi-hop through public nodes so members do not need direct channels; member-held nodes or wallets (no hub-held credentials); RUSD stablecoin trips; MCP/agent interface.

## 22. Done when

- `npm test` passes.
- Mock UI can create, join (including via share link), split, and pay without a node.
- Live UI showed one real testnet payment hash for a tab obligation, `get_payment` agrees, and it is in docs/demo-notes.md and the video.
- Hosted URL is up and labelled live or mock.
- SUBMISSION.md, docs/pmf.md and docs/demo-notes.md exist and are complete.
- Submitted on CKBoost before 23:59 UTC, 18 Dec 2026.
- No RGB code, no copy of kit-ty, no float money, no `peer_id` field, no `0xE8D4A51000`, no `0x36ee80`.

## 23. Pitfalls (do not rediscover these)

- JSON-RPC `params` is a one-element array.
- Amounts on the wire are 0x hex. Amounts in Evenlane are decimal strings.
- 1000 CKB is `0x174876e800`, not `0xe8d4a51000`. 200 CKB is `0x4a817c800`.
- 16 hours in ms is `0x36ee800`, not `0x36ee80` (that is 1 hour and gets rejected).
- Pubkey has no 0x. Hashes and amounts have 0x.
- `final_expiry_delta` first; retry once with `final_cltv` only if the node says the field is unknown; never both.
- `temporary_channel_id` is not `channel_id`.
- Channel `state` is a tagged object; read `state_name`.
- About 99 CKB of a channel cannot be paid out.
- `Fibt` is testnet. `Fibb` is mainnet. `Fibd` is devnet. A wrong currency makes a useless invoice.
- Do not send `payment_preimage` and `payment_hash` together.
- The web bundle must not contain a biscuit token or an RPC URL of a funded node.
- Fiber RPC is explicitly unstable. Pin the fnn version you tested in docs/demo-notes.md.
- Start the nodes first. Faucet, sync, and channel confirmation are the slowest part of the day.

## 24. SDK and doc index

- `@fiber-pay/sdk@0.3.3`. Entrypoints: `@fiber-pay/sdk` (FiberRpcClient, ckbToShannons, shannonsToCkb, generatePreimage, hashPreimage, ensureHexPrefix, parseFundingAmount, parsePaymentAmount), `@fiber-pay/sdk/node`, `@fiber-pay/sdk/browser`. The hackathon build uses the root entrypoint on the hub only.
- `@ckb-ccc/core@1.25.0`. Optional, only if you script faucet or balance checks on L1. Not required to settle a payment on an already-open channel.
- RPC reference: https://github.com/nervosnetwork/fiber/blob/v0.10.1/crates/fiber-lib/src/rpc/README.md
- Public nodes and the multi-hop walkthrough: https://github.com/nervosnetwork/fiber/blob/develop/docs/public-nodes.md
- Hackathon rules: https://talk.nervos.org/t/show-me-the-use-case-fiber-network-product-hackathon-announcement/11371
- Do not import `@fiber-pay/react` and do not boot a browser WASM node in this build.

*End of contract. If a section and a live node disagree, trust the node, write the difference into docs/demo-notes.md, and keep the product API in §6 and §13 unchanged.*
