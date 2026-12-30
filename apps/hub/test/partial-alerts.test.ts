// Partial payments, spending limits shown to people, stuck-payment alerts, operator routes.
import { testStore } from "./test-store.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { FiberPort, FiberPayResult } from "@evenlane/fiber-port";
import { FakeFiberPort } from "../../../packages/fiber-port/test/fake-port.ts";
import { buildApp, type AppOptions } from "../src/app.ts";
import { Store } from "../src/store.ts";
import { makeAlert } from "../src/alerts.ts";
import type { AlertKind } from "../src/payments.ts";

const OPS = "o".repeat(40);

function setup(port: FiberPort = new FakeFiberPort(), extra: Partial<AppOptions> = {}) {
  const store = testStore();
  const alerts: { kind: AlertKind; info: Record<string, unknown> }[] = [];
  const app = buildApp({ store, port, pollMs: 2, pollTimeoutMs: 40, payRespondWithinMs: 500, opsToken: OPS, alert: (kind, info) => alerts.push({ kind, info }), ...extra });
  const call = async (method: string, url: string, body?: unknown, token?: string) => {
    const res = await app.inject({ method: method as any, url, payload: body as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.statusCode, body: res.body ? (res.json() as any) : null };
  };
  return { store, app, call, alerts };
}

async function tab(call: ReturnType<typeof setup>["call"], total = "1000") {
  const a = await call("POST", "/api/trips", { name: "T", displayName: "Ada" });
  const b = await call("POST", "/api/trips/join", { joinCode: a.body.trip.joinCode, displayName: "Bao" });
  const tripId = a.body.trip.id;
  await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: total, memo: "Secret dinner at Ana's", splitMode: "equal" }, a.body.token);
  const v = await call("GET", `/api/trips/${tripId}`, undefined, b.body.token);
  const ob = v.body.obligations.find((o: any) => o.fromMemberId === b.body.member.id);
  return { tripId, ada: a.body, bao: b.body, ob, payUrl: `/api/trips/${tripId}/obligations/${ob.id}/pay` };
}

test("a share can be paid in parts; each part settles only itself", async () => {
  const s = setup();
  const t = await tab(s.call); // Bao owes 500
  const one = await s.call("POST", t.payUrl, { expectedAmountMinor: "500", amountMinor: "200" }, t.bao.token);
  assert.equal(one.status, 200, JSON.stringify(one.body));
  assert.equal(one.body.payment.amountMinor, "200");
  let ob = (await s.store.obligation(t.ob.id))!;
  assert.equal(ob.status, "open");
  assert.equal(ob.settledMinor, "200");
  // The person must confirm what is left now; the old figure is refused.
  assert.equal((await s.call("POST", t.payUrl, { expectedAmountMinor: "500", amountMinor: "300" }, t.bao.token)).body.error, "AMOUNT_CHANGED");
  assert.equal((await s.call("POST", t.payUrl, { expectedAmountMinor: "300", amountMinor: "301" }, t.bao.token)).body.error, "AMOUNT_TOO_HIGH");
  assert.equal((await s.call("POST", t.payUrl, { amountMinor: "0" }, t.bao.token)).body.error, "BAD_AMOUNT");
  const two = await s.call("POST", t.payUrl, { expectedAmountMinor: "300" }, t.bao.token); // the rest
  assert.equal(two.body.payment.amountMinor, "300");
  ob = (await s.store.obligation(t.ob.id))!;
  assert.equal(ob.status, "paid");
  // The invoice names no receipt: it is public to anyone holding it.
  for (const p of (await s.store.payments(t.tripId))) assert.ok(!/dinner|Ana/i.test(JSON.stringify(p)));
  const before = (await s.store.snapshot());
  await s.store.rebuildProjection();
  assert.deepEqual((await s.store.snapshot()), before);
});

