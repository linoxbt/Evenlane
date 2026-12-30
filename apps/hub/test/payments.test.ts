// Regression tests for the payment-safety audit findings, plus the features added with them.
import { testStore } from "./test-store.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { FiberError, type FiberPort, type FiberPayResult } from "@evenlane/fiber-port";
import { FakeFiberPort } from "../../../packages/fiber-port/test/fake-port.ts";
import { buildApp, type AppOptions } from "../src/app.ts";
import { Store } from "../src/store.ts";

const H = (c: string) => "0x" + c.repeat(64).slice(0, 64);

function setup(port: FiberPort, extra: Partial<AppOptions> = {}) {
  const store = testStore();
  const app = buildApp({ store, port, pollMs: 5, pollTimeoutMs: 60, payRespondWithinMs: 500, ...extra });
  const call = async (method: string, url: string, body?: unknown, token?: string, headers: Record<string, string> = {}) => {
    const res = await app.inject({ method: method as any, url, payload: body as any, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
    return { status: res.statusCode, body: res.body ? (res.json() as any) : null, headers: res.headers };
  };
  return { store, app, call };
}

async function tab(call: ReturnType<typeof setup>["call"], total = "1000") {
  const a = await call("POST", "/api/trips", { name: "T", displayName: "Ada" });
  const b = await call("POST", "/api/trips/join", { joinCode: a.body.trip.joinCode, displayName: "Bao" });
  const tripId = a.body.trip.id;
  await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: total, memo: "dinner", splitMode: "equal" }, a.body.token);
  const v = await call("GET", `/api/trips/${tripId}`, undefined, b.body.token);
  const ob = v.body.obligations.find((o: any) => o.fromMemberId === b.body.member.id);
  return { tripId, ada: a.body, bao: b.body, ob, payUrl: `/api/trips/${tripId}/obligations/${ob.id}/pay`, code: a.body.trip.joinCode };
}

/** A fake node whose behaviour each test scripts. Counts send attempts. */
function fakeNode(over: Partial<FiberPort> = {}) {
  const state = { sends: 0, nodeStatus: "pending" as FiberPayResult["status"], n: 0 };
  const port: FiberPort = {
    mode: "live",
    checkRoute: async () => {},
    createInvoice: async () => ({ invoiceAddress: `fibt${++state.n}`, paymentHash: H(String(state.n)) }),
    payInvoice: async (i) => {
      state.sends++;
      return { paymentHash: H(i.invoiceAddress.slice(4)), status: "pending", feeMinor: null, error: null };
    },
    getPayment: async (i) => ({ paymentHash: i.paymentHash, status: state.nodeStatus, feeMinor: "0", error: state.nodeStatus === "failed" ? "no route" : null }),
    ...over,
  };
  return { port, state };
}

test("audit #1: an unclear send_payment outcome stays pending, blocks a retry, and pays once", async () => {
  const f = fakeNode();
  f.port.payInvoice = async () => {
    f.state.sends++;
    throw new FiberError("NODE_UNREACHABLE", "send_payment: Fiber node at http://127.0.0.1:8227 did not answer", 502); // not notSent
  };
  const { call, app } = setup(f.port);
  const t = await tab(call);
  const first = await call("POST", t.payUrl, undefined, t.bao.token);
  assert.equal(first.status, 202);
  assert.equal(first.body.payment.status, "pending");
  const retry = await call("POST", t.payUrl, undefined, t.bao.token);
  assert.equal(retry.status, 409);
  assert.equal(retry.body.error, "PAYMENT_PENDING");
  f.state.nodeStatus = "succeeded"; // the node had in fact sent it
  await app.payments.drain(1000);
  assert.equal(await app.payments.sweep(), 1);
  const after = await call("GET", `/api/trips/${t.tripId}`, undefined, t.bao.token);
  assert.equal(after.body.obligations.find((o: any) => o.id === t.ob.id).status, "paid");
  assert.equal(f.state.sends, 1);
});

