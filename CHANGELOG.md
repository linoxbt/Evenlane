# Changelog

Dates are UTC. Evenlane runs on CKB testnet only.

## 1.7.0 (30 December 2026)

- **Browser wallet.** `/wallet` runs a Fiber node in the browser tab (fiber-js): keys stay in the
  browser, with backup and restore; the hub claims testnet CKB from the faucet for it; it opens a CKB
  channel to the hub's receiving node over `wss://`. In own-node tabs it connects as your node, makes
  the invoice for what you're owed, and pays a share and hands in the secret, so nobody needs to run
  fnn. Checked live with two new wallets (`npm run live:wallet`).
- **Token channels rebalance.** The rebalancer runs for each token channel as well as the CKB one, in
  the token's units; it moved 4,988 tUSD live, leaving the tUSD channel at 5,000 / 5,000.
- The receiving node takes peers from outside its container (`EVENLANE_PAYEE_PUBLIC_P2P`) and funds its
  side of wallet channels (`EVENLANE_WALLET_CHANNEL_*`); the site is cross-origin isolated.

## 1.6.0 (30 December 2026)

- **Stablecoin tabs.** A tab can settle in a token the hub offers (`EVENLANE_TOKENS`) instead of CKB,
  whose price moves. Invoices carry the token's type script, payments use only channels in that token,
  an invoice in the wrong token is refused before anything is sent, and each token has its own caps.
  Amounts show in the tab's unit everywhere, including proofs and the landing page.
- **Token channels.** The nodes service adds tokens to both nodes' `udt_whitelist` at boot
  (`EVENLANE_NODE_UDTS`); `POST /api/ops/token-channel` opens one with a separate channel-only node token.
  A testnet dollar, tUSD, was minted for this (`0x1112a12f…`), a 10,000 tUSD channel opened between the
  hub's nodes (`0x9e3b798b…`), and a 6 tUSD share paid over it live in 2.4 s with no fee
  (`npm run live:token`).
- **Postgres and several hub instances.** With `DATABASE_URL` the hub stores its log in Postgres; writes
  are serialized, one instance leads the sweeper and rebalancer, and a unique index stops two instances
  paying the same share. The live hub moved from SQLite (270 events, totals identical) and runs 2 replicas.

## 1.5.0 (30 December 2026)

- **Guests can owe guests in hosted tabs.** A debt between two guests is settled through the organizer
  (the guest pays the organizer, the organizer pays the guest who was owed); balances are unchanged.
  Verified live in both directions (`npm run live:guests`).
- **Rebalancing works both ways** and has moved funds live: 500 CKB toward the receiving node.
- **Own nodes, proven live.** Two independent member nodes, funded from the faucet, settled a share
  through the hosted hub node to node (`npm run live:own-nodes`, `scripts/member-nodes.ts`).
- **No custody on mainnet.** Hub-node tabs are refused on mainnet and with `EVENLANE_HUB_TABS=0`; the web
  app then offers own-node tabs only.
- **Restore drill.** `scripts/backup-drill.mjs` proves a backup restores; it passed on the newest one.
- Railway services are linked to `main` again so pushes deploy them.

## 1.4.0 (30 December 2026)

- **`pnpm verify`.** One command runs the type check, all 112 tests, the web build, the Slack app's lint
  and a dependency audit, and records every test by file and name in `docs/test-results.md` and
  `docs/test-results.json`. The repo installs with pnpm as well as npm (`pnpm-workspace.yaml`); CI runs
  `pnpm verify` on a fresh pnpm install and `npm run verify` on the npm install the deploys use.

- **Alerts get through.** Delivery is retried for about 45 minutes, falls back to posting straight to
  Slack with the bot token when the Slack app is down, and a watchdog checks the Slack app every 5 minutes.
  The hourly limit is stored in the database, so a restart does not repeat alerts.
- **More alerts.** Fiber node `ERROR` lines (such as the watchtower failing to reach the CKB RPC) and
  failed, crashed or out-of-memory Railway deploys now raise alerts. New routes
  `POST /api/ops/node-alert` and `POST /api/ops/railway/:secret`.
- **Slack app.** A proper deployed app (`slack deploy` with a deploy hook) replaces the CLI's development
  install. The template's sample command, shortcut and message handler are gone; the app asks only for
  `chat:write` and `chat:write.public`; its Home tab shows its status; `/health` follows the Slack
  connection. Lint runs in CI.
- Shared alert tokens must be 32+ characters on both sides. The hub redeploys from `main`; the SQLite
  experimental warning is silenced.

## 1.3.0 (30 December 2026)

- **Slack alerts app.** `integrations/slack` is a Bolt for JavaScript app ("Evenlane alerts") that runs
  as its own Railway service. The hub posts each operator alert to it over Railway's private network with
  a shared bearer token, and the bot posts it to the alerts channel. Delivery checked live with
  `POST /api/ops/alert-test`.
- The hub accepts plain-http alert targets only on `*.railway.internal`, and sends
  `EVENLANE_ALERT_WEBHOOK_TOKEN` only to such generic targets, never to Slack or Discord webhooks.

## 1.2.0 (29 December 2026)

- **Evidence in the repository.** `npm run evidence` writes `docs/testnet-evidence.md` from the live hub
  and CKB testnet: the nodes, the channel and its funding transaction (checked on chain), and every
  payment with its hash and a re-checked payment secret. New operator route `GET /api/ops/evidence`.
- **Live checks.** `npm run live:api` (a share paid in two parts through the API) and `npm run live:phone`
  (a part payment from the pay sheet in a phone browser, proof verified, screenshots) run against the
  hosted app and log every run to `docs/live-checks.md`.
- **Alerts for Slack and Discord.** Each gets only the fields it understands; `POST /api/ops/alert-test`
  sends a test message and reports delivery.
- **Own-node tabs.** A tab chooses how it settles: on everyone's own Fiber node (non-custodial; the hub only
  checks invoices and secrets) or on the hub's nodes. Hub tabs refuse member nodes; someone who is owed
  cannot disconnect.
- **Partial payments.** A share can be paid in parts; the app shows what is paid and what is left, and the
  limits say how much can be paid now. Settle up walks through every share you owe.
- **Stuck-payment alerts.** Stuck payments (including ones the node keeps reporting in flight),
  overpayments, late successes and failed rebalances are logged, sent to a webhook and listed for the
  operator. Operator routes to list and archive test tabs.
- **Web fixes from a live-site review.** Accessible dialogs and menu, page titles and headings, a bad
  invite page, the join code shown on its own, contrast, reduced motion, and five layout bugs on phones.
- **Operations.** The hub serves before it contacts the nodes; sweeps run one at a time; the fnn binary is
  checked against its SHA-256; node state moves only after a matching checksum; the old node bundle is
  removed.

## 1.1.0 (18–19 December 2026)

- Payment proof from the receiving node's secret, checked in the browser at `/proof/<hash>`.
- Channel rebalancing back toward the paying node.
- The two Fiber nodes moved to their own Railway service, with RPC auth, boot backups and encrypted
  off-volume copies.
- Landing page, menu and information pages; the Netlify frontend; real network stats.
- The simulated payment mode removed: the hub refuses to start without two real nodes.
- Demo video re-recorded from the live app.

## 1.0.0 (18 December 2026)

- Ledger (exact splits, netting, offsets), Fiber port for fnn v0.10.1, hub with an append-only event log,
  and the phone-first web app.
- First live testnet payment through the hub; hosted demo on Railway.
- Fixes from the first audit and an independent review: never paying twice on an unclear outcome,
  checking a payment on the node that sent it, proxy-aware rate limits.
