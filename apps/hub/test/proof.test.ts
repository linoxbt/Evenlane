// Payment proof: the secret learned by paying is stored only if it hashes to the payment hash,
// and anyone can fetch it to check.
import { testStore } from "./test-store.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { FakeFiberPort } from "../../../packages/fiber-port/test/fake-port.ts";
import type { FiberPayResult } from "@evenlane/fiber-port";
import { buildApp } from "../src/app.ts";
import { Store } from "../src/store.ts";

function setup(port = new FakeFiberPort()) {
  const store = testStore();
  const app = buildApp({ store, port, pollMs: 1, pollTimeoutMs: 20 });
  const call = async (method: string, url: string, body?: unknown, token?: string) => {
    const res = await app.inject({ method: method as any, url, payload: body as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.statusCode, body: res.json() as any };
  };
  return { store, call };
}

async function payOnce(call: ReturnType<typeof setup>["call"]) {
  const c = await call("POST", "/api/trips", { name: "T", displayName: "Ada" });
  const b = await call("POST", "/api/trips/join", { joinCode: c.body.trip.joinCode, displayName: "Bao" });
  await call("POST", `/api/trips/${c.body.trip.id}/receipts`, { totalMinor: "200", memo: "x", splitMode: "equal" }, c.body.token);
  const v = await call("GET", `/api/trips/${c.body.trip.id}`, undefined, b.body.token);
  return call("POST", `/api/trips/${c.body.trip.id}/obligations/${v.body.obligations[0].id}/pay`, {}, b.body.token);
}

test("a settled payment stores the payer node's secret and serves a checkable proof", async () => {
  const { call } = setup();
  const paid = await payOnce(call);
  const p = paid.body.payment;
  assert.match(p.preimage, /^0x[0-9a-f]{64}$/);
  assert.equal(p.payeePubkey, "02" + "fa".repeat(32));
  const proof = (await call("GET", `/api/proof/${p.paymentHash}`)).body;
  assert.equal("0x" + createHash("sha256").update(Buffer.from(proof.preimage.slice(2), "hex")).digest("hex"), proof.paymentHash);
  assert.equal(proof.invoiceAddress, undefined); // the invoice carries a description; it is not published
  assert.equal(proof.custody, "hub");
  assert.equal((await call("GET", "/api/proof/0x" + "00".repeat(32))).status, 404);
  assert.equal((await call("GET", "/api/proof/nothex")).status, 400);
});

test("a preimage that does not match the hash is not stored", async () => {
  const port = new FakeFiberPort();
  const real = port.payInvoice.bind(port);
  port.payInvoice = async (i) => ({ ...(await real(i)), preimage: "0x" + "00".repeat(32) }) as FiberPayResult;
  const { call } = setup(port);
  const paid = await payOnce(call);
  assert.equal(paid.body.payment.status, "succeeded");
  assert.equal(paid.body.payment.preimage, undefined);
});

test("the operator freeze switch refuses new payments and sends nothing", async () => {
  const port = new FakeFiberPort();
  const store = testStore();
  const app = buildApp({ store, port, pollMs: 1, pollTimeoutMs: 20, paymentsFrozen: true });
  const call = async (method: string, url: string, body?: unknown, token?: string) => {
    const res = await app.inject({ method: method as any, url, payload: body as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.statusCode, body: res.json() as any };
  };
  const res = await payOnce(call);
  assert.equal(res.status, 503);
  assert.equal(res.body.error, "PAYMENTS_PAUSED");
  assert.equal((await store.spentSince("1970-01-01T00:00:00.000Z")), 0n);
});