test("audit #2: two Pay requests at once send one payment", async () => {
  let routeCalls = 0;
  const f = fakeNode({
    checkRoute: async () => {
      if (++routeCalls === 2) await new Promise((r) => setTimeout(r, 100)); // second request is slow
    },
  });
  f.state.nodeStatus = "succeeded";
  f.port.payInvoice = async (i) => {
    f.state.sends++;
    return { paymentHash: H(i.invoiceAddress.slice(4)), status: "succeeded", feeMinor: "0", error: null };
  };
  const { call, store } = setup(f.port);
  const t = await tab(call);
  const [r1, r2] = await Promise.all([call("POST", t.payUrl, undefined, t.bao.token), call("POST", t.payUrl, undefined, t.bao.token)]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
  assert.equal(f.state.sends, 1);
  assert.deepEqual((await store.payments(t.tripId)).map((p) => p.status), ["succeeded"]);
});

test("audit #3: the sweeper does not race the pay flow; the flow reports the real result", async () => {
  const f = fakeNode();
  const { call, app } = setup(f.port, { pollTimeoutMs: 2000 });
  const t = await tab(call);
  const pay = call("POST", t.payUrl, undefined, t.bao.token);
  await new Promise((r) => setTimeout(r, 20));
  f.state.nodeStatus = "succeeded";
  assert.equal(await app.payments.sweep(), 0, "the sweeper skips a payment the flow is driving");
  const res = await pay;
  assert.equal(res.status, 200);
  assert.equal(res.body.payment.status, "succeeded");
});

test("audit #3b: writing the node's answer twice is harmless, and a late success is kept as an overpayment", async () => {
  const f = fakeNode();
  const { call, store, app } = setup(f.port, { pollTimeoutMs: 10 });
  const t = await tab(call);
  const r = await call("POST", t.payUrl, undefined, t.bao.token);
  const id = r.body.payment.id;
  await app.payments.drain(1000);
  const ok = { paymentHash: r.body.payment.paymentHash, status: "succeeded" as const, feeMinor: "0", error: null };
  await app.payments.record(id, ok);
  await app.payments.record(id, ok);
  (await store.append(t.tripId, [{ type: "PaymentSettled", paymentId: id, paymentHash: ok.paymentHash, feeMinor: "0" }])); // raw duplicate event
  assert.equal((await store.payment(id))!.status, "succeeded");
  assert.equal((await store.obligation(t.ob.id))!.settledMinor, t.ob.amountMinor);
  const before = (await store.snapshot());
  await store.rebuildProjection();
  assert.deepEqual((await store.snapshot()), before);
});

test("audit #4: a hash the payer node never saw fails only after the grace period; node errors are logged, not swallowed", async () => {
  const f = fakeNode();
  f.port.getPayment = async () => {
    throw new FiberError("PAYMENT_NOT_FOUND", "Payment session not found", 404);
  };
  f.port.payInvoice = async () => {
    throw new FiberError("NODE_UNREACHABLE", "x", 502);
  };
  const store = testStore();
  const warnings: unknown[] = [];
  const app = buildApp({ store, port: f.port, pollMs: 5, pollTimeoutMs: 10, notFoundAfterMs: 60_000 });
  const call = async (m: string, url: string, body?: unknown, tok?: string) => {
    const res = await app.inject({ method: m as any, url, payload: body as any, headers: tok ? { authorization: `Bearer ${tok}` } : {} });
    return { status: res.statusCode, body: res.json() as any };
  };
  const t = await tab(call as any);
  const r = await call("POST", t.payUrl, undefined, t.bao.token);
  await app.payments.drain(1000);
  assert.equal(await app.payments.sweep(), 0);
  assert.equal((await store.payment(r.body.payment.id))!.status, "pending");
  const late = new (await import("../src/payments.ts")).PaymentEngine(store, f.port, { warn: (o) => warnings.push(o), info: () => {} }, { notFoundAfterMs: 0 });
  assert.equal(await late.sweep(), 1);
  assert.match((await store.payment(r.body.payment.id))!.error!, /^NOT_SENT/);
  f.port.getPayment = async () => {
    throw new FiberError("NODE_UNREACHABLE", "down", 502);
  };
  const t2 = await tab(call as any);
  await call("POST", t2.payUrl, undefined, t2.bao.token);
  await app.payments.drain(1000);
  await late.sweep();
  assert.ok(warnings.length > 0, "an unreachable node is logged");
});

test("audit: node URLs never reach the client, in errors or in stored payments", async () => {
  const f = fakeNode({
    payInvoice: async () => {
      throw new FiberError("PAYMENT_REJECTED", "send_payment: route via http://127.0.0.1:8227 failed", 402, { notSent: true });
    },
  });
  const { call } = setup(f.port);
  const t = await tab(call);
  const r = await call("POST", t.payUrl, undefined, t.bao.token);
  assert.equal(r.status, 402);
  assert.equal(r.body.error, "PAYMENT_REJECTED");
  const all = JSON.stringify(r.body) + JSON.stringify((await call("GET", `/api/trips/${t.tripId}`, undefined, t.bao.token)).body);
  assert.ok(!/127\.0\.0\.1|8227|http:/.test(all), all);

  const g = fakeNode({ checkRoute: async () => { throw new FiberError("NODE_UNREACHABLE", "list_channels: Fiber node at http://10.1.1.1:8227 did not answer", 502); } });
  const s2 = setup(g.port);
  const t2 = await tab(s2.call);
  const e = await s2.call("POST", t2.payUrl, undefined, t2.bao.token);
  assert.equal(e.body.error, "NODE_UNREACHABLE");
  assert.ok(!/10\.1\.1\.1|http/.test(e.body.message));
});

test("audit: amounts above u128 and oversized share lists are rejected", async () => {
  const { call } = setup(new FakeFiberPort());
  const t = await tab(call);
  const big = await call("POST", `/api/trips/${t.tripId}/receipts`, { totalMinor: "9".repeat(39), memo: "x", splitMode: "equal" }, t.ada.token);
  assert.equal(big.body.error, "BAD_MINOR");
  const max = await call("POST", `/api/trips/${t.tripId}/receipts`, { totalMinor: ((1n << 128n) - 1n).toString(), memo: "x", splitMode: "equal" }, t.ada.token);
  assert.equal(max.status, 201);
  const many = Array.from({ length: 51 }, (_, i) => ({ memberId: `m${i}`, amountMinor: "0" }));
  assert.equal((await call("POST", `/api/trips/${t.tripId}/receipts`, { totalMinor: "1", memo: "x", splitMode: "exact", shares: many }, t.ada.token)).status, 400);
});

test("audit: debts both ways cancel, so Pay charges the netted amount; replay agrees", async () => {
  const { call, store } = setup(new FakeFiberPort());
  const t = await tab(call, "1000"); // bao owes ada 500
  await call("POST", `/api/trips/${t.tripId}/receipts`, { totalMinor: "400", memo: "taxi", splitMode: "equal" }, t.bao.token); // ada owes bao 200
  const v = (await call("GET", `/api/trips/${t.tripId}`, undefined, t.bao.token)).body;
  const baoOwes = v.obligations.find((o: any) => o.id === t.ob.id);
  assert.equal(BigInt(baoOwes.amountMinor) - BigInt(baoOwes.settledMinor), 300n);
  assert.equal(baoOwes.offsetMinor, "200");
  const adaOwes = v.obligations.find((o: any) => o.fromMemberId === t.ada.member.id);
  assert.equal(adaOwes.status, "paid");
  assert.deepEqual(v.nets.map((n: any) => n.amountMinor), ["300"]);
  const pay = await call("POST", t.payUrl, undefined, t.bao.token);
  assert.equal(pay.body.payment.amountMinor, "300");
  const before = (await store.snapshot());
  await store.rebuildProjection();
  assert.deepEqual((await store.snapshot()), before);
});

test("audit: no offset touches a share whose payment is in flight", async () => {
  const f = fakeNode();
  const { call, store } = setup(f.port);
  const t = await tab(call, "1000");
  await call("POST", t.payUrl, undefined, t.bao.token); // stays pending
  await call("POST", `/api/trips/${t.tripId}/receipts`, { totalMinor: "400", memo: "taxi", splitMode: "equal" }, t.bao.token);
  assert.equal((await store.obligation(t.ob.id))!.settledMinor, "0");
});

test("audit: equal split over chosen participants; strangers rejected", async () => {
  const { call } = setup(new FakeFiberPort());
  const t = await tab(call);
  const cho = await call("POST", "/api/trips/join", { joinCode: t.code, displayName: "Cho" });
  const r = await call("POST", `/api/trips/${t.tripId}/receipts`, { totalMinor: "90", memo: "x", splitMode: "equal", participants: [t.ada.member.id, cho.body.member.id] }, t.ada.token);
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.obligations.map((o: any) => [o.fromMemberId, o.amountMinor]), [[cho.body.member.id, "45"]]);
  const bad = await call("POST", `/api/trips/${t.tripId}/receipts`, { totalMinor: "90", memo: "x", splitMode: "equal", participants: ["nobody"] }, t.ada.token);
  assert.equal(bad.body.error, "NOT_A_MEMBER");
});