test("spending limits are shown to people and say how much can be paid now", async () => {
  const s = setup(new FakeFiberPort(), { tripDailyCapMinor: 300n, maxPaymentMinor: 250n });
  const t = await tab(s.call);
  const v = await s.call("GET", `/api/trips/${t.tripId}`, undefined, t.bao.token);
  assert.deepEqual(v.body.limits, { maxPaymentMinor: "250", tabLeftTodayMinor: "300", hubLeftTodayMinor: null });
  const big = await s.call("POST", t.payUrl, { amountMinor: "500" }, t.bao.token);
  assert.equal(big.body.error, "PAYMENT_TOO_LARGE");
  assert.match(big.body.message, /in parts/);
  assert.equal((await s.call("POST", t.payUrl, { amountMinor: "250" }, t.bao.token)).status, 200);
  const over = await s.call("POST", t.payUrl, { amountMinor: "100" }, t.bao.token);
  assert.equal(over.body.error, "TAB_BUDGET");
  assert.match(over.body.message, /0\.0000005 CKB more today/);
  assert.equal((await s.call("POST", t.payUrl, { amountMinor: "50" }, t.bao.token)).status, 200);
});

test("a payment the node keeps reporting in flight is flagged, alerted once, and listed for the operator", async () => {
  const port: FiberPort = {
    mode: "live",
    checkRoute: async () => {},
    createInvoice: async () => ({ invoiceAddress: "fibt1", paymentHash: "0x" + "1".repeat(64) }),
    payInvoice: async () => ({ paymentHash: "0x" + "1".repeat(64), status: "pending", feeMinor: null, error: null }) as FiberPayResult,
    getPayment: async (i) => ({ paymentHash: i.paymentHash, status: "pending", feeMinor: null, error: null }) as FiberPayResult,
  };
  const s = setup(port, { stuckAfterMs: 0, pollTimeoutMs: 5 });
  const t = await tab(s.call);
  const r = await s.call("POST", t.payUrl, {}, t.bao.token);
  await s.app.payments.drain(1000);
  await s.app.payments.sweep();
  await s.app.payments.sweep();
  const p = (await s.store.payment(r.body.payment.id))!;
  assert.equal(p.status, "pending");
  assert.equal(p.needsOperator, true);
  assert.equal(s.alerts.filter((a) => a.kind === "payment_stuck").length, 1);
  assert.equal((await s.call("GET", "/api/ops/attention")).status, 401);
  assert.equal((await s.call("GET", "/api/ops/attention", undefined, "wrong".repeat(10))).status, 401);
  const att = await s.call("GET", "/api/ops/attention", undefined, OPS);
  assert.deepEqual(att.body.stuck.map((x: any) => x.id), [p.id]);
});

test("two sweeps at once do not double up", async () => {
  let calls = 0;
  const port: FiberPort = {
    mode: "live",
    checkRoute: async () => {},
    createInvoice: async () => ({ invoiceAddress: "fibt1", paymentHash: "0x" + "2".repeat(64) }),
    payInvoice: async () => ({ paymentHash: "0x" + "2".repeat(64), status: "pending", feeMinor: null, error: null }) as FiberPayResult,
    getPayment: async (i) => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return { paymentHash: i.paymentHash, status: "pending", feeMinor: null, error: null } as FiberPayResult;
    },
  };
  const s = setup(port, { pollTimeoutMs: 1 });
  const t = await tab(s.call);
  await s.call("POST", t.payUrl, {}, t.bao.token);
  await s.app.payments.drain(1000);
  calls = 0;
  await Promise.all([s.app.payments.sweep(), s.app.payments.sweep(), s.app.payments.sweep()]);
  assert.equal(calls, 1);
});

test("the operator can archive a test tab: it leaves the public counts and can no longer be joined", async () => {
  const s = setup();
  const t = await tab(s.call);
  const before = (await s.call("GET", "/api/stats")).body;
  assert.equal(before.tabs, 1);
  assert.equal((await s.call("POST", `/api/ops/trips/${t.tripId}/archive`)).status, 401);
  assert.equal((await s.call("GET", "/api/ops/trips")).status, 401);
  const list = (await s.call("GET", "/api/ops/trips", undefined, OPS)).body.trips;
  assert.deepEqual(list.map((x: any) => [x.id, x.members, x.receipts, x.archivedAt]), [[t.tripId, 2, 1, null]]);
  assert.equal((await s.call("POST", `/api/ops/trips/${t.tripId}/archive`, {}, OPS)).status, 200);
  (await s.store.stats()); // the stats route caches for 10 s; read the store directly
  assert.equal((await s.store.stats()).tabs, 0);
  assert.equal((await s.store.stats()).people, 0);
  const code = (await s.store.trip(t.tripId))!.joinCode;
  assert.equal((await s.call("POST", "/api/trips/join", { joinCode: code, displayName: "Cho" })).status, 404);
});

