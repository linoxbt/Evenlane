# CKBoost answers: draft, one section per form field

The quest says unedited AI-written answers score poorly. Treat this as a fact sheet to rewrite in your own words.
Everything marked **[YOU]** needs facts only you have. Don't submit a bracket as it stands; if you have nothing for it, say so plainly.

Links you can paste:
- App: https://evenlane.netlify.app
- Code: https://github.com/linoxbt/evenlane
- Video: [YOU: YouTube or Drive link to docs/evenlane-demo.mp4]
- Live payment proof (hashes, channel, nodes): https://github.com/linoxbt/evenlane/blob/main/docs/demo-notes.md
- Live network page (latest payment hashes): https://evenlane.netlify.app/network

---

## 1. Team update

[YOU] Each member's name, what they did on Evenlane, and how your skills fit together. If you worked alone, write "N/A" and say who you would bring on next (for example a designer, or someone to run user tests with real groups).

## 2. Team name

[YOU] Your team name, or "N/A".

## 3. Project overview

Evenlane is a shared tab for groups who keep paying for each other: friends on a trip, flatmates, clubs. One person pays the bill and adds the receipt. Evenlane splits it exactly (to one shannon), cancels debts that run both ways, and each person settles their share with one tap as a real Fiber payment on CKB. There's no sign-up: you join a tab from an invite link or a short code. It's live on CKB testnet at https://evenlane.netlify.app.

## 4. Problem or pain point

Working out who owes what is solved; spreadsheets and bill-splitting apps do it. The painful part is the last step, actually paying. Those apps stop at a number and send you to a bank transfer, PayPal or a local wallet. That's slow, it often costs a fee, it doesn't work for small amounts, and it breaks when the group spans countries or currencies. So people round amounts, chase each other in group chats, or quietly absorb the cost.

[YOU] Add one or two real examples from your own life or from people you asked (a trip, a shared flat). Concrete stories score better than general claims.

## 5. Value proposition

Settle a shared bill in seconds, for the exact amount, with anyone in the group, wherever they are. No chasing, no rounding, no bank in the middle.

## 6. Target audience

Groups who settle with each other again and again: flatmates, friends who travel together, sports and hobby clubs, small teams sharing costs. They already trust each other and settle often, so one Fiber channel pays for itself over many small payments.

Not for:
- one-off payments between strangers (opening a channel is an on-chain step with a reserve)
- businesses taking customer payments
- anyone who needs fiat today

The first users are crypto-native groups who already hold CKB: hackathon teams, DAO contributors, people travelling to events.

## 7. Market research and size

[YOU] Say what research you actually did: who you spoke to, how many people, and what they said. If you did none during the hackathon, say so and describe the plan.

Sizing method: state your own numbers and where they come from.
- **TAM:** people who regularly split costs with a group. Use a published user count for bill-splitting apps, and cite your source.
- **SAM:** the part of that market that could settle in crypto today: people who already hold a wallet and split costs with other crypto users.
- **SOM:** what Evenlane could reach in the first year through CKB and Fiber communities and wallet partners. Work it out bottom-up: number of groups × average group size × payments per month.

Proof links: upload any interview notes or survey results to GitHub or Drive and link them here (no screenshots in the form).

## 8. Competition and differentiation

- **Today's options:**
  - bill-splitting apps, which track but don't settle
  - bank transfers and payment apps, which settle but are local and charge fees on small or cross-border amounts
  - sending tokens on-chain, which costs a fee each time and takes minutes
- **Why now:** Fiber makes small, instant, near-free payments practical on CKB, and its testnet is usable today.
- **What's hard to copy:**
  - the full loop of exact splits, automatic offsets and one-tap settlement over a payment channel
  - safety rules that stop the same share being paid twice, even when connections drop
  - each tab bringing new people in through its invite link

## 9. Product-market fit

- **Assumptions:**
  - Groups that already split costs weekly will keep using a tool that settles too, because settling is the part they dislike.
  - The invite link pulls the whole group in.
- **Signals to measure, beyond incentives:**
  - tabs with more than one receipt
  - share of debts settled within a day
  - groups that open a second tab
  - weekly active groups

[YOU] Add anything you observed while people used the demo.

## 10. Validation and traction

