// LiveFiberPort against a stubbed JSON-RPC node (no network).
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LiveFiberPort, FiberError, fiberPortFromEnv, sanitizeNodeText } from "../src/index.ts";

type Call = { url: string; method: string; params: any };
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** handler(method, params, url) returns {result} | {error} | throws (transport failure). */
function stubNode(handler: (method: string, params: any, url: string) => any): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: any) => {
    const body = JSON.parse(init.body);
    calls.push({ url, method: body.method, params: body.params[0] });
    const out = await handler(body.method, body.params[0], url);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...out }), { status: 200, headers: { "content-type": "application/json" } });
  }) as any;
  return calls;
}

const PAYER = "http://10.0.0.1:8227";
const PAYEE = "http://10.0.0.2:8237";
const asset = { kind: "ckb", displayDecimals: 8, network: "testnet" } as const;
const port = (extra: Partial<ConstructorParameters<typeof LiveFiberPort>[0]> = {}) =>
  new LiveFiberPort({
    payer: { url: PAYER },
    payee: { url: PAYEE },
    memberRoles: () => new Map([["bao", "payer"], ["ada", "payee"]]),
    log: () => {},
    ...extra,
  });
const HASH = "0x" + "ab".repeat(32);

test("createInvoice lets the payee node generate the secret, and returns the node's hash and payee key", async () => {
  const PK = "03" + "cd".repeat(32);
  const calls = stubNode((m) => (m === "new_invoice" ? { result: { invoice_address: "fibt1abc", invoice: { data: { payment_hash: HASH.toUpperCase(), attrs: [{ description: "d" }, { payee_public_key: PK }] } } } } : { result: {} }));
  const inv = await port().createInvoice({ creditorMemberId: "ada", amountMinor: "333333333", memo: "dinner", asset });
  const p = calls[0].params;
  assert.equal(calls[0].url, PAYEE);
  assert.equal(p.amount, "0x13de4355");
  assert.equal(p.currency, "Fibt");
  assert.equal(p.final_expiry_delta, "0x36ee800");
  assert.equal(p.hash_algorithm, "sha256");
  assert.equal(p.payment_preimage, undefined, "the hub must not choose the payment secret");
  assert.equal(p.payment_hash, undefined);
  assert.deepEqual(inv, { invoiceAddress: "fibt1abc", paymentHash: HASH, payeePubkey: PK });
  // No hash from the node: nothing can be tracked, so it fails before any payment exists.
  stubNode(() => ({ result: { invoice_address: "fibt1abc", invoice: { data: {} } } }));
  await assert.rejects(port().createInvoice({ creditorMemberId: "ada", amountMinor: "1", memo: "x", asset }), (e: FiberError) => e.code === "INVOICE_FAILED" && e.notSent);
});

test("createInvoice retries once with final_cltv when the field is unknown, and failures are notSent", async () => {
  const calls = stubNode((_m, p) => (p.final_expiry_delta ? { error: { code: -32602, message: "unknown field `final_expiry_delta`" } } : { result: { invoice_address: "fibt1x", invoice: { data: { payment_hash: HASH } } } }));
  const lp = port();
  await lp.createInvoice({ creditorMemberId: "ada", amountMinor: "1", memo: "x", asset });
  assert.deepEqual(calls.map((c) => Object.keys(c.params).includes("final_cltv")), [false, true]);
  stubNode(() => ({ error: { code: -1, message: "boom" } }));
  await assert.rejects(lp.createInvoice({ creditorMemberId: "ada", amountMinor: "1", memo: "x", asset }), (e: FiberError) => e.code === "INVOICE_FAILED" && e.notSent);
});

test("payInvoice refuses a mismatched amount or currency before sending", async () => {
  const calls = stubNode((m) => (m === "parse_invoice" ? { result: { invoice: { amount: "0x5", currency: "Fibt", data: { payment_hash: HASH } } } } : { result: {} }));
  await assert.rejects(port().payInvoice({ debtorMemberId: "bao", invoiceAddress: "fibt1", amountMinor: "6", asset }), (e: FiberError) => e.code === "AMOUNT_MISMATCH" && e.notSent);
  stubNode((m) => (m === "parse_invoice" ? { result: { invoice: { amount: "0x5", currency: "Fibb", data: { payment_hash: HASH } } } } : { result: {} }));
  await assert.rejects(port().payInvoice({ debtorMemberId: "bao", invoiceAddress: "fibt1", amountMinor: "5", asset }), (e: FiberError) => e.code === "CURRENCY_MISMATCH" && e.notSent);
  assert.ok(!calls.some((c) => c.method === "send_payment"));
});

