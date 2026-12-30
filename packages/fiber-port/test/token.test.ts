// Token (stablecoin) tabs in the Fiber adapter, against a stubbed JSON-RPC node (no network).
// The udt_script value below is what a real fnn 0.10.1 node returned for a tUSD invoice.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { LiveFiberPort, FiberError, decodeMoleculeScript, sameScript } from "../src/index.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Call = { url: string; method: string; params: any };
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
const TUSD_SCRIPT = {
  codeHash: "0x25c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb",
  hashType: "type" as const,
  args: "0x278f92ec82e61b09ac205843ff0197ecb7c31fd311b5e889e1cbf8a8e8c2e5da",
};
const TUSD_RPC = { code_hash: TUSD_SCRIPT.codeHash, hash_type: "type", args: TUSD_SCRIPT.args };
const TUSD_MOLECULE =
  "0x5500000010000000300000003100000025c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb0120000000278f92ec82e61b09ac205843ff0197ecb7c31fd311b5e889e1cbf8a8e8c2e5da";
const tusd = { kind: "udt", name: "tUSD", displayDecimals: 8, script: TUSD_SCRIPT } as const;
const ckb = { kind: "ckb", displayDecimals: 8, network: "testnet" } as const;
const HASH = "0x" + "ab".repeat(32);
const PAYEE_PK = "02" + "bb".repeat(32);

const port = () =>
  new LiveFiberPort({ payer: { url: PAYER }, payee: { url: PAYEE }, memberRoles: () => new Map([["bao", "payer"], ["ada", "payee"]]), log: () => {} });

const channel = (udt: object | null, local: string) => ({
  channel_id: "0x" + (udt ? "11" : "22").repeat(32),
  state: { state_name: "ChannelReady" },
  local_balance: local,
  offered_tlc_balance: "0x0",
  funding_udt_type_script: udt,
});

test("the node's udt_script attribute decodes to the token's script", () => {
  assert.deepEqual(decodeMoleculeScript(TUSD_MOLECULE), TUSD_SCRIPT);
  assert.equal(sameScript(decodeMoleculeScript(TUSD_MOLECULE), TUSD_SCRIPT), true);
  assert.equal(sameScript(null, null), true, "CKB is the same asset as CKB");
  assert.equal(sameScript(TUSD_SCRIPT, null), false);
  assert.equal(decodeMoleculeScript("0x1234"), null);
});

test("a token invoice names the token's type script; a CKB invoice names none", async () => {
  const calls = stubNode((m) => (m === "new_invoice" ? { result: { invoice_address: "fibt1x", invoice: { data: { payment_hash: HASH, attrs: [{ payee_public_key: PAYEE_PK }] } } } } : { result: {} }));
  await port().createInvoice({ creditorMemberId: "ada", amountMinor: "100000000", memo: "m", asset: tusd });
  assert.deepEqual(calls[0].params.udt_type_script, TUSD_RPC);
  await port().createInvoice({ creditorMemberId: "ada", amountMinor: "100000000", memo: "m", asset: ckb });
  assert.equal(calls[1].params.udt_type_script, undefined);
});

test("the route check only counts channels that hold the tab's token", async () => {
  const pubkeys: Record<string, string> = { [PAYER]: "02" + "aa".repeat(32), [PAYEE]: PAYEE_PK };
  // A large CKB channel and a small tUSD channel (10 tUSD spendable).
  stubNode((m, _p, url) =>
    m === "node_info" ? { result: { pubkey: pubkeys[url] } } : m === "list_channels" ? { result: { channels: [channel(null, "0x2540be400"), channel(TUSD_RPC, "0x3b9aca00")] } } : { result: {} },
  );
  const p = port();
  await p.checkRoute({ debtorMemberId: "bao", creditorMemberId: "ada", amountMinor: "500000000", asset: tusd });
  await assert.rejects(
    p.checkRoute({ debtorMemberId: "bao", creditorMemberId: "ada", amountMinor: "2000000000", asset: tusd }),
    (e: FiberError) => e.code === "INSUFFICIENT_BALANCE" && e.notSent,
  );
  // Only a CKB channel: a tUSD tab has no route, whatever the CKB balance.
  stubNode((m, _p, url) => (m === "node_info" ? { result: { pubkey: pubkeys[url] } } : m === "list_channels" ? { result: { channels: [channel(null, "0x2540be400")] } } : { result: {} }));
  await assert.rejects(
    port().checkRoute({ debtorMemberId: "bao", creditorMemberId: "ada", amountMinor: "100", asset: tusd }),
    (e: FiberError) => e.code === "CHANNEL_NOT_READY" && /tUSD/.test(e.message) && e.notSent,
  );
});

