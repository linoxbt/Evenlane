# Demo notes: live Fiber testnet run

Run on 18 Dec 2026 (UTC) on one Linux machine with two local fnn nodes and a direct channel.

## Versions

- fnn `0.10.1` (commit `d9b6bbd 2026-11-14`), built from source at tag `v0.10.1`
- Node.js 22.23, CKB testnet RPC `https://testnet.ckb.dev/`
- chain_hash `0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606` (CKB testnet)

## Nodes

| node | role | pubkey | RPC |
|---|---|---|---|
| a | payer (Bao) | `027aef3df427634924fdc1f8737fec0c3405d25913dbc7e66dc636fb8a85d20e91` | 127.0.0.1:8227 |
| b | payee (Ada) | `02667fe72c2bb9e6b63f1dccb1df3af405aab0a3067c42bc2ac367690e65856bda` | 127.0.0.1:8237 |

Funding addresses (testnet):

- a: `ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqf8v8k8fydv46zcdtjudl9pdxepp5d8kds3xf3yl`
- b: `ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqgn2th9cxg73u30uyyss92lmd0gr5p5geclmh5aa`

Both funded with 10,000 testnet CKB from the Pudge faucet, faucet tx
`0x5243e5c76eeaa3dbf09742f36e5efb5541bce1d6629a1e324e3a1cb43799b9cb`.

## Channel

- `open_channel` from a to b, `funding_amount` `0x2e90edd000` (2000 CKB); b auto-accepted.
- temporary_channel_id `0xe3e1a5b19b4a581af803c302fa66ea7f0ea8ad23bee78249f07766e6aea09b81`
- channel_id `0xc78c19c4f32d8729a6680fb56040e1af51c1a9809aba01949d75b8256912c463`
- funding tx `0x0615a10877a1ff73b052249349464808426d1c3becccdedcb8695444c9018925` (committed in testnet block `0x1657979`)
- State reached `ChannelReady` about 3 minutes after `open_channel`.

## Live payment (the proof)

Trip "Lisbon weekend": Ada, Bao, Cho. Ada adds "dinner", 10 CKB, split equally.
Shares 333333334 / 333333333 / 333333333; Bao owes Ada 333333333 shannons (`0x13de4355`).
Bao pays through the hub (`FIBER_MODE=live`):

```
payment hash  0xb0681bab2bb5e279009b597fe6fa9a302ced0e24ecb9adcf7043c24d0400df81
amount        333333333 shannons (3.33333333 CKB)
fee           0
```

`get_payment` on the payer node:

```json
{"payment_hash":"0xb0681bab2bb5e279009b597fe6fa9a302ced0e24ecb9adcf7043c24d0400df81",
 "payment_preimage":"0x2e86a498fb6d2533f8702bebfc5557ee2d92bb2f38c5e44f273d52cc15d2fa24",
 "status":"Success","fee":"0x0","failed_error":null}
```

After the payment, `list_channels` on node a shows `remote_balance` `0x13de4355`: exactly Bao's share moved to Ada's node.

### Second live payment, recorded in the first demo video

The same flow driven through the web UI on three phones (`docs/evenlane-demo.mp4`):

```
payment hash  0x3129f67659e16d476ec67ad6590d2662414aa38dacd474e076bc1d2b9cfc31c6
preimage      0x52bd05d5c699e4b6da132d6d0d901ae745314cb763d6cdf032fa15b1bc4edaf3
status        Success, fee 0x0
```

Node a's channel `remote_balance` then read `0x27bc86aa` = 666666666 shannons: two shares of 333333333.
sha256(preimage) equals the payment hash, so the hash plus the preimage is a receipt anyone can verify.

### Third live payment, after the payment-safety rewrite

Same flow, run with `scripts/demo-payment.ts` against the rewritten payment engine (pending on unclear outcomes, one pending payment per share, idempotent recording):

```
trip          Lisbon weekend (audit re-check)
payment hash  0xe8299a3c43e3172a649ff4eb80e4acc01d62965714f827b142c42775a564b9a1
amount        333333333 shannons
status        Success on the payer node, fee 0x0
```

Node a's channel then read `local_balance` 189000000001 and `remote_balance` 999999999: three shares of 333333333 in total.

### Fourth live payment, recorded in the second demo video

Ada adds a 10 CKB dinner (all three). Bao adds a 3 CKB taxi shared only with Ada, so Ada owes Bao 150000000 and Bao owes Ada 333333333. The hub offsets the two (`ObligationsOffset`), and Bao pays the remaining 183333333 shannons through the web UI:

```
payment hash  0xe91eac4590bea58154b2a90afa9e895da5e5b78f1de9ba667ab547dfac65a912
preimage      0x72a67d3560c226c9388aa116a27b6624d2f8ffe08e666e4a2a6af28e95520311
status        Success, fee 0x0
```

