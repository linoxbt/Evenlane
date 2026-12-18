# Evenlane: who it's for and why Fiber

**Who.** Groups who keep settling up with each other: flatmates splitting rent and groceries, friends on a trip, a club that pays for shared kit. They already trust each other. Their problem is not "who owes what" (spreadsheets and bill-splitting apps solve that) but the last step: actually paying, in exact amounts, across banks, currencies and borders.

**What they get.** One person pays the merchant and adds the receipt. Evenlane splits it exactly to the smallest unit, with no rounding drift (the remainder goes to a fixed member, so the shares always add up to the receipt). Each person sees what they owe, netted against what they are owed, and pays their share with one tap. The payment goes straight from their Fiber node to the payer's node. Evenlane keeps the tab, not the money.

**How they find it.** The share link is the acquisition loop. Every receipt has one payer and several debtors, and the payer sends everyone a `/j/<code>` link to join. One active user brings two to five more for every tab. Every completed payment shows a payment hash both sides can check, so the product shows its own proof.

**Why a Fiber channel beats a bank request.**
- *No custody.* The app never holds a balance. Money moves peer to peer, so there is no wallet to hack and no payout queue.
- *The receipt is cryptographic.* A settled share has a payment hash whose preimage only the payee could reveal. Nobody needs to send a "did you get it?" message.
- *Small, frequent shares are cheap once a channel exists.* Paying 3.33 CKB for a coffee split costs essentially nothing, settles in seconds, and works the same between people in different countries.
- *Honest limit:* opening a channel is an on-chain transaction and locks a ~99 CKB reserve. That is a bad deal for one dinner with strangers and a good one for groups who settle every week. That is why we target repeat groups.

**Market.** Bill splitting is a proven consumer category. Splitwise-style apps have tens of millions of users, and none of them settle the debt. They hand you off to a bank, PayPal or a local wallet, and that hand-off breaks across borders. Evenlane is the "settle" button those apps are missing, built on a rail that works the same everywhere.

**Roadmap.**
1. Pay a whole net edge in one Fiber payment, not one receipt at a time.
2. Multi-hop routing through public Fiber nodes, so group members only need one channel each, not a channel with each other.
3. Member-held keys: each person's own node or wallet signs. The hub never holds node credentials (today's demo does; see SUBMISSION.md).
4. Stablecoin tabs (RUSD on Fiber) so amounts don't move with the CKB price.
5. Recurring tabs (rent, subscriptions) and an agent/MCP interface so assistants can add receipts and settle on a user's behalf.
