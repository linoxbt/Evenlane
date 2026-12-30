# Test results

Written by `pnpm verify` (`scripts/verify.mjs`). Run it again to refresh this file; don't edit it by hand.

| | |
| --- | --- |
| Result | all checks pass |
| Tests | 115 / 115 pass |
| Run | 2026-12-30 01:42 UTC, commit `1afb537`, Node v22.23.5, 6.5 s |

Live checks against the hosted app and the testnet are in [live-checks.md](live-checks.md) and
[testnet-evidence.md](testnet-evidence.md); they need the ops token, so `pnpm verify` doesn't run them.

## Steps

| Step | Result | Time | Detail |
| --- | --- | --- | --- |
| Typecheck (hub, packages, web) | pass | 0.5 s |  |
| App tests (money rules, Fiber adapter, hub) | pass | 3.9 s | 102/102 tests pass in 13 files |
| Web app build | pass | 1.1 s |  |
| Slack app lint | pass | 0.1 s |  |
| Slack app tests | pass | 0.2 s | 13/13 tests pass in 3 files |
| Dependency audit (app) | pass | 0.4 s | 0 vulnerabilities in production dependencies |
| Dependency audit (Slack app) | pass | 0.4 s | 0 vulnerabilities in production dependencies |

## App tests (money rules, Fiber adapter, hub)

### `packages/fiber-port/test/fiber-port.test.ts` (4/4)

| | Test | Time |
| --- | --- | --- |
| pass | fake adapter (test double): 0x hashes, immediate success, amount check | 7 ms |
| pass | channel state normalization (§11.4) | 0 ms |
| pass | payment status mapping (§11.8) | 0 ms |
| pass | member node map and currency | 1 ms |

### `packages/fiber-port/test/live.test.ts` (16/16)

| | Test | Time |
| --- | --- | --- |
| pass | createInvoice lets the payee node generate the secret, and returns the node's hash and payee key | 27 ms |
| pass | createInvoice retries once with final_cltv when the field is unknown, and failures are notSent | 1 ms |
| pass | payInvoice refuses a mismatched amount or currency before sending | 1 ms |
| pass | send_payment refused and no session on the node -> PAYMENT_REJECTED, notSent, no URL in the public message | 2 ms |
| pass | send_payment unclear (transport failure) -> pending, never thrown as not sent | 1 ms |
| pass | send_payment errored but the node has a session -> its real status is returned | 1 ms |
| pass | getPayment maps status and hex fee; unknown hash -> PAYMENT_NOT_FOUND; node text is sanitized | 1 ms |
| pass | review H1: a payment is checked on the node that sent it; not-found counts only from that same node | 4 ms |
| pass | checkRoute: unbound, cap, not ready, insufficient balance, ok | 1 ms |
| pass | the member map file is re-read only when it changes | 1 ms |
| pass | auto binding: unmapped members fall back to autoRole; two guests on one node get SAME_NODE | 1 ms |
| pass | there is no simulated mode: FIBER_MODE=mock and missing RPC addresses are refused | 0 ms |
| pass | parseInvoice reads amount, hash, payee key and expiry; a node parse error is BAD_INVOICE | 1 ms |
| pass | rebalance pays a payer-node invoice from the payee node when the payer side is low | 2 ms |
| pass | rebalance tops up the payee node from the payer node when the payee side is low | 1 ms |
| pass | rebalance does nothing while the payer side holds enough | 1 ms |

### `packages/ledger/test/ledger.test.ts` (12/12)

| | Test | Time |
| --- | --- | --- |
| pass | splitEqual 10 CKB across ada/bao/cho matches spec §7.2 | 1 ms |
| pass | splitEqual sum equals total | 1 ms |
| pass | obligations drop the payer's own share (§7.2) | 0 ms |
| pass | netting matches spec §7.3 | 0 ms |
| pass | netting ties emit nothing and paid obligations are ignored | 0 ms |
| pass | exact split validation (§7.5) | 0 ms |
| pass | settle takes part or all of what is left, never more and never zero | 0 ms |
| pass | hex conversions (§12) | 0 ms |
| pass | display formatting and parsing never use floats | 0 ms |
| pass | offsets cancel two-way debt so what is left to pay equals the net view | 1 ms |
| pass | offsets skip locked obligations and a reversing receipt cancels fully | 0 ms |
| pass | routing through the organizer keeps every balance and leaves no guest-to-guest debt | 0 ms |

