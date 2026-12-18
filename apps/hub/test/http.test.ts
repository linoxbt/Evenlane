import { test } from "node:test";
import assert from "node:assert/strict";
import { FiberError, type FiberPort } from "@evenlane/fiber-port";
import { FakeFiberPort } from "../../../packages/fiber-port/test/fake-port.ts";
import { buildApp, sweepPending, normalizeJoinCode } from "../src/app.ts";
import { Store } from "../src/store.ts";

function setup(port: FiberPort = new FakeFiberPort()) {
  const store = new Store(":memory:");
  const app = buildApp({ store, port, pollMs: 1, pollTimeoutMs: 20 });
  const call = async (method: string, url: string, body?: unknown, token?: string) => {
    const res = await app.inject({ method: method as any, url, payload: body as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.statusCode, body: res.json() as any };
  };
  return { store, app, call };
}

async function threeMembers(call: ReturnType<typeof setup>["call"]) {
  const c = await call("POST", "/api/trips", { name: "Lisbon", displayName: "Ada" });
  assert.equal(c.status, 201);
  const ada = { id: c.body.member.id, token: c.body.token };
  const tripId = c.body.trip.id;
  const code = c.body.trip.joinCode;
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{10}$/);
  const b = await call("POST", "/api/trips/join", { joinCode: code.toLowerCase(), displayName: "Bao" });
  const ch = await call("POST", "/api/trips/join", { joinCode: code, displayName: "Cho" });
  assert.equal(b.status, 201);
  return { tripId, code, ada, bao: { id: b.body.member.id, token: b.body.token }, cho: { id: ch.body.member.id, token: ch.body.token } };
}

test("create, join, receipt, pay against the fake Fiber; second pay is ALREADY_PAID", async () => {
  const { call } = setup();
  const { tripId, ada, bao, cho } = await threeMembers(call);

  const r = await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: "1000000000", memo: "dinner", splitMode: "equal" }, ada.token);
  assert.equal(r.status, 201);
  assert.equal(r.body.obligations.length, 2);
  const sum = r.body.obligations.reduce((s: bigint, o: any) => s + BigInt(o.amountMinor), 0n);
  // ada's own share is dropped; 3 shares sum to the total
  assert.ok(sum === 666666666n || sum === 666666667n);

  const view = await call("GET", `/api/trips/${tripId}`, undefined, bao.token);
  assert.equal(view.status, 200);
  assert.equal(view.body.members.length, 3);
  assert.ok(!("tokenHash" in view.body.members[0]));
  const baoOb = view.body.obligations.find((o: any) => o.fromMemberId === bao.id);

  const notMine = await call("POST", `/api/trips/${tripId}/obligations/${baoOb.id}/pay`, undefined, cho.token);
  assert.equal(notMine.status, 403);

  const pay = await call("POST", `/api/trips/${tripId}/obligations/${baoOb.id}/pay`, undefined, bao.token);
  assert.equal(pay.status, 200, JSON.stringify(pay.body));
  assert.match(pay.body.payment.paymentHash, /^0x[0-9a-f]{64}$/);
  assert.match(pay.body.payment.invoiceAddress, /^fibt_/);
  assert.equal(pay.body.payment.status, "succeeded");
  assert.equal(pay.body.payment.mode, "live");

  const again = await call("POST", `/api/trips/${tripId}/obligations/${baoOb.id}/pay`, undefined, bao.token);
  assert.equal(again.status, 409);
  assert.equal(again.body.error, "ALREADY_PAID");

  const after = await call("GET", `/api/trips/${tripId}`, undefined, ada.token);
  assert.equal(after.body.obligations.find((o: any) => o.id === baoOb.id).status, "paid");
  assert.equal(after.body.nets.length, 1); // only cho -> ada left

  const pstat = await call("GET", `/api/payments/${pay.body.payment.id}`, undefined, bao.token);
  assert.equal(pstat.body.payment.status, "succeeded");
});