test("people see plain messages for bad input", async () => {
  const s = setup();
  const r = await s.call("POST", "/api/trips", { name: "T", displayName: "   " });
  assert.equal(r.status, 400);
  assert.equal(r.body.message, "Enter your name.");
});

test("alerts go to a generic webhook as JSON with text and content, once per hour per payment", async () => {
  const sent: any[] = [];
  const log = { warn: () => {} };
  const alert = makeAlert({ webhookUrl: "https://hooks.example/x", log, fetchImpl: (async (_u: any, init: any) => { sent.push(JSON.parse(init.body)); return new Response("ok"); }) as typeof fetch });
  alert("payment_stuck", { paymentId: "p1", minutes: 31 });
  alert("payment_stuck", { paymentId: "p1", minutes: 32 });
  alert("payment_stuck", { paymentId: "p2", minutes: 31 });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /unresolved/);
  assert.equal(sent[0].content, sent[0].text);
  assert.equal(sent[0].paymentId, "p1");
  // A plain-http URL is refused: alerts are only logged then.
  const none: any[] = [];
  makeAlert({ webhookUrl: "http://insecure", log, fetchImpl: (async () => { none.push(1); return new Response(""); }) as typeof fetch })("overpaid", { paymentId: "x" });
  assert.equal(none.length, 0);
});

test("Slack gets only text, Discord only content; the test alert reports delivery", async () => {
  const log = { warn: () => {} };
  const bodies: Record<string, any[]> = { slack: [], discord: [] };
  const fake = (k: "slack" | "discord", status = 200) =>
    (async (_u: any, init: any) => { bodies[k].push(JSON.parse(init.body)); return new Response("ok", { status }); }) as typeof fetch;
  const slack = makeAlert({ webhookUrl: "https://hooks.slack.com/services/T/B/x", log, fetchImpl: fake("slack") });
  slack("overpaid", { paymentId: "p9" });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(Object.keys(bodies.slack[0]), ["text"]);
  assert.match(bodies.slack[0].text, /paid more than was left/);
  assert.deepEqual(await slack.test(), { configured: true, delivered: true, via: "primary", status: 200 });
  assert.match(bodies.slack[1].text, /test alert/);

  const discord = makeAlert({ webhookUrl: "https://discord.com/api/webhooks/1/x", log, fetchImpl: fake("discord", 404) });
  discord("late_success", { paymentId: "p8" });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(Object.keys(bodies.discord[0]), ["content"]);
  assert.deepEqual(await discord.test(), { configured: true, delivered: false, status: 404, error: "the alert target answered 404" });
  assert.deepEqual(await makeAlert({ log }).test(), { configured: false, delivered: false });
});

test("operator evidence lists every payment and the nodes' report, and the alert test runs; both need the token", async () => {
  const s = setup(new FakeFiberPort(), { alertTest: async () => ({ configured: true, delivered: true, status: 200 }) });
  const t = await tab(s.call);
  const paid = await s.call("POST", t.payUrl, { expectedAmountMinor: "500" }, t.bao.token);
  assert.equal(paid.body.payment.status, "succeeded");
  assert.equal((await s.call("GET", "/api/ops/evidence")).status, 401);
  assert.equal((await s.call("POST", "/api/ops/alert-test")).status, 401);
  const ev = (await s.call("GET", "/api/ops/evidence", undefined, OPS)).body;
  assert.equal(ev.counts.succeeded, 1);
  assert.equal(ev.payments[0].paymentHash, paid.body.payment.paymentHash);
  assert.equal(ev.payments[0].amountMinor, "500");
  assert.equal(JSON.stringify(ev).includes("Secret dinner"), false); // no receipt or tab text
  assert.equal(JSON.stringify(ev).includes(t.bao.token), false);
  assert.deepEqual((await s.call("POST", "/api/ops/alert-test", undefined, OPS)).body, { configured: true, delivered: true, status: 200 });
});

