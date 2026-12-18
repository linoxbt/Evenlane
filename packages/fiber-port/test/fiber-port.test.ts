import { test } from "node:test";
import assert from "node:assert/strict";
import { isChannelReady, mapPaymentStatus, parseMemberNodeMap, currencyFor } from "../src/index.ts"
import { FakeFiberPort } from "./fake-port.ts";

test("fake adapter (test double): 0x hashes, immediate success, amount check", async () => {
  const port = new FakeFiberPort();
  const asset = { kind: "ckb", displayDecimals: 8, network: "testnet" } as const;
  const inv = await port.createInvoice({ creditorMemberId: "a", amountMinor: "5", memo: "x", asset });
  assert.match(inv.paymentHash, /^0x[0-9a-f]{64}$/);
  assert.match(inv.invoiceAddress, /^fibt1[0-9a-z]{26}$/);
  await assert.rejects(port.payInvoice({ debtorMemberId: "b", invoiceAddress: inv.invoiceAddress, amountMinor: "6", asset }), { code: "AMOUNT_MISMATCH" });
  const r = await port.payInvoice({ debtorMemberId: "b", invoiceAddress: inv.invoiceAddress, amountMinor: "5", asset });
  assert.equal(r.status, "succeeded");
  assert.equal(r.feeMinor, "0");
  assert.deepEqual(await port.getPayment({ debtorMemberId: "b", paymentHash: inv.paymentHash }), r);
});

test("channel state normalization (§11.4)", () => {
  assert.ok(isChannelReady({ state_name: "ChannelReady", state_flags: [] }));
  assert.ok(isChannelReady("ChannelReady"));
  assert.ok(isChannelReady("CHANNEL_READY"));
  assert.ok(!isChannelReady({ state_name: "AwaitingChannelReady" }));
  assert.ok(!isChannelReady(undefined));
});

test("payment status mapping (§11.8)", () => {
  assert.equal(mapPaymentStatus("Success"), "succeeded");
  assert.equal(mapPaymentStatus("Failed"), "failed");
  assert.equal(mapPaymentStatus("Inflight"), "pending");
  assert.equal(mapPaymentStatus("Created"), "pending");
});

test("member node map and currency", () => {
  const m = parseMemberNodeMap("01ADA:payee, 01BAO:payer,bad,01X:other");
  assert.deepEqual([...m.entries()], [["01ADA", "payee"], ["01BAO", "payer"]]);
  assert.equal(currencyFor({ kind: "ckb", displayDecimals: 8, network: "testnet" }), "Fibt");
  assert.equal(currencyFor({ kind: "ckb", displayDecimals: 8, network: "mainnet" }), "Fibb");
});