test("auth and validation errors", async () => {
  const { call } = setup();
  const { tripId, ada, code } = await threeMembers(call);
  assert.equal((await call("GET", `/api/trips/${tripId}`)).status, 401);
  assert.equal((await call("GET", `/api/trips/${tripId}`, undefined, "nope")).status, 401);
  const other = await call("POST", "/api/trips", { name: "Other", displayName: "Zed" });
  assert.equal((await call("GET", `/api/trips/${tripId}`, undefined, other.body.token)).status, 403);
  assert.equal((await call("POST", "/api/trips/join", { joinCode: "ZZZZZZZZZZ", displayName: "X" })).body.error, "JOIN_CODE");
  assert.equal((await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: "1.5", memo: "x", splitMode: "equal" }, ada.token)).body.error, "BAD_MINOR");
  const exact = await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: "10", memo: "x", splitMode: "exact", shares: [{ memberId: ada.id, amountMinor: "3" }] }, ada.token);
  assert.equal(exact.body.error, "SHARES_DO_NOT_SUM");
  const solo = await call("POST", "/api/trips", { name: "Solo", displayName: "S" });
  assert.equal((await call("POST", `/api/trips/${solo.body.trip.id}/receipts`, { totalMinor: "10", memo: "x", splitMode: "equal" }, solo.body.token)).body.error, "EMPTY_TRIP");
  const preview = await call("GET", `/api/join/${code}`);
  assert.equal(preview.body.tripName, "Lisbon");
  assert.equal(normalizeJoinCode(" ab-cO il "), "ABC011");
  assert.equal((await call("POST", "/api/trips/join", { joinCode: code, displayName: "Pk", fiberPubkey: "0x" + "a".repeat(64) })).status, 400);
});

test("replay rebuilds the projection exactly", async () => {
  const { call, store } = setup();
  const { tripId, ada, bao } = await threeMembers(call);
  await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: "1000000000", memo: "dinner", splitMode: "equal" }, ada.token);
  await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: "300000000", memo: "taxi", splitMode: "equal" }, bao.token);
  await call("POST", `/api/trips/${tripId}/members/me/fiber-pubkey`, { fiberPubkey: "02" + "ab".repeat(32) }, bao.token);
  const view = await call("GET", `/api/trips/${tripId}`, undefined, bao.token);
  const ob = view.body.obligations.find((o: any) => o.fromMemberId === bao.id);
  await call("POST", `/api/trips/${tripId}/obligations/${ob.id}/pay`, undefined, bao.token);

  const before = store.snapshot();
  assert.equal((before.members as any[]).find((m) => m.id === bao.id).fiberPubkey, "02" + "ab".repeat(32));
  store.rebuildProjection();
  assert.deepEqual(store.snapshot(), before);
  // tokens still work after replay (tokenHash survives)
  assert.equal((await call("GET", `/api/trips/${tripId}`, undefined, ada.token)).status, 200);
});

test("live-style errors: unbound node -> 409, pending -> 202 then sweeper settles", async () => {
  const unbound: FiberPort = {
    ...new FakeFiberPort(),
    mode: "live",
    checkRoute: async () => { throw new FiberError("MEMBER_NODE_UNBOUND", "no node", 409); },
  } as any;
  const a = setup(unbound);
  const t = await threeMembers(a.call);
  await a.call("POST", `/api/trips/${t.tripId}/receipts`, { totalMinor: "9", memo: "x", splitMode: "equal" }, t.ada.token);
  const v = await a.call("GET", `/api/trips/${t.tripId}`, undefined, t.cho.token);
  const ob = v.body.obligations.find((o: any) => o.fromMemberId === t.cho.id);
  const r = await a.call("POST", `/api/trips/${t.tripId}/obligations/${ob.id}/pay`, undefined, t.cho.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "MEMBER_NODE_UNBOUND");

  let settled = false;
  const slow: FiberPort = {
    mode: "live",
    checkRoute: async () => {},
    createInvoice: async () => ({ invoiceAddress: "fibt1xyz", paymentHash: "0x" + "1".repeat(64) }),
    payInvoice: async () => ({ paymentHash: "0x" + "1".repeat(64), status: "pending", feeMinor: null, error: null }),
    getPayment: async () => ({ paymentHash: "0x" + "1".repeat(64), status: settled ? "succeeded" : "pending", feeMinor: settled ? "1000" : null, error: null }),
  };
  const s = setup(slow);
  const t2 = await threeMembers(s.call);
  await s.call("POST", `/api/trips/${t2.tripId}/receipts`, { totalMinor: "9", memo: "x", splitMode: "equal" }, t2.ada.token);
  const v2 = await s.call("GET", `/api/trips/${t2.tripId}`, undefined, t2.bao.token);
  const ob2 = v2.body.obligations.find((o: any) => o.fromMemberId === t2.bao.id);
  const p = await s.call("POST", `/api/trips/${t2.tripId}/obligations/${ob2.id}/pay`, undefined, t2.bao.token);
  assert.equal(p.status, 202);
  assert.equal(p.body.payment.status, "pending");
  const dup = await s.call("POST", `/api/trips/${t2.tripId}/obligations/${ob2.id}/pay`, undefined, t2.bao.token);
  assert.equal(dup.body.error, "PAYMENT_PENDING");
  settled = true;
  assert.equal(await sweepPending(s.store, slow), 1);
  const after = await s.call("GET", `/api/trips/${t2.tripId}`, undefined, t2.bao.token);
  assert.equal(after.body.obligations.find((o: any) => o.id === ob2.id).status, "paid");
  assert.equal(after.body.payments[0].feeMinor, "1000");
});