test("audit: leaving a tab, member cap, join preview gives the trip id", async () => {
  const { call } = setup(new FakeFiberPort());
  const t = await tab(call);
  assert.equal((await call("GET", `/api/join/${t.code}`)).body.tripId, t.tripId);
  const blocked = await call("POST", `/api/trips/${t.tripId}/members/me/leave`, undefined, t.bao.token);
  assert.equal(blocked.body.error, "OPEN_SHARES");
  const ghost = await call("POST", "/api/trips/join", { joinCode: t.code, displayName: "Bao" });
  assert.equal((await call("POST", `/api/trips/${t.tripId}/members/me/leave`, undefined, ghost.body.token)).status, 200);
  assert.equal((await call("GET", `/api/trips/${t.tripId}`, undefined, ghost.body.token)).body.error, "LEFT");
  const r = await call("POST", `/api/trips/${t.tripId}/receipts`, { totalMinor: "10", memo: "x", splitMode: "equal" }, t.ada.token);
  assert.equal(r.body.obligations.length, 1, "the member who left is not in new splits");
  for (let i = 0; i < 48; i++) await call("POST", "/api/trips/join", { joinCode: t.code, displayName: `p${i}` });
  assert.equal((await call("POST", "/api/trips/join", { joinCode: t.code, displayName: "late" })).body.error, "TRIP_FULL");
});