### `apps/hub/test/direct.test.ts` (11/11)

| | Test | Time |
| --- | --- | --- |
| pass | a share owed to someone with their own node settles node to node, with the hub only checking | 175 ms |
| pass | invoices that don't match the share, the network or the connected node are refused | 19 ms |
| pass | a cancelled invoice that was paid anyway still settles when the secret is handed in | 16 ms |
| pass | organizer mode routes guest debts through the organizer in hub tabs only; own-node tabs pay directly | 15 ms |
| pass | a hub tab never takes a member's node, so nobody is stranded | 10 ms |
| pass | in an own-node tab, someone who is still owed cannot disconnect their node | 29 ms |
| pass | an invoice for part of a share settles that part; the rest stays open | 29 ms |
| pass | the proof page says when the person paid confirmed it, rather than the payer's node | 26 ms |
| pass | a node can't be swapped while an invoice from it is open, and the key is validated | 14 ms |
| pass | replaying the event log rebuilds direct payments exactly | 14 ms |
| pass | with hub-node tabs off (mainnet), only own-node tabs start and old hub tabs send nothing | 30 ms |

### `apps/hub/test/fiber-transfer.test.ts` (3/3)

| | Test | Time |
| --- | --- | --- |
| pass | node state moves exactly once and the source can never start again | 391 ms |
| pass | a receiver that drops mid-transfer leaves the source for a retry | 2285 ms |
| pass | the source is retired only on a matching confirmation; a wrong checksum keeps it | 294 ms |

### `apps/hub/test/http.test.ts` (4/4)

| | Test | Time |
| --- | --- | --- |
| pass | create, join, receipt, pay against the fake Fiber; second pay is ALREADY_PAID | 158 ms |
| pass | auth and validation errors | 22 ms |
| pass | replay rebuilds the projection exactly | 26 ms |
| pass | live-style errors: unbound node -> 409, pending -> 202 then sweeper settles | 47 ms |

### `apps/hub/test/limits.test.ts` (6/6)

| | Test | Time |
| --- | --- | --- |
| pass | organizer mode: a guest's receipt shared with other guests settles through the organizer | 156 ms |
| pass | default mode allows guest-to-guest splits | 13 ms |
| pass | per-tab daily cap refuses a payment that would go over it; nothing is started | 24 ms |
| pass | hub-wide daily budget counts every tab | 18 ms |
| pass | pay route has its own hourly limit per client | 15 ms |
| pass | settled payments carry a settle time, and stats use it; people who left are not counted | 19 ms |

### `apps/hub/test/node-log-watch.test.ts` (3/3)

| | Test | Time |
| --- | --- | --- |
| pass | parses fnn's coloured ERROR lines and ignores the rest | 2 ms |
| pass | sends one alert per module per hour, with the ops token | 17 ms |
| pass | never throws: an unreachable hub or a missing token only skips the alert | 0 ms |

### `apps/hub/test/partial-alerts.test.ts` (17/17)

| | Test | Time |
| --- | --- | --- |
| pass | a share can be paid in parts; each part settles only itself | 184 ms |
| pass | spending limits are shown to people and say how much can be paid now | 25 ms |
| pass | a payment the node keeps reporting in flight is flagged, alerted once, and listed for the operator | 26 ms |
| pass | two sweeps at once do not double up | 54 ms |
| pass | the operator can archive a test tab: it leaves the public counts and can no longer be joined | 23 ms |
| pass | people see plain messages for bad input | 22 ms |
| pass | alerts go to a generic webhook as JSON with text and content, once per hour per payment | 26 ms |
| pass | Slack gets only text, Discord only content; the test alert reports delivery | 12 ms |
| pass | operator evidence lists every payment and the nodes' report, and the alert test runs; both need the token | 27 ms |
| pass | the Slack app on Railway's private network gets the alert with the shared bearer token; other plain http is refused | 17 ms |
| pass | a failed delivery is retried until it gets through | 50 ms |
| pass | when every attempt fails the alert is logged as not delivered | 51 ms |
| pass | when the Slack app is down the hub posts straight to Slack with the bot token | 12 ms |
| pass | the watchdog reports a silent Slack app after two failed health checks, straight to Slack | 11 ms |
| pass | the hourly limit survives a restart, and a short shared token turns the webhook off | 14 ms |
| pass | node errors and Railway deploy failures become alerts; both routes are protected | 38 ms |
| pass | alert text leaves out the internal key and empty fields | 11 ms |

