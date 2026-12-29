// Live API check against the hosted hub, with real Fiber payments on CKB testnet:
//   1. create a hub-settled tab with two people and a 3 CKB receipt (1.5 CKB share each);
//   2. pay the share in two parts (1 CKB, then the 0.5 CKB left);
//   3. check each payment's proof: sha256(secret) must equal the payment hash;
//   4. archive the test tab (when EVENLANE_OPS_TOKEN is set), so it leaves the public counts.
//
//   node scripts/live/api-check.mjs            (EVENLANE_HUB, EVENLANE_OPS_TOKEN optional)
// Each run appends a row to docs/live-checks.md.
import { createHash } from "node:crypto";
import { logRun } from "./log.mjs";

const HUB = (process.env.EVENLANE_HUB ?? "https://evenlane-production.up.railway.app").replace(/\/$/, "") + "/api";
const OPS = process.env.EVENLANE_OPS_TOKEN?.trim();
const j = async (method, path, body, token) => {
  const r = await fetch(HUB + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
// Error text never carries a response body: those can hold a member token.
const why = (r) => `${r.status} ${r.body?.code ?? ""} ${r.body?.message ?? ""}`.trim();
const fail = (msg, hashes = []) => {
  console.error("FAIL:", msg);
  logRun({ check: "API: two-part payment", ok: false, detail: msg, hashes });
  process.exit(1);
};

const health = (await j("GET", "/health")).body;
console.log("hub", JSON.stringify(health));
if (health.fiberMode !== "live") fail(`hub is not in live mode (${health.fiberMode})`);

const ada = await j("POST", "/trips", { name: "Live API check (test)", displayName: "Ada" });
if (ada.status >= 300 || !ada.body.trip) fail(`create tab: ${why(ada)}`);
const tripId = ada.body.trip.id;
const bao = await j("POST", "/trips/join", { joinCode: ada.body.trip.joinCode, displayName: "Bao" });
if (bao.status >= 300 || !bao.body.token) fail(`join tab: ${why(bao)}`);
await j("POST", `/trips/${tripId}/receipts`, { totalMinor: "300000000", memo: "Dinner", splitMode: "equal" }, ada.body.token);
let view = (await j("GET", `/trips/${tripId}`, undefined, bao.body.token)).body;
const ob = view.obligations.find((o) => o.fromMemberId === bao.body.member.id);
if (!ob || ob.amountMinor !== "150000000") fail(`expected a 1.5 CKB share, got ${ob?.amountMinor ?? "none"}`);

const hashes = [];
async function pay(expected, amount) {
  const t0 = Date.now();
  const r = await j("POST", `/trips/${tripId}/obligations/${ob.id}/pay`, { expectedAmountMinor: expected, ...(amount ? { amountMinor: amount } : {}) }, bao.body.token);
  let p = r.body.payment;
  if (!p) fail(`pay ${amount ?? expected}: ${why(r)}`, hashes);
  while (p.status === "pending" && Date.now() - t0 < 90_000) {
    await new Promise((x) => setTimeout(x, 1500));
    p = (await j("GET", `/payments/${p.id}`, undefined, bao.body.token)).body.payment;
  }
  if (p.paymentHash) hashes.push(p.paymentHash);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log("payment", p.amountMinor, p.status, p.paymentHash, `${secs}s`);
  if (p.status !== "succeeded") fail(`payment ${p.paymentHash} ended ${p.status}: ${p.error ?? ""}`, hashes);
  const proof = (await j("GET", `/proof/${p.paymentHash}`)).body;
  const sum = proof.preimage ? "0x" + createHash("sha256").update(Buffer.from(proof.preimage.slice(2), "hex")).digest("hex") : null;
  if (sum !== p.paymentHash) fail(`proof for ${p.paymentHash} does not check (${sum})`, hashes);
  return secs;
}

const s1 = await pay("150000000", "100000000");
view = (await j("GET", `/trips/${tripId}`, undefined, bao.body.token)).body;
const mid = view.obligations.find((o) => o.id === ob.id);
if (mid.status !== "open" || mid.settledMinor !== "100000000") fail(`after the first part: ${mid.status}, ${mid.settledMinor} settled`, hashes);
const s2 = await pay("50000000");
view = (await j("GET", `/trips/${tripId}`, undefined, bao.body.token)).body;
const end = view.obligations.find((o) => o.id === ob.id);
if (end.status !== "paid") fail(`after the rest: ${end.status}, ${end.settledMinor} settled`, hashes);

if (OPS) await j("POST", `/ops/trips/${tripId}/archive`, {}, OPS);
console.log("pass: 1.5 CKB share paid as 1 + 0.5 CKB; both secrets check");
logRun({ check: "API: two-part payment", ok: true, detail: `1.5 CKB share paid as 1 CKB (${s1} s) + 0.5 CKB (${s2} s); both secrets check`, hashes });
