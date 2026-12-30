// Own-node tabs (non-custodial): the creditor's own node invoices, the debtor's own node pays,
// and the hub only checks the invoice and the payment secret.
import { testStore } from "./test-store.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeFiberPort } from "../../../packages/fiber-port/test/fake-port.ts";
import { buildApp } from "../src/app.ts";
import { Store } from "../src/store.ts";

const ADA_NODE = "02" + "ad".repeat(32);

function setup(opts: { settlement?: "organizer" | "any" } = {}) {
  const port = new FakeFiberPort();
  const store = testStore();
  const app = buildApp({ store, port, pollMs: 1, pollTimeoutMs: 20, ...opts });
  const call = async (method: string, url: string, body?: unknown, token?: string) => {
    const res = await app.inject({ method: method as any, url, payload: body as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.statusCode, body: res.json() as any };
  };
  return { port, store, call };
}

/** An own-node tab: Ada (organizer) connects her node; Bao owes her 1 CKB. */
async function tab(s: ReturnType<typeof setup>) {
  const c = await s.call("POST", "/api/trips", { name: "T", displayName: "Ada", settlement: "own" });
  assert.equal(c.body.trip.settlement, "own");
  const t = c.body.trip.id;
  const b = await s.call("POST", "/api/trips/join", { joinCode: c.body.trip.joinCode, displayName: "Bao" });
  const set = await s.call("POST", `/api/trips/${t}/members/me/fiber-node`, { fiberPubkey: ADA_NODE }, c.body.token);
  assert.equal(set.status, 200);
  await s.call("POST", `/api/trips/${t}/receipts`, { totalMinor: "200000000", memo: "x", splitMode: "equal" }, c.body.token);
  const v = await s.call("GET", `/api/trips/${t}`, undefined, b.body.token);
  return { t, ada: c.body.token, bao: b.body.token, baoId: b.body.member.id, ob: v.body.obligations[0] };
}

test("a share owed to someone with their own node settles node to node, with the hub only checking", async () => {
  const s = setup();
  const { t, ada, bao, ob } = await tab(s);
  // The hub's own nodes are not used for this share.
  const viaHub = await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/pay`, {}, bao);
  assert.equal(viaHub.status, 409);
  assert.equal(viaHub.body.error, "OWN_NODES");
  assert.equal((await s.store.payments(t)).length, 0);

  const inv = s.port.issue("100000000", ADA_NODE); // Ada's node makes the invoice and keeps the secret
  assert.equal((await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/invoice`, { invoice: inv.invoiceAddress }, bao)).body.error, "NOT_CREDITOR");
  const posted = await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/invoice`, { invoice: inv.invoiceAddress }, ada);
  assert.equal(posted.status, 201);
  const p = posted.body.payment;
  assert.equal(p.mode, "direct");
  assert.equal(p.status, "pending");
  assert.equal(p.payerNode, null);

  // A wrong secret is refused; the real one (learned by Bao's node when it paid) settles the share.
  assert.equal((await s.call("POST", `/api/trips/${t}/payments/${p.id}/proof`, { preimage: "0x" + "00".repeat(32) }, bao)).body.error, "BAD_PREIMAGE");
  const done = await s.call("POST", `/api/trips/${t}/payments/${p.id}/proof`, { preimage: inv.preimage }, bao);
  assert.equal(done.status, 200);
  assert.equal(done.body.payment.status, "succeeded");
  assert.equal(done.body.payment.proofBy, "payer");
  assert.equal(done.body.payment.feeMinor, null);
  const v = await s.call("GET", `/api/trips/${t}`, undefined, bao);
  assert.equal(v.body.obligations[0].status, "paid");

  const proof = await s.call("GET", `/api/proof/${inv.paymentHash}`);
  assert.equal(proof.body.custody, "member");
  assert.equal(proof.body.proofBy, "payer");
  // Not the hub's money: it does not count against the hub's spending caps.
  assert.equal((await s.store.spentSince("1970-01-01T00:00:00.000Z")), 0n);
});

test("invoices that don't match the share, the network or the connected node are refused", async () => {
  const s = setup();
  const { t, ada, ob } = await tab(s);
  const post = (invoice: string) => s.call("POST", `/api/trips/${t}/obligations/${ob.id}/invoice`, { invoice }, ada);
  assert.equal((await post(s.port.issue("100000001", ADA_NODE).invoiceAddress)).body.error, "AMOUNT_MISMATCH");
  assert.equal((await post(s.port.issue("100000000", "03" + "ee".repeat(32)).invoiceAddress)).body.error, "NOT_YOUR_NODE");
  assert.equal((await post("fibt1nosuchinvoice00000000000")).body.error, "BAD_INVOICE");
  const good = s.port.issue("100000000", ADA_NODE).invoiceAddress;
  assert.equal((await post(good)).status, 201);
  assert.equal((await post(s.port.issue("100000000", ADA_NODE).invoiceAddress)).body.error, "PAYMENT_PENDING");
});

test("a cancelled invoice that was paid anyway still settles when the secret is handed in", async () => {
  const s = setup();
  const { t, ada, bao, ob } = await tab(s);
  const inv = s.port.issue("100000000", ADA_NODE);
  const p = (await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/invoice`, { invoice: inv.invoiceAddress }, ada)).body.payment;
  const c = await s.call("POST", `/api/trips/${t}/payments/${p.id}/cancel`, {}, ada);
  assert.equal(c.body.payment.status, "failed");
  // The same invoice cannot be posted again...
  assert.equal((await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/invoice`, { invoice: inv.invoiceAddress }, ada)).body.error, "INVOICE_USED");
  // ...but if Bao had already paid it, his secret is still recorded and settles the share.
  const late = await s.call("POST", `/api/trips/${t}/payments/${p.id}/proof`, { preimage: inv.preimage }, bao);
  assert.equal(late.body.payment.status, "succeeded");
  assert.equal((await s.call("GET", `/api/trips/${t}`, undefined, bao)).body.obligations[0].status, "paid");
});

test("organizer mode routes guest debts through the organizer in hub tabs only; own-node tabs pay directly", async () => {
  const s = setup({ settlement: "organizer" });
  for (const settlement of ["hub", "own"] as const) {
    const c = await s.call("POST", "/api/trips", { name: "T", displayName: "Ada", settlement });
    const t = c.body.trip.id;
    const b = await s.call("POST", "/api/trips/join", { joinCode: c.body.trip.joinCode, displayName: "Bao" });
    const d = await s.call("POST", "/api/trips/join", { joinCode: c.body.trip.joinCode, displayName: "Cho" });
    const receipt = { totalMinor: "300", memo: "x", splitMode: "equal", participants: [b.body.member.id, d.body.member.id] };
    const r = await s.call("POST", `/api/trips/${t}/receipts`, receipt, b.body.token);
    assert.equal(r.status, 201);
    const organizer = c.body.member.id;
    const touchesOrganizer = r.body.obligations.every((o: any) => o.fromMemberId === organizer || o.toMemberId === organizer);
    // Hub tab: Cho owes Ada, Ada owes Bao. Own-node tab: Cho owes Bao directly.
    assert.equal(touchesOrganizer, settlement === "hub");
  }
});

test("a hub tab never takes a member's node, so nobody is stranded", async () => {
  const s = setup({ settlement: "organizer" });
  const c = await s.call("POST", "/api/trips", { name: "T", displayName: "Ada" });
  const t = c.body.trip.id;
  const b = await s.call("POST", "/api/trips/join", { joinCode: c.body.trip.joinCode, displayName: "Bao", fiberPubkey: "03" + "bb".repeat(32) });
  assert.equal(b.body.member.fiberPubkey, null);
  assert.equal((await s.call("POST", `/api/trips/${t}/members/me/fiber-node`, { fiberPubkey: ADA_NODE }, c.body.token)).body.error, "HUB_TAB");
  assert.equal((await s.call("POST", `/api/trips/${t}/obligations/x/invoice`, { invoice: s.port.issue("1", ADA_NODE).invoiceAddress }, c.body.token)).body.error, "HUB_TAB");
});

test("in an own-node tab, someone who is still owed cannot disconnect their node", async () => {
  const s = setup();
  const { t, ada } = await tab(s);
  assert.equal((await s.call("POST", `/api/trips/${t}/members/me/fiber-node`, { fiberPubkey: null }, ada)).body.error, "OWED_SHARES");
  // Switching to another node is fine while no invoice is open.
  assert.equal((await s.call("POST", `/api/trips/${t}/members/me/fiber-node`, { fiberPubkey: "03" + "cc".repeat(32) }, ada)).status, 200);
});

test("an invoice for part of a share settles that part; the rest stays open", async () => {
  const s = setup();
  const { t, ada, bao, ob } = await tab(s);
  const inv = s.port.issue("40000000", ADA_NODE);
  const p = (await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/invoice`, { invoice: inv.invoiceAddress }, ada)).body.payment;
  assert.equal(p.amountMinor, "40000000");
  await s.call("POST", `/api/trips/${t}/payments/${p.id}/proof`, { preimage: inv.preimage }, bao);
  const v = await s.call("GET", `/api/trips/${t}`, undefined, bao);
  assert.equal(v.body.obligations[0].status, "open");
  assert.equal(v.body.obligations[0].settledMinor, "40000000");
  assert.equal(v.body.limits, undefined); // own-node tabs have no hub limits
});