test("the Slack app on Railway's private network gets the alert with the shared bearer token; other plain http is refused", async () => {
  const log = { warn: () => {} };
  const seen: { url: string; auth: string | null; body: any }[] = [];
  const fetchImpl = (async (u: any, init: any) => {
    seen.push({ url: String(u), auth: init.headers.authorization ?? null, body: JSON.parse(init.body) });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const internal = makeAlert({ webhookUrl: "http://evenlane-slack.railway.internal:8080/alerts", webhookToken: "s".repeat(40), log, fetchImpl });
  internal("payment_stuck", { paymentId: "p7", minutes: 31 });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(seen[0].auth, `Bearer ${"s".repeat(40)}`);
  assert.match(seen[0].body.text, /unresolved/);
  assert.deepEqual(await internal.test(), { configured: true, delivered: true, via: "primary", status: 200 });
  // Slack's own webhook never gets the token.
  makeAlert({ webhookUrl: "https://hooks.slack.com/services/T/B/x", webhookToken: "s".repeat(40), log, fetchImpl })("overpaid", { paymentId: "p6" });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(seen.at(-1)!.auth, null);
  const count = seen.length;
  makeAlert({ webhookUrl: "http://example.com/alerts", log, fetchImpl })("overpaid", { paymentId: "p5" });
  makeAlert({ webhookUrl: "http://evil.railway.internal.example.com/x", log, fetchImpl })("overpaid", { paymentId: "p4" });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(seen.length, count);
});

const quietLog = { warn: () => {}, error: () => {} };
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

test("a failed delivery is retried until it gets through", async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    if (calls < 3) throw new Error("connect ECONNREFUSED");
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const errors: string[] = [];
  const a = makeAlert({ webhookUrl: "https://alerts.example/hook", log: { warn: () => {}, error: (_o, m) => errors.push(String(m)) }, retryDelaysMs: [1, 1, 1], fetchImpl });
  a("payment_stuck", { paymentId: "p1" });
  await tick(50);
  assert.equal(calls, 3);
  assert.deepEqual(errors, []);
});

test("when every attempt fails the alert is logged as not delivered", async () => {
  const errors: string[] = [];
  const fetchImpl = (async () => new Response("no", { status: 503 })) as typeof fetch;
  const a = makeAlert({ webhookUrl: "https://alerts.example/hook", log: { warn: () => {}, error: (_o, m) => errors.push(String(m)) }, retryDelaysMs: [1, 1], fetchImpl });
  a("overpaid", { paymentId: "p2" });
  await tick(50);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /NOT delivered/);
});