What's real today:
- The app is live on CKB testnet and makes real Fiber payments.
  - Payments made during the build are listed with their hashes in docs/demo-notes.md, all confirmed `Success` by the payer node.
  - The live count is on https://evenlane.netlify.app/network.
- The full flow works end to end: create a tab, join by link or code, add receipts, see automatic offsets, pay a share, see the payment hash.

[YOU] Add any real users who tried it: how many, what they did, and what they said.

## 11. User experience, onboarding and go-to-market

- **Onboarding:**
  1. Tap "Start a tab", name the trip and your name.
  2. Send the invite link.
  3. Friends open it and type their name; no account and no password.
  4. Add a receipt, choose who shares it, and each person taps Pay.
- **Ease of use:** the app works on a phone. The pay screen shows the exact amount before sending, and progress while the payment goes through.
- **Go-to-market:**
  - start with CKB and Fiber community groups and hackathon teams
  - grow through the invite link
  - partner with Fiber wallets so "settle with Evenlane" is one tap from a wallet people already use

[YOU] Name the specific communities or events you'll start with.

## 12. Revenue model and sustainability

This is a plan, not tested:
- a free tier for small groups
- a small optional fee on settled volume, or a paid plan for clubs and recurring tabs (rent, subscriptions)
- once Evenlane routes payments, the routing fees its own Fiber node earns

Costs are low: one server and the node infrastructure. No token incentives are assumed.

[YOU] Add your own assumptions about margins or what acquiring a user would cost.

## 13. Fiber use and system design

Every settled share is a real Fiber payment, which is what makes small exact shares practical: no on-chain fee per payment, and settlement in seconds.

Flow when someone taps Pay:
1. The hub checks there's a ready channel with enough balance (`list_channels`).
2. The creditor's node creates an invoice for the exact share (`new_invoice`, currency `Fibt`).
3. The paying node checks the invoice amount and currency before sending (`parse_invoice`).
4. It pays (`send_payment`).
5. The hub confirms the result on that same node (`get_payment`) and marks the share paid.

Safety rules:
- One payment in flight per share, enforced by the database.
- An unclear outcome stays pending until the node confirms it, so a retry can't pay twice.
- The amount the person confirmed is the only amount charged.

Honest limit: on the hosted demo, the hub runs two shared testnet nodes. The organizer is paid on one and guests pay from the other, so guests split only with the organizer. Spending limits stop one visitor emptying the channel.

Proof links: docs/demo-notes.md (node and channel details, payment hashes) and the video.

## 14. Technical implementation and roadmap

**Stack:** TypeScript, Node 22, Fastify, SQLite, React + Vite; Fiber node fnn v0.10.1 over JSON-RPC. The hub runs on Railway alongside both testnet nodes, and the web app is on Netlify. There are 57 automated tests, and CI runs them on every push.

**Works:**
- tabs, invites, equal and exact splits, and automatic offsets
- live Fiber payments on testnet with safe retries
- payment history, a public network page, and leaving a tab once settled

**Simplified, stated plainly:**
- The hosted demo uses two shared nodes that the hub controls, not one node per person.
- Guests split only with the organizer.
- There's one SQLite database.
- The payment secret is created by the hub, so the payment hash alone isn't proof to an outsider.

There is no simulated payment mode in the product.

**Next:**
1. One node or wallet per person, so the hub never holds node credentials.
2. Paying a whole net balance in one payment.
3. Multi-hop routing through public Fiber nodes.
4. Stablecoin tabs.
5. Recurring tabs.

## 15. Security, regulation and key risks

- **Custody:** in this demo the hub controls the testnet nodes. On mainnet that would make it custodial, which can bring money-transmission rules in many jurisdictions. Member-held keys are the fix and the top roadmap item.
- **Safeguards in place:**
  - Payments are never sent twice.
  - The exact amount is confirmed before sending.
  - Spending limits and rate limits.
  - Strict security headers.
  - A secret key per tab per device; the server stores only its hash.
  - Node keys are stored encrypted, and their key is kept outside the code.
- **Other risks:**
  - CKB price swings (stablecoin tabs address this)
  - channel liquidity running one way
  - losing the device that holds your tab key

[YOU] Name the jurisdictions you're aiming at, and where you'd want legal advice (for example money transmission or consumer-protection rules).