test("paying refuses an invoice for a different token than the tab's, before sending", async () => {
  const parsed = (udt: string | null) => ({
    result: { invoice: { amount: "0x5f5e100", currency: "Fibt", data: { payment_hash: HASH, attrs: udt ? [{ udt_script: udt }] : [] } } },
  });
  // A CKB invoice in a tUSD tab.
  let calls = stubNode((m) => (m === "parse_invoice" ? parsed(null) : { result: {} }));
  await assert.rejects(
    port().payInvoice({ debtorMemberId: "bao", invoiceAddress: "fibt1x", amountMinor: "100000000", asset: tusd }),
    (e: FiberError) => e.code === "ASSET_MISMATCH" && e.notSent,
  );
  assert.ok(!calls.some((c) => c.method === "send_payment"));
  // A tUSD invoice in a CKB tab.
  calls = stubNode((m) => (m === "parse_invoice" ? parsed(TUSD_MOLECULE) : { result: {} }));
  await assert.rejects(
    port().payInvoice({ debtorMemberId: "bao", invoiceAddress: "fibt1x", amountMinor: "100000000", asset: ckb }),
    (e: FiberError) => e.code === "ASSET_MISMATCH" && e.notSent,
  );
  assert.ok(!calls.some((c) => c.method === "send_payment"));
  // The right token goes through to send_payment.
  calls = stubNode((m) =>
    m === "parse_invoice" ? parsed(TUSD_MOLECULE) : m === "send_payment" ? { result: { payment_hash: HASH, status: "Success", fee: "0x0", payment_preimage: "0x" + "cd".repeat(32) } } : { result: {} },
  );
  const r = await port().payInvoice({ debtorMemberId: "bao", invoiceAddress: "fibt1x", amountMinor: "100000000", asset: tusd });
  assert.equal(r.status, "succeeded");
});

test("rebalancing never touches a token channel", async () => {
  const pubkeys: Record<string, string> = { [PAYER]: "02" + "aa".repeat(32), [PAYEE]: PAYEE_PK };
  // Only a tUSD channel between the nodes: nothing to rebalance in CKB.
  const calls = stubNode((m, _p, url) => (m === "node_info" ? { result: { pubkey: pubkeys[url] } } : m === "list_channels" ? { result: { channels: [channel(TUSD_RPC, "0x1")] } } : { result: {} }));
  const r = await port().rebalance({ network: "testnet" });
  assert.equal(r.action, "none");
  assert.ok(!calls.some((c) => c.method === "new_invoice" || c.method === "send_payment"));
});

test("opening a token channel uses the channel token, funds it in the token, and is safe to repeat", async () => {
  const pubkeys: Record<string, string> = { [PAYER]: "02" + "aa".repeat(32), [PAYEE]: PAYEE_PK };
  let channels: object[] = [channel(null, "0x1")];
  const auth: (string | null)[] = [];
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: any) => {
    const body = JSON.parse(init.body);
    calls.push({ url, method: body.method, params: body.params[0] });
    if (body.method === "open_channel") auth.push(init.headers?.authorization ?? null);
    const result =
      body.method === "node_info" ? { pubkey: pubkeys[url] } : body.method === "list_channels" ? { channels } : body.method === "open_channel" ? { temporary_channel_id: "0x" + "77".repeat(32) } : {};
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), { status: 200 });
  }) as any;
  const withTokens = (channelBiscuit?: string) =>
    new LiveFiberPort({ payer: { url: PAYER, biscuit: "pay-only" }, payee: { url: PAYEE }, memberRoles: () => new Map(), log: () => {}, payerChannelBiscuit: channelBiscuit });
  // Without the channel token, the hub's pay-only token is never used to open a channel.
  await assert.rejects(withTokens().openTokenChannel({ script: TUSD_SCRIPT, fundingMinor: "1000000000000" }), (e: FiberError) => e.code === "NOT_ALLOWED");
  assert.ok(!calls.some((c) => c.method === "open_channel"));
  const r = await withTokens("may-open").openTokenChannel({ script: TUSD_SCRIPT, fundingMinor: "1000000000000" });
  assert.equal(r.action, "opening");
  const open = calls.find((c) => c.method === "open_channel")!;
  assert.equal(open.url, PAYER);
  assert.deepEqual(open.params, { pubkey: PAYEE_PK, funding_amount: "0xe8d4a51000", public: true, funding_udt_type_script: TUSD_RPC });
  assert.equal(auth[0], "Bearer may-open");
  // Once a tUSD channel exists (or is opening), asking again opens nothing.
  channels = [channel(null, "0x1"), { ...channel(TUSD_RPC, "0x0"), state: { state_name: "AwaitingChannelReady" } }];
  const again = await withTokens("may-open").openTokenChannel({ script: TUSD_SCRIPT, fundingMinor: "1000000000000" });
  assert.equal(again.action, "exists");
  assert.equal(calls.filter((c) => c.method === "open_channel").length, 1);
});