test("audit: the trip view is versioned (304 when unchanged) and API answers are not cached", async () => {
  const { call } = setup(new FakeFiberPort());
  const t = await tab(call);
  const first = await call("GET", `/api/trips/${t.tripId}`, undefined, t.bao.token);
  assert.equal(first.headers["cache-control"], "no-store");
  const etag = String(first.headers.etag);
  assert.equal((await call("GET", `/api/trips/${t.tripId}`, undefined, t.bao.token, { "if-none-match": etag })).status, 304);
  await call("POST", `/api/trips/${t.tripId}/receipts`, { totalMinor: "10", memo: "x", splitMode: "equal" }, t.ada.token);
  assert.equal((await call("GET", `/api/trips/${t.tripId}`, undefined, t.bao.token, { "if-none-match": etag })).status, 200);
});

test("audit: security headers and rate limiting", async () => {
  const { call } = setup(new FakeFiberPort(), { rateLimitPerMin: 50 });
  const h = await call("GET", "/api/health");
  assert.match(String(h.headers["content-security-policy"]), /default-src 'self'/);
  assert.match(String(h.headers["content-security-policy"]), /frame-ancestors 'none'/);
  assert.equal(h.headers["x-content-type-options"], "nosniff");
  let limited = 0;
  for (let i = 0; i < 8; i++) if ((await call("POST", "/api/trips", { name: "x", displayName: "y" })).status === 429) limited++;
  assert.ok(limited >= 3, `creating trips is rate limited (${limited} of 8 refused)`);
  const r = await call("POST", "/api/trips", { name: "x", displayName: "y" });
  assert.equal(r.body.error, "RATE_LIMITED");
});

