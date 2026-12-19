# Evenlane: who it's for and why Fiber

**Who.** Groups who keep settling up with each other: flatmates splitting rent and groceries, friends on a trip, a club that pays for shared kit. They already trust each other. Their problem is not "who owes what" (spreadsheets and bill-splitting apps solve that) but the last step: actually paying, in exact amounts, across banks, currencies and borders.

**What they get.** One person pays the merchant and adds the receipt. Evenlane splits it exactly to the smallest unit, with no rounding drift (the remainder goes to a fixed member, so the shares always add up to the receipt). Each person sees what they owe, netted against what they are owed, and pays their share with one tap. Each share settles as a Fiber payment over a payment channel. Members can connect their own Fiber node and be paid node to node, with no custody; members without one use two shared testnet nodes run by the hub.

**How they find it.** The share link is the acquisition loop. Every receipt has one payer and several debtors, and the payer sends everyone a `/j/<code>` link to join. One active user brings two to five more for every tab. Every completed payment shows a payment hash both sides can check, so the product shows its own proof.

**Why a Fiber channel beats a bank request.**
- *No pooled balance.* The app never holds anyone's money: it moves node to node, so there is no pooled wallet to hack and no payout queue. (Today's demo hub still drives both demo nodes; member-held keys are roadmap item 3.)
- *Both sides see the same payment.* A settled share has a Fiber payment hash both people see, so nobody needs to send a "did you get it?" message. (The payee's node creates the secret behind it, so revealing that secret proves the payee was paid; anyone can check it on the proof page.)
- *Small, frequent shares are cheap once a channel exists.* Paying 3.33 CKB for a coffee split costs essentially nothing, settles in seconds, and works the same between people in different countries.
- *Honest limit:* opening a channel is an on-chain transaction and locks a ~99 CKB reserve. That is a bad deal for one dinner with strangers and a good one for groups who settle every week. That is why we target repeat groups.

**Market.** Bill splitting is a proven consumer category. Splitwise-style apps have tens of millions of users, and none of them settle the debt. They hand you off to a bank, PayPal or a local wallet, and that hand-off breaks across borders. Evenlane is the "settle" button those apps are missing, built on a rail that works the same everywhere.

**Roadmap.**
1. Pay a whole net balance in one Fiber payment. (Two-way debts already cancel automatically; what remains is paid one share at a time.)
2. Multi-hop routing through public Fiber nodes, so group members only need one channel each, not a channel with each other.
3. A browser or mobile Fiber wallet, so paying node to node needs no command line. (Node-to-node mode works today for members who run fnn; see SUBMISSION.md.)
4. Stablecoin tabs (RUSD on Fiber) so amounts don't move with the CKB price.
5. Recurring tabs (rent, subscriptions) and an agent/MCP interface so assistants can add receipts and settle on a user's behalf.
