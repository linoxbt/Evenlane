// A retry whose invoice is slow must not send once an earlier attempt turns out to have succeeded.
import { testStore } from "./test-store.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { FiberError, type FiberPort } from "@evenlane/fiber-port";
import { buildApp } from "../src/app.ts";
import { Store } from "../src/store.ts";

test("a retry does not send after an earlier attempt settles the share mid-flight", async () => {
  const store = testStore();
  let n = 0, sends = 0;
  const found = new Set<string>();
  let releaseInvoice: (() => void) | null = null;
  const hash = (i: number) => "0x" + String(i).repeat(64).slice(0, 64);
  const port: FiberPort = {
    mode: "live",
    checkRoute: async () => {},
    createInvoice: async () => {
      const i = ++n;
      if (i === 2) await new Promise<void>((r) => (releaseInvoice = r));
      return { invoiceAddress: `fibt${i}`, paymentHash: hash(i) };
    },
    payInvoice: async (inp) => { sends++; return { paymentHash: hash(Number(inp.invoiceAddress.slice(4))), status: "pending", feeMinor: null, error: null }; },
    getPayment: async (i) => {
      if (!found.has(i.paymentHash)) throw new FiberError("PAYMENT_NOT_FOUND", "nf", 404);
      return { paymentHash: i.paymentHash, status: "succeeded", feeMinor: "0", error: null };
    },
  };
  const app = buildApp({ store, port, pollMs: 1, pollTimeoutMs: 5, payRespondWithinMs: 50, notFoundAfterMs: 0, recheckEveryMs: 0 });
  const call = async (m: string, url: string, body?: unknown, token?: string) => {
    const r = await app.inject({ method: m as any, url, payload: body as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: r.statusCode, body: r.json() as any };
  };
  const a = await call("POST", "/api/trips", { name: "T", displayName: "Ada" });
  const b = await call("POST", "/api/trips/join", { joinCode: a.body.trip.joinCode, displayName: "Bao" });
  const tripId = a.body.trip.id;
  await call("POST", `/api/trips/${tripId}/receipts`, { totalMinor: "1000", memo: "x", splitMode: "equal" }, a.body.token);
  const v = await call("GET", `/api/trips/${tripId}`, undefined, b.body.token);
  const ob = v.body.obligations.find((o: any) => o.fromMemberId === b.body.member.id);
  const url = `/api/trips/${tripId}/obligations/${ob.id}/pay`;
  const p1 = await call("POST", url, {}, b.body.token);
  await app.payments.drain(1000);
  await app.payments.sweep(); // NOT_SENT inferred
  assert.equal((await store.payment(p1.body.payment.id))!.status, "failed");
  // retry starts; its invoice call is slow
  const p2 = call("POST", url, {}, b.body.token);
  await new Promise((r) => setTimeout(r, 20));
  // node now reports P1 did succeed (late success) -> obligation settled by P1
  found.add(hash(1));
  await app.payments.sweep();
  assert.equal((await store.obligation(ob.id))!.status, "paid");
  releaseInvoice!();
  await p2; await app.payments.drain(1000);
  assert.equal(sends, 1, "only the first attempt reached send_payment");
  const p2row = (await store.payments(tripId)).find((p) => p.id !== p1.body.payment.id)!;
  assert.equal(p2row.status, "failed");
  assert.match(p2row.error ?? "", /^SHARE_CHANGED/);
  const before = (await store.snapshot()); (await store.rebuildProjection()); assert.deepEqual((await store.snapshot()), before);
});
