# Operating the hosted Fiber nodes

The hosted demo runs two `fnn` v0.10.1 nodes (payer `a`, payee `b`) in the `fiber-nodes` Railway
service, apart from the hub. Their channel state lives on that service's volume at `/data/fiber`.
These nodes pay only for tabs on the hub's nodes; tabs where everyone uses their own node never touch them.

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
The container **refuses to start** with no node state; it never guesses. (The first deploy's
encrypted node bundle has been removed from the repository and the image.) To recover:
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

If no current backup exists, close the channel from the side that has current state, open a new
channel, and put the new node folders on the volume by hand.

## Switches
| Variable | Effect |
|---|---|
| `EVENLANE_PAYMENTS_FROZEN=1` | Pay requests answer 503; nothing is sent; the rebalancer pauses. |
| `EVENLANE_BACKUP_KEEP` | Boot backups to keep (default 10). |
| `EVENLANE_PURGE_RETIRED_NODES=1` | Hub only: on boot, delete `/data/fiber.transferred-*` (the retired copy left by the move). Set to `0` once that copy is gone. |
| `EVENLANE_HUB_URL`, `EVENLANE_OPS_TOKEN` | Nodes service: where fnn `ERROR` lines are sent as alerts (`POST /api/ops/node-alert`). Unset: they are only logged. |

## Alerts and stuck payments
The hub raises an alert when a payment stays unresolved for 30 minutes (including one the payer node
keeps reporting in flight), when a payment pays more than was left on a share, when a payment recorded
as not sent turns out to have succeeded, when a rebalance fails, when a Fiber node logs an `ERROR`
(for example the watchtower failing to reach the CKB RPC), when a Railway deployment fails or crashes,
and when the Slack alerts app stops answering. Each alert is logged as `NEEDS OPERATOR` and, with
`EVENLANE_ALERT_WEBHOOK_URL`, POSTed there: a Slack incoming webhook (`hooks.slack.com`) gets
`{"text": …}`, a Discord webhook gets `{"content": …}`, and any other endpoint (such as the Slack app)
gets JSON with both plus the alert's fields.

- **Delivery is retried** after 5 s, 30 s, 2 min, 10 min and 30 min. An alert that still did not get
  through is logged as `alert NOT delivered`.
- **Fallback.** With `EVENLANE_ALERT_SLACK_BOT_TOKEN` and `EVENLANE_ALERT_SLACK_CHANNEL`, an alert the
  main target can't take is posted straight to Slack's `chat.postMessage` with the bot token.
- **Watchdog.** Every 5 minutes the hub checks the Slack app's `/health`. Two failures in a row raise
  `alerts_down`, which goes straight to Slack.
- **Hourly limit.** The same alert about the same thing goes out at most once an hour; the times are kept
  in the database, so a restart does not repeat them.
- **Railway deploy failures.** A project webhook for `Deployment.failed`, `Deployment.crashed` and
  `Deployment.oom_killed` points at `POST /api/ops/railway/<EVENLANE_RAILWAY_WEBHOOK_TOKEN>` (Railway can't
  send a header, so the secret is in the path, and the hub never logs that route).

`POST /api/ops/alert-test` sends one test message and says whether, and how (`primary` or `fallback`),
it arrived.

With `EVENLANE_OPS_TOKEN` (32+ characters) set:
- `GET /api/ops/attention` lists stuck and overpaid payments;
- `GET /api/ops/trips` lists every tab (id, name, size), to find test tabs;
- `GET /api/ops/evidence` returns what the nodes report and every payment (used by `npm run evidence`);
- `POST /api/ops/trips/<tripId>/archive` archives a tab (test tabs): it can no longer be joined and
  leaves the public counts.

Resolve a stuck payment by checking `get_payment` on the payer node, then
`node --import tsx scripts/resolve-payment.ts <paymentId> succeeded|failed …` (see the README).