### `apps/hub/test/payments.test.ts` (19/19)

| | Test | Time |
| --- | --- | --- |
| pass | audit #1: an unclear send_payment outcome stays pending, blocks a retry, and pays once | 220 ms |
| pass | audit #2: two Pay requests at once send one payment | 117 ms |
| pass | audit #3: the sweeper does not race the pay flow; the flow reports the real result | 46 ms |
| pass | audit #3b: writing the node's answer twice is harmless, and a late success is kept as an overpayment | 30 ms |
| pass | audit #4: a hash the payer node never saw fails only after the grace period; node errors are logged, not swallowed | 42 ms |
| pass | audit: node URLs never reach the client, in errors or in stored payments | 43 ms |
| pass | audit: amounts above u128 and oversized share lists are rejected | 26 ms |
| pass | audit: debts both ways cancel, so Pay charges the netted amount; replay agrees | 18 ms |
| pass | audit: no offset touches a share whose payment is in flight | 86 ms |
| pass | audit: equal split over chosen participants; strangers rejected | 32 ms |
| pass | audit: leaving a tab, member cap, join preview gives the trip id | 68 ms |
| pass | audit: the trip view is versioned (304 when unchanged) and API answers are not cached | 22 ms |
| pass | audit: security headers and rate limiting | 20 ms |
| pass | audit: a crash before the invoice is abandoned after 5 minutes, not before | 24 ms |
| pass | review H1: a payment inferred as never sent is re-checked, and a late success is recorded (as an overpayment if re-paid) | 32 ms |
| pass | review M2: a payment that cannot be checked for too long is flagged for the operator, stays locked, and can be resolved | 26 ms |
| pass | review L3/L4: a share being paid is listed on its own; Pay charges only the confirmed amount | 36 ms |
| pass | review M1: a forged X-Forwarded-For does not get around the rate limit | 35 ms |
| pass | rate limits count per CLIENT_IP_HEADER address when set (Railway's x-real-ip) | 13 ms |

### `apps/hub/test/proof.test.ts` (3/3)

| | Test | Time |
| --- | --- | --- |
| pass | a settled payment stores the payer node's secret and serves a checkable proof | 159 ms |
| pass | a preimage that does not match the hash is not stored | 15 ms |
| pass | the operator freeze switch refuses new payments and sends nothing | 15 ms |

### `apps/hub/test/retry-race.test.ts` (1/1)

| | Test | Time |
| --- | --- | --- |
| pass | a retry does not send after an earlier attempt settles the share mid-flight | 150 ms |

### `apps/hub/test/s3-put.test.ts` (3/3)

| | Test | Time |
| --- | --- | --- |
| pass | SigV4 test suite: get-vanilla | 3 ms |
| pass | S3 docs: PUT object example, with an encoded key | 1 ms |
| pass | object URLs for both bucket URL styles | 0 ms |

## Slack app tests

### `integrations/slack/tests/alerts.spec.js` (6/6)

| | Test | Time |
| --- | --- | --- |
| pass | checks the bearer token in constant time | 1 ms |
| pass | formats an alert with a bold title and the details below | 0 ms |
| pass | posts an authorized alert to the channel | 27 ms |
| pass | refuses a missing or wrong token, bad JSON and an empty alert | 12 ms |
| pass | reports a Slack failure as 502 and answers health checks | 6 ms |
| pass | refuses alerts when ALERT_TOKEN is shorter than 32 characters | 10 ms |

### `integrations/slack/tests/events/app-home-opened.spec.js` (4/4)

| | Test | Time |
| --- | --- | --- |
| pass | publishes the status view to the user who opened the Home tab | 3 ms |
| pass | ignores the Messages and About tabs | 0 ms |
| pass | logs a failed publish instead of throwing | 1 ms |
| pass | says when no alert has been posted and when the channel is missing | 0 ms |

### `integrations/slack/tests/status.spec.js` (3/3)

| | Test | Time |
| --- | --- | --- |
| pass | is unhealthy before the first Slack connection | 1 ms |
| pass | stays healthy during a short reconnect, then reports the outage | 0 ms |
| pass | counts posted and refused alerts and keeps the last one | 1 ms |
