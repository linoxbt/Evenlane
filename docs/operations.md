# Operating the hosted Fiber nodes

The hosted demo runs two `fnn` v0.10.1 nodes (payer `a`, payee `b`) next to the hub on Railway.
Their channel state lives on the Railway volume at `/data/fiber`.

## Why channel state matters
A Fiber node that starts from **old** channel state can publish a revoked commitment, and the
other side can then claim the whole channel. Never start a node from an old copy while the
channel is open, and never run the same node keys in two places.

## Backups
- **On every boot**, before the nodes start, the entrypoint writes a cold copy of `/data/fiber`
  to `/data/backups/fiber-<UTC time>.tgz` (the stores are closed, so the copy is consistent).
  The newest 10 are kept (`EVENLANE_BACKUP_KEEP`).
- **Off the volume:** with `BACKUP_S3_*` and `EVENLANE_BACKUP_KEY` set (the nodes service has
  them), each boot backup is encrypted with AES-256-GCM (`scripts/node-bundle.mjs`, key
  `EVENLANE_BACKUP_KEY`) and uploaded to the `fiber-backups` Railway bucket as
  `fiber/fiber-<UTC time>.tgz.enc` (`scripts/s3-put.mjs`). The archive holds the node keys and
  their password, so only the encrypted copy leaves the volume. Keep a copy of
  `EVENLANE_BACKUP_KEY` outside Railway too: the bucket is in the same project.
- **Railway volume backups** (scheduled snapshots of the whole volume) need a Pro plan.
- Each node also writes fnn's own channel backups under `fiber/backups`.

## If the volume is lost
The container will **refuse to start** rather than unpack the bundle in `deploy/`, because that
bundle holds channel state from the first deploy. To recover:
1. Set `EVENLANE_PAYMENTS_FROZEN=1` so the hub refuses new payments (503 `PAYMENTS_PAUSED`).
2. Restore the newest backup into `/data/fiber`: the newest `/data/backups/fiber-*.tgz`, or, if
   the volume is gone, the newest `fiber/*.tgz.enc` from the bucket, decrypted with
   `EVENLANE_NODES_BUNDLE_KEY=<EVENLANE_BACKUP_KEY> node scripts/node-bundle.mjs decrypt <in.enc> <out.tgz>`.
   Both nodes are in one archive, taken while both were stopped, so their channel state matches
   each other; payments made after that boot are missing from it (both sides are the hub's own
   nodes, so nobody else can punish the older state, but the balances will be behind the hub's
   records).
3. Start the service and check both nodes with `list_channels`: the channel balances must match
   the last settled payments in the hub.
4. Clear `EVENLANE_PAYMENTS_FROZEN`.

If no current backup exists, close the channel from the side that has current state, and open a
new channel. Only then set `EVENLANE_ALLOW_BUNDLE_UNPACK=1` with a **new** bundle.

## Switches
| Variable | Effect |
|---|---|
| `EVENLANE_PAYMENTS_FROZEN=1` | Pay requests answer 503; nothing is sent. |
| `EVENLANE_ALLOW_BUNDLE_UNPACK=1` | Allows unpacking `deploy/nodes.bundle.enc` into an empty volume. First deploy only. |
| `EVENLANE_BACKUP_KEEP` | Boot backups to keep (default 10). |

## Rebalancing
Guests always pay from the payer node, so its side of the channel drains. Every 10 minutes
(`EVENLANE_REBALANCE_EVERY_MS`) the hub checks the channel; when the payer side is under 40%
of capacity, the payee node pays an invoice made by the payer node, moving funds back toward
half (at most 500 CKB per run). It logs `rebalance` with the balances. `EVENLANE_REBALANCE=0`
turns it off.

## Separate nodes service

The two Fiber nodes can run in their own Railway service, so deploying the hub no longer restarts
them. The same image runs both services; `EVENLANE_ROLE` picks the part.

**Nodes service** (`EVENLANE_ROLE=nodes`, its own volume at `/data`):
- runs both fnn nodes plus a small health endpoint on `PORT` (`/api/health`, 200 while both nodes
  answer `node_info`);
- serves the node RPCs on the private network (`[::]:8227`, `[::]:8237`). fnn refuses to listen on
  all interfaces without RPC auth, so the entrypoint sets `biscuit_public_key` from
  `EVENLANE_RPC_BISCUIT_PUBLIC_KEY` on every boot;
- `EVENLANE_RPC_BISCUIT`: a token that only grants `read("node")`, for its own readiness and health
  checks.

**Hub service:** `EVENLANE_RUN_NODES` unset, `EVENLANE_PAYER_RPC_URL` and `EVENLANE_PAYEE_RPC_URL`
pointing at `http://<nodes-service>.railway.internal:8227` and `:8237`, and
`EVENLANE_PAYER_BISCUIT` / `EVENLANE_PAYEE_BISCUIT` holding a token with the rights the hub uses
(`read("node")`, `read("channels")`, `read("invoices")`, `write("invoices")`, `read("payments")`,
`write("payments")`). The private key that signs these tokens is never stored in the repo or on
Railway; only the public key is.

### Moving the live nodes (done once)

Two copies of one node's channel state must never both run, so the state moves exactly once:

1. Set `EVENLANE_PAYMENTS_FROZEN=1`, `EVENLANE_EXPORT_FIBER=1`, a long random
   `EVENLANE_TRANSFER_TOKEN`, the new RPC URLs and the biscuits on the hub; unset
   `EVENLANE_RUN_NODES`; redeploy. The hub boots without nodes and serves its stopped node state on
   port 9090 (`scripts/fiber-transfer.mjs serve`), to one authenticated request only.
2. Create the nodes service with `EVENLANE_ROLE=nodes`, the same `EVENLANE_TRANSFER_TOKEN`,
   `EVENLANE_IMPORT_URL=http://<hub-service>.railway.internal:9090/fiber.tgz`, the biscuit public key
   and the read-only token, and a volume at `/data`. On first boot it fetches the state, keeps the
   archive on its volume, unpacks it and starts the nodes.
3. Once the receiver has the whole archive, the hub renames its copy to
   `/data/fiber.transferred-<time>` and stops serving, so it can never start those nodes again. A
   transfer that breaks part-way leaves the hub's copy in place and the nodes service retries.
4. Check the hub reaches both nodes, then set `EVENLANE_PAYMENTS_FROZEN=0`.

The nodes service never unpacks the old bundle in `deploy/` unless `EVENLANE_ALLOW_BUNDLE_UNPACK=1`.
