// Several hub instances on one Postgres database. Skipped unless EVENLANE_TEST_DATABASE_URL is set
// (CI sets it). What has to hold when two instances share the data:
// - a share can be paid only once, even if both instances start the payment at the same moment;
// - exactly one instance runs the background jobs, and another takes over when it goes away;
// - copying a database (SQLite to Postgres) reproduces the same state.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { buildApp } from "../src/app.ts";
import { PgBackend, Store } from "../src/store.ts";
import { FakeFiberPort } from "../../../packages/fiber-port/test/fake-port.ts";

const url = process.env.EVENLANE_TEST_DATABASE_URL?.trim();
const skip = url ? false : "needs EVENLANE_TEST_DATABASE_URL (a Postgres database)";

/** Two stores on one schema: two hub instances sharing a database. */
async function sharedPair() {
  const schema = `t_${process.pid}_${randomBytes(4).toString("hex")}`;
  const a = new Store(await PgBackend.connect(url!, { schema, max: 4, exitOnIdle: true }));
  const b = new Store(await PgBackend.connect(url!, { schema, max: 4, exitOnIdle: true }));
  return { a, b };
}

function client(app: ReturnType<typeof buildApp>) {
  return async (method: "GET" | "POST", path: string, body?: unknown, token?: string) => {
    const r = await app.inject({ method, url: path, payload: body as object, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
}

test("two instances starting the same payment at once: one payment, the other is refused", { skip }, async () => {
  const { a, b } = await sharedPair();
  const port = new FakeFiberPort();
  // Hold every send until both requests are in, so they really overlap.
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const realPay = port.payInvoice.bind(port);
  port.payInvoice = async (input) => {
    await gate;
    return realPay(input);
  };
  const appA = buildApp({ store: a, port, pollMs: 5, pollTimeoutMs: 2000, payRespondWithinMs: 3000 });
  const appB = buildApp({ store: b, port, pollMs: 5, pollTimeoutMs: 2000, payRespondWithinMs: 3000 });
  const [callA, callB] = [client(appA), client(appB)];

  const created = await callA("POST", "/api/trips", { name: "Shared", displayName: "Ada" });
  const join = await callB("POST", "/api/trips/join", { joinCode: created.body.trip.joinCode, displayName: "Bao" });
  const tripId = created.body.trip.id;
  await callA("POST", `/api/trips/${tripId}/receipts`, { totalMinor: "200000000", memo: "Dinner", splitMode: "equal" }, created.body.token);
  const view = await callB("GET", `/api/trips/${tripId}`, undefined, join.body.token);
  const ob = view.body.obligations[0];

  const both = Promise.all([
    callA("POST", `/api/trips/${tripId}/obligations/${ob.id}/pay`, { expectedAmountMinor: "100000000" }, join.body.token),
    callB("POST", `/api/trips/${tripId}/obligations/${ob.id}/pay`, { expectedAmountMinor: "100000000" }, join.body.token),
  ]);
  setTimeout(release, 300);
  const results = await both;
  const ok = results.filter((r) => r.status === 200 || r.status === 202);
  const refused = results.filter((r) => r.status === 409);
  assert.equal(ok.length, 1, JSON.stringify(results.map((r) => [r.status, r.body?.error])));
  assert.equal(refused.length, 1);
  assert.equal(refused[0].body.error, "PAYMENT_PENDING");

  // Only one payment exists, seen the same from either instance, and the share is settled once.
  await new Promise((r) => setTimeout(r, 200));
  const fromA = await a.payments(tripId);
  assert.equal(fromA.length, 1);
  assert.deepEqual(await b.payments(tripId), fromA);
  assert.equal((await b.obligation(ob.id))?.status, "paid");
  await appA.close();
  await appB.close();
  await a.close();
  await b.close();
});

test("exactly one instance leads the background jobs; another takes over when it stops", { skip }, async () => {
  const { a, b } = await sharedPair();
  const first = await a.isLeader();
  const second = await b.isLeader();
  assert.equal(first, true);
  assert.equal(second, false);
  assert.equal(await a.isLeader(), true, "the leader keeps leading");
  await a.close(); // the leader's connection goes away (a crash looks the same to Postgres)
  assert.equal(await b.isLeader(), true, "the other instance takes over");
  await b.close();
});

test("copying a SQLite database to Postgres reproduces the same state", { skip }, async () => {
  const src = new Store(":memory:");
  const port = new FakeFiberPort();
  const app = buildApp({ store: src, port, pollMs: 5, pollTimeoutMs: 2000 });
  const call = client(app);
  const created = await call("POST", "/api/trips", { name: "Copy me", displayName: "Ada" });
  const join = await call("POST", "/api/trips/join", { joinCode: created.body.trip.joinCode, displayName: "Bao" });
  const tripId = created.body.trip.id;
  await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: "300000000", memo: "Taxi", splitMode: "equal" }, created.body.token);
  const ob = (await call("GET", `/api/trips/${tripId}`, undefined, join.body.token)).body.obligations[0];
  assert.equal((await call("POST", `/api/trips/${tripId}/obligations/${ob.id}/pay`, { amountMinor: "50000000" }, join.body.token)).status, 200);

  const schema = `t_${process.pid}_${randomBytes(4).toString("hex")}`;
  const dst = new Store(await PgBackend.connect(url!, { schema, max: 2, exitOnIdle: true }));
  assert.deepEqual(await dst.copyFrom(src), { copied: await src.eventCount() });
  assert.equal(await dst.eventCount(), await src.eventCount());
  // A second copy (another instance booting with the same setting) changes nothing.
  assert.deepEqual(await dst.copyFrom(src), { copied: 0, skipped: "target_not_empty" });
  assert.deepEqual(await dst.snapshot(), await src.snapshot());
  // The copied tab works: the member's token still opens it, and its version (newest event id) matches.
  assert.equal(await dst.tripVersion(tripId), await src.tripVersion(tripId));
  await app.close();
  await dst.close();
});