test("the proof page says when the person paid confirmed it, rather than the payer's node", async () => {
  const s = setup();
  const { t, ada, ob } = await tab(s);
  const inv = s.port.issue("100000000", ADA_NODE);
  const p = (await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/invoice`, { invoice: inv.invoiceAddress }, ada)).body.payment;
  await s.call("POST", `/api/trips/${t}/payments/${p.id}/proof`, { preimage: inv.preimage }, ada);
  const proof = await s.call("GET", `/api/proof/${inv.paymentHash}`);
  assert.equal(proof.body.proofBy, "payee");
  assert.equal(proof.body.invoiceAddress, undefined);
});

test("a node can't be swapped while an invoice from it is open, and the key is validated", async () => {
  const s = setup();
  const { t, ada, ob } = await tab(s);
  assert.equal((await s.call("POST", `/api/trips/${t}/members/me/fiber-node`, { fiberPubkey: "xyz" }, ada)).status, 400);
  await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/invoice`, { invoice: s.port.issue("100000000", ADA_NODE).invoiceAddress }, ada);
  assert.equal((await s.call("POST", `/api/trips/${t}/members/me/fiber-node`, { fiberPubkey: null }, ada)).body.error, "OPEN_INVOICE");
});

test("replaying the event log rebuilds direct payments exactly", async () => {
  const s = setup();
  const { t, ada, bao, ob } = await tab(s);
  const inv = s.port.issue("100000000", ADA_NODE);
  const p = (await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/invoice`, { invoice: inv.invoiceAddress }, ada)).body.payment;
  await s.call("POST", `/api/trips/${t}/payments/${p.id}/proof`, { preimage: inv.preimage }, ada);
  const before = (await s.store.snapshot());
  await s.store.rebuildProjection();
  assert.deepEqual((await s.store.snapshot()), before);
});

test("with hub-node tabs off (mainnet), only own-node tabs start and old hub tabs send nothing", async () => {
  const on = setup();
  const old = await on.call("POST", "/api/trips", { name: "T", displayName: "Ada" });
  // The same store under a hub with hub-node tabs off.
  const store = on.store;
  const app = buildApp({ store, port: new FakeFiberPort(), pollMs: 1, pollTimeoutMs: 20, hubTabs: false });
  const call = async (method: string, url: string, body?: unknown, token?: string) => {
    const res = await app.inject({ method: method as any, url, payload: body as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.statusCode, body: res.json() as any };
  };
  assert.equal((await call("GET", "/api/health")).body.hubTabs, false);
  const hub = await call("POST", "/api/trips", { name: "T", displayName: "Ada" });
  assert.equal(hub.status, 403);
  assert.equal(hub.body.error, "HUB_TABS_OFF");
  assert.equal((await call("POST", "/api/trips", { name: "T", displayName: "Ada", settlement: "own" })).status, 201);
  const t = old.body.trip.id;
  const b = await call("POST", "/api/trips/join", { joinCode: old.body.trip.joinCode, displayName: "Bao" });
  await call("POST", `/api/trips/${t}/receipts`, { totalMinor: "200000000", memo: "x", splitMode: "equal" }, old.body.token);
  const ob = (await call("GET", `/api/trips/${t}`, undefined, b.body.token)).body.obligations[0];
  const pay = await call("POST", `/api/trips/${t}/obligations/${ob.id}/pay`, {}, b.body.token);
  assert.equal(pay.status, 403);
  assert.equal(pay.body.error, "HUB_TABS_OFF");
  assert.equal((await store.pendingPaymentsForTrip(t)).length, 0);
  assert.equal((await call("GET", `/api/trips/${t}`, undefined, b.body.token)).body.obligations[0].status, "open");
});