test("when the Slack app is down the hub posts straight to Slack with the bot token", async () => {
  const seen: { url: string; auth: string | null; body: any }[] = [];
  const fetchImpl = (async (u: any, init: any) => {
    const url = String(u);
    seen.push({ url, auth: init?.headers?.authorization ?? null, body: init?.body ? JSON.parse(init.body) : null });
    if (url.includes("railway.internal")) throw new Error("connect ECONNREFUSED");
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;
  const a = makeAlert({
    webhookUrl: "http://evenlane-slack.railway.internal:8080/alerts",
    webhookToken: "s".repeat(40),
    slackBotToken: "xoxb-test",
    slackChannel: "C123",
    slackApi: "https://slack.example/api",
    log: quietLog,
    retryDelaysMs: [],
    fetchImpl,
  });
  a("payment_stuck", { paymentId: "p3" });
  await tick();
  const direct = seen.find((s) => s.url === "https://slack.example/api/chat.postMessage");
  assert.ok(direct, "posted to chat.postMessage");
  assert.equal(direct!.auth, "Bearer xoxb-test");
  assert.equal(direct!.body.channel, "C123");
  assert.match(direct!.body.text, /unresolved/);
  assert.deepEqual(await a.test(), { configured: true, delivered: true, via: "fallback", status: undefined });
});

test("the watchdog reports a silent Slack app after two failed health checks, straight to Slack", async () => {
  let healthy = true;
  const seen: string[] = [];
  const fetchImpl = (async (u: any) => {
    const url = String(u);
    seen.push(url);
    if (url.endsWith("/health")) return new Response("{}", { status: healthy ? 200 : 503 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;
  const a = makeAlert({
    webhookUrl: "http://evenlane-slack.railway.internal:8080/alerts",
    webhookToken: "s".repeat(40),
    slackBotToken: "xoxb-test",
    slackChannel: "C123",
    slackApi: "https://slack.example/api",
    log: quietLog,
    fetchImpl,
  });
  assert.equal(await a.checkTarget(), true);
  healthy = false;
  assert.equal(await a.checkTarget(), false);
  assert.equal(seen.filter((u) => u.includes("chat.postMessage")).length, 0);
  assert.equal(await a.checkTarget(), false);
  await tick();
  assert.equal(seen.filter((u) => u.includes("chat.postMessage")).length, 1);
  // The news goes only to Slack directly, never to the app that is down.
  assert.equal(seen.filter((u) => u.endsWith("/alerts")).length, 0);
  // A webhook that is not on the private network has no watchdog.
  assert.equal(await makeAlert({ webhookUrl: "https://hooks.slack.com/services/T/B/x", log: quietLog, fetchImpl }).checkTarget(), null);
});

test("the hourly limit survives a restart, and a short shared token turns the webhook off", async () => {
  const store = testStore();
  const memory = { claim: (k: string, at: number, w: number) => store.claimAlert(k, at, w) };
  let posts = 0;
  const fetchImpl = (async () => {
    posts += 1;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  makeAlert({ webhookUrl: "https://alerts.example/hook", log: quietLog, memory, fetchImpl })("rebalance_failed", { reason: "low funds" });
  // A new alerter (as after a restart, or another instance) with the same store does not send it
  // again within the hour, even when both try at the same moment.
  makeAlert({ webhookUrl: "https://alerts.example/hook", log: quietLog, memory, fetchImpl })("rebalance_failed", { reason: "low funds" });
  // The database answers asynchronously (Postgres takes a round trip or two): wait for the first post,
  // then long enough that a second one would have arrived.
  for (let i = 0; i < 100 && posts === 0; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(posts, 1);
  const errors: string[] = [];
  const short = makeAlert({ webhookUrl: "http://evenlane-slack.railway.internal:8080/alerts", webhookToken: "short", log: { warn: () => {}, error: (_o, m) => errors.push(String(m)) }, fetchImpl });
  assert.match(errors[0], /at least 32 characters/);
  assert.deepEqual(await short.test(), { configured: false, delivered: false });
});

test("node errors and Railway deploy failures become alerts; both routes are protected", async () => {
  const RW = "r".repeat(40);
  const s = setup(new FakeFiberPort(), { railwayWebhookToken: RW });
  const body = { node: "a", module: "fnn::watchtower::actor", message: "Failed to get transactions" };
  assert.equal((await s.call("POST", "/api/ops/node-alert", body)).status, 401);
  assert.equal((await s.call("POST", "/api/ops/node-alert", { ...body, node: "c" }, OPS)).status, 400);
  assert.equal((await s.call("POST", "/api/ops/node-alert", body, OPS)).status, 200);
  const nodeAlert = s.alerts.find((a) => a.kind === "node_error");
  assert.equal(nodeAlert?.info.key, "a:fnn::watchtower::actor");

  assert.equal((await s.call("POST", `/api/ops/railway/${"x".repeat(40)}`, { type: "Deployment.crashed" })).status, 404);
  const ignored = await s.call("POST", `/api/ops/railway/${RW}`, { type: "Deployment.deployed" });
  assert.deepEqual(ignored.body, { ok: true, ignored: true });
  const crashed = await s.call("POST", `/api/ops/railway/${RW}`, {
    type: "Deployment.crashed",
    resource: { service: { name: "fiber-nodes" }, environment: { name: "production" }, deployment: { id: "d1" } },
  });
  assert.equal(crashed.status, 200);
  const deploy = s.alerts.find((a) => a.kind === "deploy_failed");
  assert.equal(deploy?.info.service, "fiber-nodes");
  assert.equal(deploy?.info.event, "Deployment.crashed");
  // Without a configured secret the route does not exist.
  const off = setup(new FakeFiberPort());
  assert.equal((await off.call("POST", `/api/ops/railway/${RW}`, { type: "Deployment.crashed" })).status, 404);
});

test("alert text leaves out the internal key and empty fields", async () => {
  let text = "";
  const fetchImpl = (async (_u: any, init: any) => {
    text = JSON.parse(init.body).text;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  makeAlert({ webhookUrl: "https://hooks.slack.com/services/T/B/x", log: quietLog, fetchImpl })("deploy_failed", { key: "svc:d1", service: "fiber-nodes", deployment: "", commit: undefined });
  await tick();
  assert.match(text, /service: fiber-nodes/);
  assert.doesNotMatch(text, /key:|deployment:|commit:/);
});