## Rebalancing
In hub-node tabs guests pay from the payer node to the payee node, and the organizer pays guests the
other way (a debt between two guests is settled through the organizer). Every 10 minutes
(`EVENLANE_REBALANCE_EVERY_MS`) the hub checks the channel; when either side is under 40% of
capacity, the other node pays an invoice made by the low node, moving funds back toward half (at most
500 CKB per run, keeping 1 CKB margin). It logs `rebalance` with the direction and balances.
`EVENLANE_REBALANCE=0` turns it off. First live move: 500 CKB payer to payee on 30 Dec, succeeded.

Each run covers the CKB channel and then each token channel the hub offers (`EVENLANE_TOKENS`), each
in its own units: a token invoice, paid over that token's channel, keeping one whole token as margin
and moving nothing smaller than one token. There is no per-run cap for tokens. The log line names the
currency (`currency: "tUSD"`), and a failed run alerts as `rebalance_failed` with the token's name.
First live tUSD move: 4,988 tUSD payer to payee on 30 Dec (`0xbf364143…`), succeeded.

## Restore drill

Check that a backup can really be restored, without starting a node:

1. Download the newest `fiber/fiber-<time>.tgz.enc` from the `fiber-backups` bucket (Railway dashboard:
   the bucket, then **Download**).
2. Run `EVENLANE_BACKUP_KEY=... node scripts/backup-drill.mjs <file>`.

It checks the key decrypts the archive, both nodes' key, config and channel store are present, and the
key password inside unlocks each node's CKB key. It prints no secret and deletes what it unpacked. Last
run: the 30 Dec 00:57 UTC backup, restorable. Never start a copy of nodes that are still running.

## Custody switch

Hub-node tabs are custodial: the hub holds both nodes. `EVENLANE_HUB_TABS=0` turns them off (new hub
tabs and their payments are refused with `HUB_TABS_OFF`; own-node tabs carry on). On mainnet
(`EVENLANE_NETWORK=mainnet`) they are always off, and the web app offers own-node tabs only.

## Member nodes for the own-node check

`scripts/member-nodes.ts <dir> --claim` creates two member nodes (keys, testnet config) and claims
faucet CKB for them; start each with fnn, open a channel from Bao's node to Ada's
(`scripts/open-demo-channel.ts` with `EVENLANE_PAYER_RPC_URL`/`EVENLANE_PAYEE_RPC_URL` pointed at them),
then run `npm run live:own-nodes`.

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
3. Once the receiver has unpacked the archive it confirms with the archive's sha256 (`POST /ack`).
   Only a matching confirmation makes the hub rename its copy to `/data/fiber.transferred-<time>`
   and stop serving, so it can never start those nodes again. A transfer that breaks part-way, a
   wrong checksum, or no confirmation within 10 minutes leaves the hub's copy in place, and the
   receiver removes what it unpacked if its confirmation is refused.
4. Check the hub reaches both nodes, then set `EVENLANE_PAYMENTS_FROZEN=0`.
5. Once the nodes service is confirmed healthy, set `EVENLANE_PURGE_RETIRED_NODES=1` on the hub for
   one boot to delete the retired copy (it holds the node keys), and remove `EVENLANE_EXPORT_FIBER`,
   `EVENLANE_TRANSFER_TOKEN` and `EVENLANE_NODES_BUNDLE_KEY` from the hub.

## Deploys

| Service | How it deploys |
| --- | --- |
| `evenlane` (hub) | connected to `main` on Railway, with watch paths `apps/`, `packages/`, the Dockerfile, the lockfile and the start scripts |
| `evenlane-slack` | connected to `main` on Railway, with watch path `integrations/slack/` |
| `fiber-nodes` | pinned to a commit; move it by hand (`connect-service-source` with a commit) after a release, because each restart reloads channel state |


Both Railway services are connected to `main`, but a push only deploys once Railway's autodeploy is on:
in Railway, open each service → **Settings** → **Source** and click **Enable** next to automatic
deployments, and make sure the Railway GitHub app has access to `linoxbt/evenlane` (GitHub →
**Settings** → **Applications** → Railway → **Configure**). Until then, deploy with **Deploy Latest
Commit** (Cmd/Ctrl + K) or a redeploy of the commit.

