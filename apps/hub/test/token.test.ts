// Tabs that settle in a stablecoin (a token the hub offers) instead of CKB.
import { testStore } from "./test-store.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeFiberPort } from "../../../packages/fiber-port/test/fake-port.ts";
import { buildApp } from "../src/app.ts";

const TUSD = {
  name: "tUSD",
  displayDecimals: 8,
  peg: "USD",
  script: {
    codeHash: "0x25c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb",
    hashType: "type" as const,
    args: "0x278f92ec82e61b09ac205843ff0197ecb7c31fd311b5e889e1cbf8a8e8c2e5da",
  },
  maxPaymentMinor: "2000000000", // 20 tUSD
  tabDailyMinor: "5000000000", // 50 tUSD
};

function setup() {
  const port = new FakeFiberPort();
  const routes: unknown[] = [];
  const realCheck = port.checkRoute.bind(port);
  port.checkRoute = async (input: Parameters<FakeFiberPort["checkRoute"]>[0] & { asset?: unknown }) => {
    routes.push(input.asset);
    return realCheck();
  };
  const store = testStore();
  // CKB caps low enough that a tUSD payment would trip them if it were counted as CKB.
  const app = buildApp({ store, port, pollMs: 1, pollTimeoutMs: 50, tokens: [TUSD], tripDailyCapMinor: 100_000_000n, maxPaymentMinor: 100_000_000n });
  const call = async (method: string, url: string, body?: unknown, token?: string) => {
    const res = await app.inject({ method: method as any, url, payload: body as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.statusCode, body: res.json() as any };
  };
  return { port, store, call, routes };
}

async function tab(s: ReturnType<typeof setup>, asset: object, totalMinor = "3000000000") {
  const c = await s.call("POST", "/api/trips", { name: "Dinner", displayName: "Ada", asset });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const t = c.body.trip.id;
  const b = await s.call("POST", "/api/trips/join", { joinCode: c.body.trip.joinCode, displayName: "Bao" });
  await s.call("POST", `/api/trips/${t}/receipts`, { totalMinor, memo: "Dinner", splitMode: "equal" }, c.body.token);
  const v = await s.call("GET", `/api/trips/${t}`, undefined, b.body.token);
  return { t, trip: c.body.trip, ada: c.body.token, bao: b.body.token, ob: v.body.obligations[0], view: v.body };
}

test("the hub lists the tokens it offers, and a tab can be started in one", async () => {
  const s = setup();
  const h = await s.call("GET", "/api/health");
  assert.deepEqual(h.body.assets, [
    { kind: "ckb", name: "CKB", displayDecimals: 8 },
    { kind: "udt", name: "tUSD", displayDecimals: 8, peg: "USD" },
  ]);
  // The name is enough (any case); the hub fills in the token's script from its own list.
  const { trip } = await tab(s, { kind: "udt", name: "tusd" });
  assert.deepEqual(trip.asset, { kind: "udt", name: "tUSD", displayDecimals: 8, script: TUSD.script });
  // A token the hub doesn't offer is refused; nothing is created.
  const bad = await s.call("POST", "/api/trips", { name: "X", displayName: "Ada", asset: { kind: "udt", name: "DOGE" } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, "UNKNOWN_ASSET");
  // A client can't smuggle in a script of its own.
  const smuggled = await s.call("POST", "/api/trips", { name: "X", displayName: "Ada", asset: { kind: "udt", name: "tUSD", script: { codeHash: "0x" + "00".repeat(32), hashType: "type", args: "0x" } } });
  assert.equal(smuggled.status, 201);
  assert.deepEqual(smuggled.body.trip.asset.script, TUSD.script);
});

test("a tUSD share is paid in tUSD, over a tUSD channel, under the token's own caps", async () => {
  const s = setup();
  const { t, bao, ob, view } = await tab(s, { kind: "udt", name: "tUSD" });
  assert.equal(ob.amountMinor, "1500000000"); // 15 tUSD each
  // The token's caps apply, not the (much lower) CKB ones.
  assert.equal(view.limits.maxPaymentMinor, "2000000000");
  assert.equal(view.limits.tabLeftTodayMinor, "5000000000");
  const paid = await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/pay`, { expectedAmountMinor: "1500000000" }, bao);
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(paid.body.payment.status, "succeeded");
  // The route check was asked for the tab's token.
  assert.deepEqual(s.routes.at(-1), { kind: "udt", name: "tUSD", displayDecimals: 8, script: TUSD.script });
  // Public totals keep each asset apart; the CKB total is unchanged.
  const stats = (await s.call("GET", "/api/stats")).body;
  assert.equal(stats.settledMinor, "0");
  assert.equal(stats.settledByAsset.tusd, "1500000000");
  // The proof page says which token was paid.
  const proof = await s.call("GET", `/api/proof/${paid.body.payment.paymentHash}`);
  assert.equal(proof.body.asset.name, "tUSD");
});

test("a token tab's caps are counted in that token only", async () => {
  const s = setup();
  // 60 tUSD each: above the 20 tUSD single-payment cap.
  const { t, bao, ob } = await tab(s, { kind: "udt", name: "tUSD" }, "12000000000");
  const big = await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/pay`, { amountMinor: "2500000000" }, bao);
  assert.equal(big.status, 422);
  assert.equal(big.body.error, "PAYMENT_TOO_LARGE");
  assert.match(big.body.message, /20 tUSD/);
  for (const part of ["2000000000", "2000000000"]) {
    assert.equal((await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/pay`, { amountMinor: part }, bao)).status, 200);
  }
  // 40 of the 50 tUSD a day this tab may send are spent; 20 more is over.
  const over = await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/pay`, { amountMinor: "2000000000" }, bao);
  assert.equal(over.status, 429);
  assert.equal(over.body.error, "TAB_BUDGET");
  // A CKB tab on the same hub still has its whole CKB budget.
  const c = await tab(s, { kind: "ckb", network: "testnet" }, "100000000");
  assert.equal(c.view.limits.tabLeftTodayMinor, "100000000");
});

test("an own-node tUSD tab only accepts tUSD invoices", async () => {
  const s = setup();
  const created = await s.call("POST", "/api/trips", { name: "T", displayName: "Ada", settlement: "own", asset: { kind: "udt", name: "tUSD" } });
  const t = created.body.trip.id;
  const b = await s.call("POST", "/api/trips/join", { joinCode: created.body.trip.joinCode, displayName: "Bao" });
  await s.call("POST", `/api/trips/${t}/members/me/fiber-node`, { fiberPubkey: "02" + "ad".repeat(32) }, created.body.token);
  await s.call("POST", `/api/trips/${t}/receipts`, { totalMinor: "200000000", memo: "x", splitMode: "equal" }, created.body.token);
  const ob = (await s.call("GET", `/api/trips/${t}`, undefined, b.body.token)).body.obligations[0];
  const ckbInvoice = s.port.issue("100000000", "02" + "ad".repeat(32));
  const wrong = await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/invoice`, { invoice: ckbInvoice.invoiceAddress }, created.body.token);
  assert.equal(wrong.status, 422);
  assert.equal(wrong.body.error, "ASSET_MISMATCH");
  const tusdInvoice = s.port.issue("100000000", "02" + "ad".repeat(32), created.body.trip.asset);
  const right = await s.call("POST", `/api/trips/${t}/obligations/${ob.id}/invoice`, { invoice: tusdInvoice.invoiceAddress }, created.body.token);
  assert.equal(right.status, 201, JSON.stringify(right.body));
});
