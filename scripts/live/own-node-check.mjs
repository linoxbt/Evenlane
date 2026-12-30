// Live own-node check: two member Fiber nodes that the hub does not control settle a share through
// the hosted hub, which only checks the invoice and the payment secret.
//   1. create an own-node tab on the hosted hub: Ada connects her node, Bao joins with his;
//   2. Ada adds a 2 CKB receipt, so Bao owes her 1 CKB;
//   3. Ada's node makes an invoice for 1 CKB and Ada posts it to the hub (the hub checks the signer);
//   4. Bao's node pays it over their own channel; Bao hands the hub the payment secret his node learned;
//   5. the hub marks the share paid, and the public proof page checks sha256(secret) = payment hash;
//   6. archive the test tab (when EVENLANE_OPS_TOKEN is set).
//
//   EVENLANE_ADA_RPC=http://127.0.0.1:8247 EVENLANE_BAO_RPC=http://127.0.0.1:8257 node scripts/live/own-node-check.mjs
// The nodes need a ready channel from Bao's node to Ada's (scripts/member-nodes.ts sets them up).
// Each run appends a row to docs/live-checks.md.
import { createHash } from "node:crypto";
import { logRun } from "./log.mjs";

const HUB = (process.env.EVENLANE_HUB ?? "https://evenlane-production.up.railway.app").replace(/\/$/, "") + "/api";
const OPS = process.env.EVENLANE_OPS_TOKEN?.trim();
const ADA_RPC = process.env.EVENLANE_ADA_RPC ?? "http://127.0.0.1:8247";
const BAO_RPC = process.env.EVENLANE_BAO_RPC ?? "http://127.0.0.1:8257";
const CHECK = "Own nodes: member to member";

const j = async (method, path, body, token) => {
  const r = await fetch(HUB + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const rpc = async (url, method, params = {}) => {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [params] }),
    signal: AbortSignal.timeout(130_000),
  });
  const out = await r.json();
  if (out.error) throw new Error(`${method}: ${out.error.message ?? JSON.stringify(out.error)}`);
  return out.result;
};
// Error text never carries a response body: those can hold a member token.
const why = (r) => `${r.status} ${r.body?.error ?? ""} ${r.body?.message ?? ""}`.trim();
const hashes = [];
const fail = (msg) => {
  console.error("FAIL:", msg);
  logRun({ check: CHECK, ok: false, detail: msg, hashes });
  process.exit(1);
};

const health = (await j("GET", "/health")).body;
console.log("hub", JSON.stringify(health));
if (health.fiberMode !== "live") fail(`hub is not in live mode (${health.fiberMode})`);
const adaNode = (await rpc(ADA_RPC, "node_info", {})).pubkey;
const baoNode = (await rpc(BAO_RPC, "node_info", {})).pubkey;
console.log("ada node", adaNode, "\nbao node", baoNode);
const ready = ((await rpc(BAO_RPC, "list_channels", { pubkey: adaNode })).channels ?? []).find((c) => c.state?.state_name === "ChannelReady");
if (!ready) fail("no ready channel from Bao's node to Ada's");

const ada = await j("POST", "/trips", { name: "Own-node check (test)", displayName: "Ada", settlement: "own", fiberPubkey: adaNode });
if (ada.status >= 300 || !ada.body.trip) fail(`create tab: ${why(ada)}`);
const tripId = ada.body.trip.id;
const bao = await j("POST", "/trips/join", { joinCode: ada.body.trip.joinCode, displayName: "Bao", fiberPubkey: baoNode });
if (bao.status >= 300 || !bao.body.token) fail(`join tab: ${why(bao)}`);
const rec = await j("POST", `/trips/${tripId}/receipts`, { totalMinor: "200000000", memo: "Groceries", splitMode: "equal" }, ada.body.token);
if (rec.status !== 201) fail(`receipt: ${why(rec)}`);
const ob = rec.body.obligations.find((o) => o.fromMemberId === bao.body.member.id);
if (!ob || ob.amountMinor !== "100000000") fail(`expected a 1 CKB share, got ${ob?.amountMinor ?? "none"}`);

// The hub's own nodes never send for an own-node tab.
const viaHub = await j("POST", `/trips/${tripId}/obligations/${ob.id}/pay`, {}, bao.body.token);
if (viaHub.status !== 409 || viaHub.body.error !== "OWN_NODES") fail(`the hub's pay route should refuse an own-node tab, got ${why(viaHub)}`);

// Ada's node makes the invoice; it picks the payment secret, so neither the hub nor Bao knows it yet.
const inv = await rpc(ADA_RPC, "new_invoice", {
  amount: "0x" + (100_000_000).toString(16),
  currency: "Fibt",
  description: "Evenlane own-node check",
  expiry: "0xe10",
  hash_algorithm: "sha256",
  final_expiry_delta: "0x36ee800",
});
const posted = await j("POST", `/trips/${tripId}/obligations/${ob.id}/invoice`, { invoice: inv.invoice_address }, ada.body.token);
if (posted.status !== 201) fail(`post invoice: ${why(posted)}`);
const payment = posted.body.payment;
hashes.push(payment.paymentHash);
console.log("invoice posted", payment.paymentHash, payment.status);

// Bao's node pays it directly, over the members' own channel.
const t0 = Date.now();
await rpc(BAO_RPC, "send_payment", { invoice: inv.invoice_address, max_fee_amount: "0x5f5e100", timeout: "0x78" });
let sent;
do {
  await new Promise((x) => setTimeout(x, 1000));
  sent = await rpc(BAO_RPC, "get_payment", { payment_hash: payment.paymentHash });
} while (!["Success", "Failed"].includes(sent.status) && Date.now() - t0 < 120_000);
const secs = ((Date.now() - t0) / 1000).toFixed(1);
console.log("node payment", sent.status, `${secs}s`, `fee ${BigInt(sent.fee ?? "0x0")}`);
if (sent.status !== "Success" || !sent.payment_preimage) fail(`Bao's node payment ended ${sent.status}`);

// A wrong secret is refused; the right one settles the share.
const wrong = await j("POST", `/trips/${tripId}/payments/${payment.id}/proof`, { preimage: "0x" + "00".repeat(32) }, bao.body.token);
if (wrong.status < 400) fail("the hub accepted a wrong payment secret");
const proofed = await j("POST", `/trips/${tripId}/payments/${payment.id}/proof`, { preimage: sent.payment_preimage }, bao.body.token);
if (proofed.status >= 300 || proofed.body.payment?.status !== "succeeded") fail(`hand in secret: ${why(proofed)}`);
const view = (await j("GET", `/trips/${tripId}`, undefined, ada.body.token)).body;
const end = view.obligations.find((o) => o.id === ob.id);
if (end.status !== "paid") fail(`share after the secret: ${end.status}, ${end.settledMinor} settled`);
const proof = (await j("GET", `/proof/${payment.paymentHash}`)).body;
const sum = proof.preimage ? "0x" + createHash("sha256").update(Buffer.from(proof.preimage.slice(2), "hex")).digest("hex") : null;
if (sum !== payment.paymentHash) fail(`proof for ${payment.paymentHash} does not check (${sum})`);

if (OPS) await j("POST", `/ops/trips/${tripId}/archive`, {}, OPS);
console.log("pass: 1 CKB paid node to node; the hub checked the invoice signer and the secret");
logRun({
  check: CHECK,
  ok: true,
  detail: `1 CKB paid from Bao's node to Ada's over their own channel in ${secs} s; the hub sent nothing, refused a wrong secret, and accepted the real one`,
  hashes,
});