const parseOk = { result: { invoice: { amount: "0x5", currency: "Fibt", data: { payment_hash: HASH } } } };

test("send_payment refused and no session on the node -> PAYMENT_REJECTED, notSent, no URL in the public message", async () => {
  stubNode((m) => {
    if (m === "parse_invoice") return parseOk;
    if (m === "send_payment") return { error: { code: -32000, message: `Failed to build route to http://10.0.0.2:8237` } };
    if (m === "get_payment") return { error: { code: -32000, message: `InvalidParameter: Payment session not found: Hash256(${HASH})` } };
  });
  await assert.rejects(port().payInvoice({ debtorMemberId: "bao", invoiceAddress: "fibt1", amountMinor: "5", asset }), (e: FiberError) => {
    assert.equal(e.code, "PAYMENT_REJECTED");
    assert.ok(e.notSent);
    assert.ok(!/10\.0\.0|http/.test(e.publicMessage), e.publicMessage);
    return true;
  });
});

test("send_payment unclear (transport failure) -> pending, never thrown as not sent", async () => {
  stubNode((m) => {
    if (m === "parse_invoice") return parseOk;
    throw new Error("socket hang up"); // send_payment and the follow-up get_payment both fail
  });
  const r = await port().payInvoice({ debtorMemberId: "bao", invoiceAddress: "fibt1", amountMinor: "5", asset });
  assert.deepEqual([r.status, r.paymentHash], ["pending", HASH]);
});

test("send_payment errored but the node has a session -> its real status is returned", async () => {
  stubNode((m) => {
    if (m === "parse_invoice") return parseOk;
    if (m === "send_payment") return { error: { code: -32000, message: "duplicated payment" } };
    if (m === "get_payment") return { result: { payment_hash: HASH, status: "Inflight", fee: "0x0" } };
  });
  const r = await port().payInvoice({ debtorMemberId: "bao", invoiceAddress: "fibt1", amountMinor: "5", asset });
  assert.equal(r.status, "pending");
});

test("getPayment maps status and hex fee; unknown hash -> PAYMENT_NOT_FOUND; node text is sanitized", async () => {
  stubNode(() => ({ result: { payment_hash: HASH.toUpperCase(), status: "Success", fee: "0x3e8" } }));
  assert.deepEqual(await port().getPayment({ debtorMemberId: "bao", paymentHash: HASH }), { paymentHash: HASH, status: "succeeded", feeMinor: "1000", error: null, preimage: null });
  // A settled payment carries the secret the payer node learned.
  const PRE = "0x" + "11".repeat(32);
  stubNode(() => ({ result: { payment_hash: HASH, status: "Success", fee: "0x0", payment_preimage: PRE.toUpperCase().replace("0X", "0x") } }));
  assert.equal((await port().getPayment({ debtorMemberId: "bao", paymentHash: HASH })).preimage, PRE);
  stubNode(() => ({ result: { status: "Failed", failed_error: "no route via 10.0.0.9:8119 see https://x.y/z" } }));
  const f = await port().getPayment({ debtorMemberId: "bao", paymentHash: HASH });
  assert.equal(f.status, "failed");
  assert.ok(!/10\.0\.0|https/.test(f.error!), f.error!);
  // Without a recorded payer node, "not found" proves nothing.
  stubNode(() => ({ error: { code: -32000, message: "Payment session not found" } }));
  await assert.rejects(port().getPayment({ debtorMemberId: "bao", paymentHash: HASH }), { code: "PAYMENT_UNVERIFIABLE" });
  assert.equal(sanitizeNodeText("x".repeat(500)).length, 160);
});

test("review H1: a payment is checked on the node that sent it; not-found counts only from that same node", async () => {
  const PK = "02" + "aa".repeat(32);
  let nodeKey = PK;
  const calls = stubNode((m) => {
    if (m === "node_info") return { result: { pubkey: nodeKey } };
    if (m === "get_payment") return { error: { code: -32000, message: `InvalidParameter: Payment session not found: Hash256(${HASH})` } };
    return { result: {} };
  });
  // Bao has since been rebound to the payee node: the check still goes to the payer node that sent it.
  const rebound = port({ memberRoles: () => new Map([["bao", "payee"]]) });
  await assert.rejects(rebound.getPayment({ debtorMemberId: "bao", paymentHash: HASH, payerNode: `payer:${PK}` }), { code: "PAYMENT_NOT_FOUND" });
  assert.ok(calls.filter((c) => c.method === "get_payment").every((c) => c.url === PAYER));
  // The payer node was replaced (different pubkey): its "not found" is not evidence.
  nodeKey = "03" + "bb".repeat(32);
  await assert.rejects(rebound.getPayment({ debtorMemberId: "bao", paymentHash: HASH, payerNode: `payer:${PK}` }), { code: "PAYER_NODE_CHANGED" });
  // Only the exact session-not-found answer counts; other "not found" errors are just errors.
  stubNode(() => ({ error: { code: -32000, message: "Channel not found" } }));
  await assert.rejects(port().getPayment({ debtorMemberId: "bao", paymentHash: HASH, payerNode: `payer:${PK}` }), { code: "NODE_RPC_ERROR" });
  // payerNodeFor records role and pubkey.
  stubNode((m) => (m === "node_info" ? { result: { pubkey: PK } } : { result: {} }));
  assert.equal(await port().payerNodeFor("bao"), `payer:${PK}`);
});