| Service | How it deploys |
| --- | --- |
| Netlify (web app) | manual until the repository is linked: in Netlify, open the site → **Site configuration** → **Build & deploy** → **Link repository**, choose `linoxbt/evenlane` and branch `main`; the build command and publish directory come from `netlify.toml` |

## Sending alerts to Slack

### Through the Evenlane alerts app (hosted setup)

The `evenlane-slack` Railway service runs the Slack app in [integrations/slack](../integrations/slack)
(deployed app ID `A0D0TE13W3V`, bot "Evenlane alerts"; the development app `A0D0U6C0Z5K` is only for
`slack run`). The hub posts each alert to it over the private network, and the bot posts it to the channel.

The deployed app is made with the Slack CLI: `slack deploy --team <team ID> --app deployed` creates and
installs it and runs the project's deploy hook (`.slack/deploy-railway-vars.sh`), which writes the app's
fresh tokens to the private file named by `SLACK_TOKENS_OUT`. Set them on the service below and delete the
file. Re-running `slack deploy` updates the same app (its ID is in `.slack/apps.json`).

| Service | Variable | Value |
| --- | --- | --- |
| evenlane-slack | `SLACK_BOT_TOKEN` | Bot User OAuth Token (`xoxb-…`) from the app's **OAuth & Permissions** page |
| evenlane-slack | `SLACK_APP_TOKEN` | App-level token with `connections:write` (`xapp-…`) from **Basic Information** |
| evenlane-slack | `ALERT_TOKEN` | a random secret of 32+ characters |
| evenlane-slack | `ALERT_CHANNEL` | the channel's ID (in Slack: channel name → **View channel details**, at the bottom) |
| evenlane (hub) | `EVENLANE_ALERT_WEBHOOK_URL` | `http://evenlane-slack.railway.internal:8080/alerts` |
| evenlane (hub) | `EVENLANE_ALERT_WEBHOOK_TOKEN` | the same value as `ALERT_TOKEN` |
| evenlane (hub) | `EVENLANE_ALERT_SLACK_BOT_TOKEN`, `EVENLANE_ALERT_SLACK_CHANNEL` | the same bot token and channel, for the fallback |

Check delivery with `POST /api/ops/alert-test` (below). A `401` from the app means the two tokens differ; a
`502` means Slack refused the post (check the bot token and the channel ID).

### Through an incoming webhook

The hub posts alerts on its own through a Slack incoming webhook. Set it up once:

1. Open [api.slack.com/apps](https://api.slack.com/apps?new_app=1), choose **From scratch**, name the app
   `Evenlane alerts`, pick your workspace and click **Create App**.
2. In the app's left menu, open **Incoming Webhooks** and switch **Activate Incoming Webhooks** on.
3. Click **Add New Webhook** (Slack may name it *Add New Webhook to Workspace*), choose the channel for alerts and click **Allow**.
4. Copy the **Webhook URL** (`https://hooks.slack.com/services/…`). Treat it as a secret: anyone with it
   can post to the channel. Slack's guide: [Sending messages using incoming webhooks](https://api.slack.com/messaging/webhooks).
5. In [Railway](https://railway.com/dashboard), open the project, then the **evenlane** (hub) service, then
   **Variables**, and click **New Variable**. Name: `EVENLANE_ALERT_WEBHOOK_URL`. Value: the webhook URL.
6. Click **Deploy** on the banner Railway shows, to apply the change. The hub restarts in about a minute; the
   nodes service is not touched.
7. Check delivery (the token is the hub's `EVENLANE_OPS_TOKEN` variable):
   ```bash
   curl -X POST -H "authorization: Bearer $EVENLANE_OPS_TOKEN" https://evenlane-production.up.railway.app/api/ops/alert-test
   ```
   `{"configured":true,"delivered":true,"status":200}` means the test message is in the channel.

Discord works the same way: a channel's **Integrations → Webhooks → New Webhook** URL in the same variable.

## Postgres and hub replicas

The hosted hub stores its log in Railway Postgres (`DATABASE_URL=${{Postgres.DATABASE_URL}}`) and runs
2 replicas. One replica holds a Postgres advisory lock and runs the sweeper and rebalancer; if it stops,
another takes over within a sweep interval. A unique index allows one pending payment per share across
all replicas.

- **Per replica:** request rate limits and payments per hour are counted by each replica, so the real
  limit is that many times the setting. The daily budgets are read from the database, but two replicas
  checking at the same moment can both pass, so a budget can be exceeded by one payment.
- **Moving from SQLite (done once):** set `DATABASE_URL` and `EVENLANE_MIGRATE_FROM_SQLITE=1`, keep the
  SQLite volume attached, deploy one replica. The log shows `copied N events … and checked the result`.
  A second boot copies nothing, because the target is no longer empty. Then detach the volume (replicas
  can't use volumes) and raise the replica count. `scripts/migrate-to-postgres.ts` does the same by hand.
- **Rolling back:** set replicas to 1, reattach the `evenlane-data` volume, unset `DATABASE_URL`. The
  SQLite file holds the log up to the move; events after it are only in Postgres.

## Stablecoin tabs

1. **Nodes:** set `EVENLANE_NODE_UDTS` on the nodes service to fnn's `udt_whitelist` entries (name,
   type script, cell deps, auto-accept amount) and redeploy; the boot log shows `node-udts: … tUSD`.
2. **Fund the paying node** with the token at its funding address (`nodes/a` address, not a member's).
3. **Open the channel:** set `EVENLANE_PAYER_CHANNEL_BISCUIT` on the hub (a token with
   `read("node")`, `read("channels")`, `write("channels")`), add the token to `EVENLANE_TOKENS`, then
   `POST /api/ops/token-channel {"name":"tUSD","fundingMinor":"1000000000000"}`. Repeat the call until it
   answers `exists` with state `ChannelReady`, then unset the channel token.
4. Only then does the web app offer the token: `/api/health` lists it under `assets`.

On testnet the token is tUSD (xUDT, args `0x278f92ec…e5da`, 8 decimals), minted by a key kept outside
the repo. On mainnet use a real stablecoin such as RUSD with its mainnet script and cell deps.
The rebalancer keeps the token channel usable both ways, as it does the CKB channel.

## Browser wallets

Browser wallets (`/wallet`) are Fiber nodes in people's browsers. They open CKB channels to node b,
which is the only node with a public address.

- **Nodes service:** `EVENLANE_PAYEE_PUBLIC_P2P=1` makes node b listen on all interfaces (port 8119;
  fnn serves WebSocket on the same port). The Railway domain `fiber-nodes-production.up.railway.app`
  forwards HTTPS to that port only, so wallets dial
  `/dns4/fiber-nodes-production.up.railway.app/tcp/443/wss/p2p/<node b peer id>`. The RPC ports stay on
  the private network. Unset the variable and remove the domain to close it again.
- **Channels:** b accepts a wallet's channel of at least `EVENLANE_WALLET_CHANNEL_MIN_MINOR` (200 CKB)
  and adds `EVENLANE_WALLET_CHANNEL_ADD_MINOR` (300 CKB) on its side, so wallets can be paid. That CKB
  comes from b's on-chain balance (9,719 CKB on 30 Dec, so about 30 wallets); watch it, and refill b's
  funding address from the faucet. A wallet that is never opened again leaves its channel open: close
  it from b (`shutdown_channel`, or force-close after the wallet is gone) to get b's side back.
- **Hub:** `EVENLANE_WALLET_PEER_ADDR` and `EVENLANE_WALLET_PEER_PUBKEY` tell wallets where to connect
  (`/api/health` → `wallet`). The peer id is the base58 SHA-256 multihash of b's public key. The faucet
  route claims 10,000 testnet CKB per call; `EVENLANE_WALLET_FAUCET=0` turns it off.
- **Site:** `netlify.toml` makes the site cross-origin isolated (COOP/COEP) and its CSP lists the
  testnet RPC and b's `wss://` address. A new peer address needs a CSP change and a web deploy.