test("audit: a crash before the invoice is abandoned after 5 minutes, not before", async () => {
  const f = fakeNode({ createInvoice: () => new Promise(() => {}) }); // hangs forever
  const { call, store, app } = setup(f.port, { payRespondWithinMs: 10 });
  const t = await tab(call);
  const r = await call("POST", t.payUrl, undefined, t.bao.token);
  assert.equal(r.status, 202);
  assert.equal(await app.payments.sweep(), 0);
  const engine = new (await import("../src/payments.ts")).PaymentEngine(store, f.port, { warn: () => {}, info: () => {} }, { abandonAfterMs: 0 });
  assert.equal(await engine.sweep(), 1);
  assert.match((await store.payment(r.body.payment.id))!.error!, /^ABANDONED/);
});

test("review H1: a payment inferred as never sent is re-checked, and a late success is recorded (as an overpayment if re-paid)", async () => {
  const f = fakeNode({ payerNodeFor: async () => "payer:02aa" });
  const seen: (string | null | undefined)[] = [];
  let mode: "notfound" | "success" = "notfound";
  f.port.getPayment = async (i) => {
    seen.push(i.payerNode);
    if (mode === "notfound") throw new FiberError("PAYMENT_NOT_FOUND", "Payment session not found", 404);
    return { paymentHash: i.paymentHash, status: "succeeded", feeMinor: "0", error: null };
  };
  f.port.payInvoice = async () => {
    f.state.sends++;
    throw new FiberError("NODE_UNREACHABLE", "x", 502);
  };
  const store = testStore();
  const app = buildApp({ store, port: f.port, pollMs: 5, pollTimeoutMs: 10, notFoundAfterMs: 0, recheckEveryMs: 0 });
  const call = async (m: string, url: string, body?: unknown, tok?: string) => {
    const res = await app.inject({ method: m as any, url, payload: body as any, headers: tok ? { authorization: `Bearer ${tok}` } : {} });
    return { status: res.statusCode, body: res.json() as any };
  };
  const t = await tab(call as any);
  const first = await call("POST", t.payUrl, undefined, t.bao.token);
  await app.payments.drain(1000);
  await app.payments.sweep();
  assert.match((await store.payment(first.body.payment.id))!.error!, /^NOT_SENT/);
  assert.equal((await store.payment(first.body.payment.id))!.payerNode, "payer:02aa");
  assert.ok(seen.every((x) => x === "payer:02aa"), "always asks the recorded node");
  // Bao pays again (succeeds), then the first payment turns out to have gone through after all.
  f.port.payInvoice = async (i) => ({ paymentHash: H(i.invoiceAddress.slice(4)), status: "succeeded", feeMinor: "0", error: null });
  const second = await call("POST", t.payUrl, undefined, t.bao.token);
  assert.equal(second.body.payment.status, "succeeded");
  mode = "success";
  await app.payments.sweep();
  const late = (await store.payment(first.body.payment.id))!;
  assert.equal(late.status, "succeeded");
  assert.match(late.error!, /^OVERPAID/, "the double payment is visible, not silently dropped");
  assert.equal((await store.obligation(t.ob.id))!.settledMinor, t.ob.amountMinor, "the share is settled once");
  const before = (await store.snapshot());
  await store.rebuildProjection();
  assert.deepEqual((await store.snapshot()), before);
});