test("checkRoute: unbound, cap, not ready, insufficient balance, ok", async () => {
  const chan = (state: any, local: string, offered = "0x0") => ({ state, local_balance: local, offered_tlc_balance: offered });
  let channels: any[] = [];
  stubNode((m) => (m === "node_info" ? { result: { pubkey: "02" + "cd".repeat(32) } } : { result: { channels } }));
  const lp = port({ maxPaymentMinor: 1000n });
  const go = (amountMinor: string, debtor = "bao", creditor = "ada") => lp.checkRoute({ debtorMemberId: debtor, creditorMemberId: creditor, amountMinor });
  await assert.rejects(go("1", "cho"), (e: FiberError) => e.code === "MEMBER_NODE_UNBOUND" && e.notSent);
  await assert.rejects(go("1001"), { code: "PAYMENT_TOO_LARGE" });
  channels = [chan({ state_name: "AwaitingChannelReady" }, "0x1000")];
  await assert.rejects(go("5"), { code: "CHANNEL_NOT_READY" });
  channels = [chan({ state_name: "ChannelReady" }, "0x64", "0x60")]; // 100 local, 96 in flight
  await assert.rejects(go("5"), { code: "INSUFFICIENT_BALANCE" });
  channels = [chan({ state_name: "ChannelReady" }, "0x64")];
  await go("100");
});

test("the member map file is re-read only when it changes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "evenlane-map-"));
  const file = join(dir, "map.txt");
  writeFileSync(file, "bao:payer\n");
  const lp = fiberPortFromEnv({ FIBER_MODE: "live", EVENLANE_PAYER_RPC_URL: PAYER, EVENLANE_PAYEE_RPC_URL: PAYEE, EVENLANE_MEMBER_NODE_MAP: "ada:payee", EVENLANE_MEMBER_NODE_MAP_FILE: file }) as any;
  const roles = () => [...lp.cfg.memberRoles().entries()].sort();
  assert.deepEqual(roles(), [["ada", "payee"], ["bao", "payer"]]);
  writeFileSync(file, "bao:payer\ncho:payer\n");
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(roles(), [["ada", "payee"], ["bao", "payer"], ["cho", "payer"]]);
  assert.throws(() => fiberPortFromEnv({ FIBER_MODE: "live", EVENLANE_PAYER_RPC_URL: PAYER, EVENLANE_PAYEE_RPC_URL: PAYEE, EVENLANE_MAX_PAYMENT_MINOR: "1.5" }));
});

test("auto binding: unmapped members fall back to autoRole; two guests on one node get SAME_NODE", async () => {
  stubNode((m) => (m === "node_info" ? { result: { pubkey: "02" + "cd".repeat(32) } } : { result: { channels: [] } }));
  const roles: Record<string, "payer" | "payee"> = { org: "payee", g1: "payer", g2: "payer" };
  const lp = port({ memberRoles: () => new Map(), autoRole: (id) => roles[id] });
  assert.match(await lp.payerNodeFor("g1"), /^payer:/);
  await assert.rejects(lp.checkRoute({ debtorMemberId: "g1", creditorMemberId: "g2", amountMinor: "5" }), (e: FiberError) => e.code === "SAME_NODE" && e.notSent);
  await assert.rejects(lp.checkRoute({ debtorMemberId: "nobody", creditorMemberId: "org", amountMinor: "5" }), { code: "MEMBER_NODE_UNBOUND" });
});

test("there is no simulated mode: FIBER_MODE=mock and missing RPC addresses are refused", () => {
  assert.throws(() => fiberPortFromEnv({ FIBER_MODE: "mock" }), /not supported/);
  assert.throws(() => fiberPortFromEnv({}), /EVENLANE_PAYER_RPC_URL/);
});

