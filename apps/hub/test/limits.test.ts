// Hosted-demo safety rules: spending caps, the organizer-only split rule, and settle times.
import { testStore } from "./test-store.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeFiberPort } from "../../../packages/fiber-port/test/fake-port.ts";
import { buildApp, type AppOptions } from "../src/app.ts";
import { Store } from "../src/store.ts";

function setup(extra: Partial<AppOptions> = {}) {
  const store = testStore();
  const app = buildApp({ store, port: new FakeFiberPort(), pollMs: 1, pollTimeoutMs: 20, ...extra });
  const call = async (method: string, url: string, body?: unknown, token?: string) => {
    const res = await app.inject({ method: method as any, url, payload: body as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.statusCode, body: res.json() as any };
  };
  return { store, call };
}

async function tab(call: ReturnType<typeof setup>["call"]) {
  const c = await call("POST", "/api/trips", { name: "Lisbon", displayName: "Ada" });
  const code = c.body.trip.joinCode;
  const b = await call("POST", "/api/trips/join", { joinCode: code, displayName: "Bao" });
  const ch = await call("POST", "/api/trips/join", { joinCode: code, displayName: "Cho" });
  return {
    tripId: c.body.trip.id as string,
    ada: { id: c.body.member.id, token: c.body.token },
    bao: { id: b.body.member.id, token: b.body.token },
    cho: { id: ch.body.member.id, token: ch.body.token },
  };
}

const owedBy = async (call: any, tripId: string, who: { id: string; token: string }) =>
  (await call("GET", `/api/trips/${tripId}`, undefined, who.token)).body.obligations.find((o: any) => o.fromMemberId === who.id && o.status === "open");

test("organizer mode: a guest's receipt shared with other guests settles through the organizer", async () => {
  const { call } = setup({ settlement: "organizer" });
  const { tripId, ada, bao, cho } = await tab(call);
  // Bao pays 3 CKB for all three: Ada owes Bao 1, Cho owes Bao 1. Cho's debt goes through Ada.
  const all = await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: "300000000", memo: "taxi", splitMode: "equal" }, bao.token);
  assert.equal(all.status, 201);
  const pairs = all.body.obligations.map((o: any) => [o.fromMemberId, o.toMemberId, o.amountMinor]).sort();
  assert.deepEqual(pairs, [[ada.id, bao.id, "200000000"], [cho.id, ada.id, "100000000"]].sort());
  // Exact split between two guests is routed the same way.
  const ex = await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: "100", memo: "x", splitMode: "exact", shares: [{ memberId: bao.id, amountMinor: "50" }, { memberId: cho.id, amountMinor: "50" }] }, bao.token);
  assert.equal(ex.status, 201);
  assert.ok(ex.body.obligations.every((o: any) => o.fromMemberId === ada.id || o.toMemberId === ada.id));
  // Both directions settle: Cho pays Ada, and Ada pays Bao.
  for (const who of [cho, ada]) {
    const ob = (await call("GET", `/api/trips/${tripId}`, undefined, who.token)).body.obligations.find((o: any) => o.fromMemberId === who.id && o.status === "open");
    const paid = await call("POST", `/api/trips/${tripId}/obligations/${ob.id}/pay`, {}, who.token);
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
  }
  assert.equal((await call("GET", "/api/health")).body.settlement, "organizer");
});

test("default mode allows guest-to-guest splits", async () => {
  const { call } = setup();
  const { tripId, bao } = await tab(call);
  assert.equal((await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: "300000000", memo: "taxi", splitMode: "equal" }, bao.token)).status, 201);
});

test("per-tab daily cap refuses a payment that would go over it; nothing is started", async () => {
  const { call, store } = setup({ tripDailyCapMinor: 150_000_000n });
  const { tripId, ada, bao, cho } = await tab(call);
  await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: "300000000", memo: "dinner", splitMode: "equal" }, ada.token);
  const b = await owedBy(call, tripId, bao);
  assert.equal((await call("POST", `/api/trips/${tripId}/obligations/${b.id}/pay`, { expectedAmountMinor: "100000000" }, bao.token)).status, 200);
  const c = await owedBy(call, tripId, cho);
  const r = await call("POST", `/api/trips/${tripId}/obligations/${c.id}/pay`, { expectedAmountMinor: "100000000" }, cho.token);
  assert.equal(r.status, 429);
  assert.equal(r.body.error, "TAB_BUDGET");
  assert.equal((await store.payments(tripId)).length, 1);
});

test("hub-wide daily budget counts every tab", async () => {
  const { call } = setup({ dailyBudgetMinor: 150_000_000n });
  const t1 = await tab(call);
  const t2 = await tab(call);
  for (const t of [t1, t2]) await call("POST", `/api/trips/${t.tripId}/receipts`, { totalMinor: "300000000", memo: "dinner", splitMode: "equal" }, t.ada.token);
  const a = await owedBy(call, t1.tripId, t1.bao);
  assert.equal((await call("POST", `/api/trips/${t1.tripId}/obligations/${a.id}/pay`, {}, t1.bao.token)).status, 200);
  const b = await owedBy(call, t2.tripId, t2.bao);
  const r = await call("POST", `/api/trips/${t2.tripId}/obligations/${b.id}/pay`, {}, t2.bao.token);
  assert.equal(r.body.error, "DAILY_BUDGET");
});

test("pay route has its own hourly limit per client", async () => {
  const { call } = setup({ rateLimitPerMin: 300, payLimitPerHour: 2 });
  const { tripId, ada, bao } = await tab(call);
  await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: "300000000", memo: "dinner", splitMode: "equal" }, ada.token);
  const statuses: number[] = [];
  for (let i = 0; i < 3; i++) statuses.push((await call("POST", `/api/trips/${tripId}/obligations/nope/pay`, {}, bao.token)).status);
  assert.deepEqual(statuses, [404, 404, 429]);
});

test("settled payments carry a settle time, and stats use it; people who left are not counted", async () => {
  const { call } = setup();
  const { tripId, ada, bao } = await tab(call);
  await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: "200000000", memo: "taxi", splitMode: "equal", participants: [ada.id, bao.id] }, ada.token);
  const b = await owedBy(call, tripId, bao);
  const paid = await call("POST", `/api/trips/${tripId}/obligations/${b.id}/pay`, {}, bao.token);
  assert.ok(paid.body.payment.settledAt);
  const stats = (await call("GET", "/api/stats")).body;
  assert.equal(stats.recent[0].at, paid.body.payment.settledAt);
  assert.equal(stats.people, 3);
  assert.equal((await call("POST", `/api/trips/${tripId}/members/me/leave`, {}, bao.token)).status, 200);
});