test("review M2: a payment that cannot be checked for too long is flagged for the operator, stays locked, and can be resolved", async () => {
  const f = fakeNode();
  f.port.payInvoice = async () => {
    throw new FiberError("NODE_UNREACHABLE", "x", 502);
  };
  f.port.getPayment = async () => {
    throw new FiberError("NODE_UNREACHABLE", "down", 502);
  };
  const store = testStore();
  const app = buildApp({ store, port: f.port, pollMs: 5, pollTimeoutMs: 10, stuckAfterMs: 0 });
  const call = async (m: string, url: string, body?: unknown, tok?: string) => {
    const res = await app.inject({ method: m as any, url, payload: body as any, headers: tok ? { authorization: `Bearer ${tok}` } : {} });
    return { status: res.statusCode, body: res.json() as any };
  };
  const t = await tab(call as any);
  const r = await call("POST", t.payUrl, undefined, t.bao.token);
  await app.payments.drain(1000);
  await app.payments.sweep();
  const p = (await store.payment(r.body.payment.id))!;
  assert.equal(p.status, "pending");
  assert.equal(p.needsOperator, true);
  assert.equal((await call("POST", t.payUrl, undefined, t.bao.token)).status, 409, "still locked: money may have moved");
  // Operator resolution (what scripts/resolve-payment.ts does): recorded as an event, flag cleared.
  await store.append(t.tripId, [{ type: "PaymentFailed", paymentId: p.id, error: "OPERATOR: node says Failed" }]);
  assert.equal((await store.payment(p.id))!.needsOperator, false);
  const before = (await store.snapshot());
  await store.rebuildProjection();
  assert.deepEqual((await store.snapshot()), before);
});

test("review L3/L4: a share being paid is listed on its own; Pay charges only the confirmed amount", async () => {
  const f = fakeNode();
  const { call, store } = setup(f.port, { pollTimeoutMs: 10 });
  const t = await tab(call, "1000"); // Bao owes Ada 500
  assert.equal((await call("POST", t.payUrl, { expectedAmountMinor: "499" }, t.bao.token)).body.error, "AMOUNT_CHANGED");
  assert.equal((await store.paymentsForObligation(t.ob.id)).length, 0, "nothing created");
  const r = await call("POST", t.payUrl, { expectedAmountMinor: "500" }, t.bao.token);
  assert.equal(r.status, 202);
  // Ada now owes Bao 200 while Bao's 500 is in flight: no offset, two separate lines.
  await call("POST", `/api/trips/${t.tripId}/receipts`, { totalMinor: "400", memo: "taxi", splitMode: "equal" }, t.bao.token);
  const v = await call("GET", `/api/trips/${t.tripId}`, undefined, t.ada.token);
  const lines = v.body.nets.map((n: any) => `${n.debtorId === t.bao.member.id ? "bao" : "ada"}>${n.amountMinor}${n.paying ? " paying" : ""}`).sort();
  assert.deepEqual(lines, ["ada>200", "bao>500 paying"]);
});

test("review M1: a forged X-Forwarded-For does not get around the rate limit", async () => {
  const { call } = setup(new FakeFiberPort(), { rateLimitPerMin: 50, trustProxy: 1 });
  let ok = 0, limited = 0;
  for (let i = 0; i < 12; i++) {
    const r = await call("POST", "/api/trips", { name: "T", displayName: "A" }, undefined, { "x-forwarded-for": `6.6.6.${i}, 203.0.113.9` });
    if (r.status === 201) ok++;
    if (r.status === 429) limited++;
  }
  assert.equal(ok, 5, "strict routes allow max(5, 50/10) per real client");
  assert.equal(limited, 7);
});

test("rate limits count per CLIENT_IP_HEADER address when set (Railway's x-real-ip)", async () => {
  const { call } = setup(new FakeFiberPort(), { rateLimitPerMin: 50, clientIpHeader: "x-real-ip" });
  const post = (ip: string) => call("POST", "/api/trips", { name: "T", displayName: "A" }, undefined, { "x-real-ip": ip });
  const a = [];
  for (let i = 0; i < 6; i++) a.push((await post("198.51.100.1")).status);
  assert.deepEqual(a, [201, 201, 201, 201, 201, 429]);
  assert.equal((await post("198.51.100.2")).status, 201, "another client has its own bucket");
});
