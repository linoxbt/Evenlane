# CKBoost final quest: answers to paste

Edit these into your own words before submitting.

## 1. Project pitch
Evenlane is a shared tab for trips, dinners and group costs where every share is settled as a real Fiber Network payment on CKB, not an IOU. It's for friend groups, travel crews and small communities who already split costs and are tired of chasing people. You add a receipt, Evenlane works out who owes whom, and each person pays their share in about two seconds with no fee, with a payment proof anyone can check.

## 2. Demo video
[YOUR YOUTUBE LINK]

The video walks through one full journey on the live site: create a tab, a friend joins through the invite link, add a receipt, see the netted balances, and pay a share. The payment step is a real Fiber payment on CKB testnet (1.83333333 CKB, hash 0x8dc7fac9…f515), not a simulation. Nothing in the video is mocked. Both Fiber nodes on the hosted demo are run by the Evenlane hub, which the video and the site say plainly.

## 3. Hosted demo and testing instructions
Live app: https://evenlane.netlify.app (API and two Fiber testnet nodes on Railway; testnet CKB only, no real money)

1. Open the site and tap **Launch app**, then **Start a tab**. Enter a tab name and your name.
2. Copy the invite link and open it in a second browser or a private window. Join as a second person.
3. As either person, add a receipt (for example 2 CKB, split equally).
4. As the guest, tap **Pay** on the share you owe. It settles over a real Fiber channel on CKB testnet in about 2 seconds.
5. Tap **Proof** next to the payment. The proof page checks in your browser that sha256 of the payment secret equals the payment hash. Example: https://evenlane.netlify.app/proof/0x5be6305daf220c7bf43a92e0af7a446ce69fcd8d8c6e609bd94bf99234c8c654
6. **Network** in the menu lists the latest real payments.

Limits on the hosted demo: members without their own node share two hub-run nodes, so they split with the organizer (or with members who connected a node). 20 CKB per payment, 60 CKB per tab per day.

Optional, for testers who run their own Fiber node (fnn) with a channel to each other: tap **Your Fiber node** in the tab and paste your node's public key. You are then paid straight to your node: the app shows the `new_invoice` call to run, the payer pays it from their own node with `send_payment`, and the payment secret is pasted back. Evenlane never holds that money.

## 4. What works now and what comes next
**Works today (all live on testnet):** tabs with invite links and no login; equal and exact splits; netted balances; one-tap payment of each share as a real Fiber payment (fnn v0.10.1, two nodes, a 2000 CKB channel); payment proof from the payee node's own secret, checked in the browser; rebalancing of the channel back to the paying node; boot-time backups of channel state, a restore guard and a payment pause switch; spending caps and rate limits; node-to-node payments for members who connect their own Fiber node (tested live between two independent nodes); the shared nodes running in their own service behind signed-token RPC auth, so app deploys don't restart them; 71 automated tests and CI.

**Not mocked, but limited:** members without their own node share two hub-run nodes, so for them the hub holds the funds (custodial) and they can only pay the organizer or members with a node. Connecting your own node today means running fnn and its RPC calls by hand.

**Next:**
1. A browser or mobile Fiber wallet, so node-to-node payments need no command line and become the default.
2. Off-site backups of channel state (scheduled volume backups need a paid Railway plan).
3. A new demo video with the current landing page.
4. Validate with real groups: [YOUR USER TESTING SINCE QUEST 2, or "we have not run user tests yet; that is the first step"].
