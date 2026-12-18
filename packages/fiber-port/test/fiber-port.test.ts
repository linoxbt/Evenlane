import { test } from "node:test";
import assert from "node:assert/strict";
import { MockFiberPort, isChannelReady, mapPaymentStatus, parseMemberNodeMap, currencyFor } from "../src/index.ts";

test("mock adapter: mock_ hashes, immediate success, amount check", async () => {
  const port = new MockFiberPort();
  const asset = { kind: "ckb", displayDecimals: 8, network: "testnet" } as const;
  const inv = await port.createInvoice({ creditorMemberId: "a", amountMinor: "5", memo: "x", asset });
  assert.match(inv.paymentHash, /^mock_[0-9A-Z]{26}$/);
  assert.match(inv.invoiceAddress, /^mockinv_[0-9A-Z]{26}$/);
  assert.equal(inv.paymentHash.slice(5), inv.invoiceAddress.slice(8));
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
