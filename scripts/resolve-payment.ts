// Operator tool: resolve a payment the hub could not resolve on its own (flagged "needs operator").
// Check the payer node first (get_payment for the payment hash), then record what it says:
//   DATABASE_PATH=./data/evenlane.sqlite npx tsx scripts/resolve-payment.ts <paymentId> succeeded [feeShannons]
//   DATABASE_PATH=./data/evenlane.sqlite npx tsx scripts/resolve-payment.ts <paymentId> failed "<reason>"
// Safe to run while the hub is up: each change is one SQLite transaction on the same event log.
import { computeOffsets } from "@evenlane/ledger";
import { Store } from "../apps/hub/src/store.ts";

const [paymentId, outcome, extra] = process.argv.slice(2);
if (!paymentId || (outcome !== "succeeded" && outcome !== "failed")) {
  console.error("usage: resolve-payment.ts <paymentId> succeeded [feeShannons] | failed <reason>");
  process.exit(2);
}
const store = new Store(process.env.DATABASE_PATH ?? "./data/evenlane.sqlite");
const p = (await store.payment(paymentId));
if (!p) {
  console.error(`no payment ${paymentId}`);
  process.exit(1);
}
console.log(`payment ${p.id}: status=${p.status} amount=${p.amountMinor} hash=${p.paymentHash} node=${p.payerNode ?? "?"} error=${p.error ?? ""}`);
if (outcome === "succeeded") {
  if (p.status === "succeeded") {
    console.log("already succeeded; nothing to do");
    process.exit(0);
  }
  if (!p.paymentHash) {
    console.error("this payment never got an invoice, so it cannot have succeeded");
    process.exit(1);
  }
  const fee = extra ?? "0";
  if (!/^[0-9]+$/.test(fee)) {
    console.error("fee must be a whole number of shannons");
    process.exit(2);
  }
  await store.append(p.tripId, [{ type: "PaymentSettled", paymentId: p.id, paymentHash: p.paymentHash, feeMinor: fee }]);
} else {
  if (p.status !== "pending") {
    console.error(`only a pending payment can be marked failed (this one is ${p.status})`);
    process.exit(1);
  }
  if (!extra) {
    console.error("give a reason, e.g. \"payer node get_payment says Failed\"");
    process.exit(2);
  }
  await store.append(p.tripId, [{ type: "PaymentFailed", paymentId: p.id, error: `OPERATOR: ${extra}` }]);
}
// Same bookkeeping the hub does after a payment resolves: cancel debts that now run both ways.
const locked = new Set((await store.pendingPaymentsForTrip(p.tripId)).map((x) => x.obligationId));
const offsets = computeOffsets((await store.obligations(p.tripId)), locked);
if (offsets.length) (await store.append(p.tripId, [{ type: "ObligationsOffset", offsets }]));
const after = (await store.payment(p.id))!;
console.log(`now: status=${after.status} error=${after.error ?? ""}`);
await store.close();