test("parseInvoice reads amount, hash, payee key and expiry; a node parse error is BAD_INVOICE", async () => {
  const PK = "02" + "ef".repeat(32);
  stubNode(() => ({ result: { invoice: { amount: "0x5f5e100", currency: "Fibt", data: { timestamp: "0x" + (1_700_000_000_000).toString(16), payment_hash: HASH, attrs: [{ expiry_time: "0xe10" }, { payee_public_key: PK }] } } } }));
  assert.deepEqual(await port().parseInvoice("fibt1"), { amountMinor: "100000000", currency: "Fibt", paymentHash: HASH, payeePubkey: PK, expiresAt: new Date(1_700_000_000_000 + 3600_000).toISOString(), udtScript: null });
  stubNode(() => ({ error: { code: -32602, message: "invalid invoice" } }));
  await assert.rejects(port().parseInvoice("nope"), { code: "BAD_INVOICE" });
});

test("rebalance pays a payer-node invoice from the payee node when the payer side is low", async () => {
  const PAYER_PK = "02" + "11".repeat(32);
  const PAYEE_PK = "03" + "22".repeat(32);
  const ch = (local: bigint, remote: bigint) => ({ channels: [{ channel_id: "0xc1", state: { state_name: "ChannelReady" }, local_balance: "0x" + local.toString(16), remote_balance: "0x" + remote.toString(16), offered_tlc_balance: "0x0" }] });
  const calls = stubNode((m, _p, url) => {
    if (m === "node_info") return { result: { pubkey: url === PAYER ? PAYER_PK : PAYEE_PK } };
    if (m === "list_channels") return { result: url === PAYER ? ch(30_000_000_000n, 170_000_000_000n) : ch(170_000_000_000n, 30_000_000_000n) };
    if (m === "new_invoice") return { result: { invoice_address: "fibt1rebal", invoice: { data: { payment_hash: HASH } } } };
    if (m === "send_payment") return { result: { payment_hash: HASH, status: "Success" } };
    return { result: {} };
  });
  const r = await port().rebalance();
  assert.equal(r.action, "moved");
  assert.equal(r.amountMinor, "50000000000"); // half would be 700 CKB; capped at 500 CKB per run
  const inv = calls.find((c) => c.method === "new_invoice")!;
  assert.equal(inv.url, PAYER);
  assert.equal(calls.find((c) => c.method === "send_payment")!.url, PAYEE);
  assert.equal(r.direction, "toPayer");
});

test("rebalance tops up the payee node from the payer node when the payee side is low", async () => {
  const PAYER_PK = "02" + "11".repeat(32);
  const PAYEE_PK = "03" + "22".repeat(32);
  const ch = (local: bigint, remote: bigint) => ({ channels: [{ channel_id: "0xc1", state: { state_name: "ChannelReady" }, local_balance: "0x" + local.toString(16), remote_balance: "0x" + remote.toString(16), offered_tlc_balance: "0x0" }] });
  // The live channel's shape on 30 Dec: payer 1882 CKB, payee 17.7 CKB.
  const calls = stubNode((m, _p, url) => {
    if (m === "node_info") return { result: { pubkey: url === PAYER ? PAYER_PK : PAYEE_PK } };
    if (m === "list_channels") return { result: url === PAYER ? ch(188_200_000_000n, 1_770_000_000n) : ch(1_770_000_000n, 188_200_000_000n) };
    if (m === "new_invoice") return { result: { invoice_address: "fibt1rebal", invoice: { data: { payment_hash: HASH } } } };
    if (m === "send_payment") return { result: { payment_hash: HASH, status: "Success" } };
    return { result: {} };
  });
  const r = await port().rebalance();
  assert.equal(r.action, "moved");
  assert.equal(r.direction, "toPayee");
  assert.equal(r.amountMinor, "50000000000"); // capped at 500 CKB per run
  assert.equal(calls.find((c) => c.method === "new_invoice")!.url, PAYEE);
  assert.equal(calls.find((c) => c.method === "send_payment")!.url, PAYER);
});

test("rebalance does nothing while the payer side holds enough", async () => {
  stubNode((m, _p, url) => {
    if (m === "node_info") return { result: { pubkey: url === PAYER ? "02aa" : "03bb" } };
    if (m === "list_channels") return { result: { channels: [{ state: { state_name: "ChannelReady" }, local_balance: "0x" + (120_000_000_000n).toString(16), remote_balance: "0x" + (80_000_000_000n).toString(16) }] } };
    throw new Error("should not send");
  });
  const r = await port().rebalance();
  assert.equal(r.action, "none");
  assert.equal(r.reason, "balanced");
});