sha256(preimage) equals the hash (checked). Node a's channel then read `remote_balance` `0x46883bd4` = 1183333332 shannons = 3 × 333333333 + 183333333.

## Hosted live payments (Railway)

The same two nodes and channel now run inside the hosted container (`EVENLANE_RUN_NODES=1`), unpacked from an encrypted bundle (since removed from the repository; the nodes now run in their own service). Payments made on https://evenlane-production.up.railway.app are real testnet Fiber payments. Each one below came back `succeeded` from the hub, which marks a payment succeeded only after `get_payment` on the paying node returns `Success`.

| Amount | Payment hash | Notes |
|---|---|---|
| 1 CKB (100000000 shannons) | `0xebee1f9ec93501470917bed77236fc4cdbb6482221bb7e5522be19d3eebc0ab5` | First hosted payment, settled in 2.1 s |
| 1.83333333 CKB (183333333 shannons) | `0x8dc7fac9520e32fbbd2b520cb05b0f524f1647731bbc119dfeb0f8f5ec89f515` | Bao pays Ada after the taxi offset; the one in the second video |

## Where the nodes and this spec differed

- `new_invoice` accepted `final_expiry_delta` (`0x36ee800`, 16 h). The `final_cltv` fallback was not needed.
- `node_info.addresses` is empty unless `announced_addrs` is configured. The payee multiaddr for `connect_peer` comes from node b's log line "Started listening tentacle on [...]".
- Channel `state` is an object (`{"state_name": "...", "state_flags": ...}`), as expected in SPEC §11.4.
- Node b auto-accepted the channel (default auto-accept minimum 100 CKB, below our 2000 CKB funding).

## Implementation choices that differ from the spec text

- SQLite uses Node's built-in `node:sqlite` instead of better-sqlite3 (no native build, same schema and transactions).
- The live adapter calls fnn JSON-RPC directly instead of `@fiber-pay/sdk` (the spec allows this; fewer moving parts).
- API routes live under `/api`; `GET /api/join/:code` adds a public preview (trip name and member names) for the share link.
- `Payment` carries a `mode` field (`mock` or `live`) so the UI can label mock hashes per payment.
- `EVENLANE_MEMBER_NODE_MAP_FILE` is re-read on every pay, so the demo binds members without a hub restart.
- `docker-compose.yml` was removed. No fnn image was verified for v0.10.1, so the supported way to run nodes is `scripts/start-nodes.sh` with a locally built `fnn` (SPEC §17 allows this).
- Two-way debts are offset automatically (`ObligationsOffset` event), so the Pay button charges the same amount the netted summary shows.
- `npm audit --omit=dev` reports no vulnerabilities. The remaining advisories come from `@ckb-ccc/core`, a dev dependency used only by `scripts/gen-node-keys.ts` and `scripts/balances.ts`; it is not in the container image.

## Nodes moved to their own service (19 Dec 2026)

The two hosted nodes now run in a separate Railway service, `fiber-nodes`, and the hub reaches
their RPC over the private network with a biscuit token. The node state was handed over once
(`scripts/fiber-transfer.mjs`): the hub stopped its nodes, the nodes service received the state,
backed it up and started the same two nodes (same keys, same 2000 CKB channel), and the hub renamed
its copy so it can never start them again.

- First payment after the move: 1 CKB, `0xbcdb3b6fb3ef25542e00e87c5e3cfeed69a3d837e61a532e4d5e95af19f6e2c0`,
  `succeeded` in 2.2 s. Its proof page shows the payment secret hashing to the payment hash.
- The hub was redeployed twice afterwards; the nodes kept running (one node start in the logs, at
  the move).

## Current demo video (19 Dec 2026)

`docs/evenlane-demo.mp4` was re-recorded from https://evenlane.netlify.app. The capture made a real
payment through the hosted app: Bao pays Ada 1.83333333 CKB after the taxi offset,
`0x9e43b766f05370606ceaf62935737b2a2772fa2d27a59d1e1844e15a8ba63f92`. Its proof page,
https://evenlane.netlify.app/proof/0x9e43b766f05370606ceaf62935737b2a2772fa2d27a59d1e1844e15a8ba63f92,
shows the secret hashing to the payment hash.

Recording it turned up two web bugs, both fixed and deployed before the final capture:
- A guest's receipt failed with `GUEST_TO_GUEST` when nobody was unticked, because the form sent no
  participant list and the hub split the receipt across the whole tab.
- On phones, the Pay and node-to-node sheets opened below the visible screen: the page fade-in left a
  transform on `<main>`, which trapped the sheets' `position: fixed`.
