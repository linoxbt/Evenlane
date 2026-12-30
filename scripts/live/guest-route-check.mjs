// Live check for hosted tabs: a debt between two guests is settled through the organizer.
//   1. Ada starts a hub tab, Bao and Cho join; Bao pays 3 CKB for all three;
//   2. the hub issues Cho -> Ada 1 CKB and Ada -> Bao 2 CKB (no guest-to-guest debt);
//   3. Cho pays Ada (payer node to payee node), then Ada pays Bao (payee node to payer node);
//   4. both proofs check, every share is paid; the test tab is archived (with EVENLANE_OPS_TOKEN).
//
//   node scripts/live/guest-route-check.mjs            (EVENLANE_HUB, EVENLANE_OPS_TOKEN optional)
// Each run appends a row to docs/live-checks.md.
import { createHash } from "node:crypto";
import { logRun } from "./log.mjs";

const HUB = (process.env.EVENLANE_HUB ?? "https://evenlane-production.up.railway.app").replace(/\/$/, "") + "/api";
const OPS = process.env.EVENLANE_OPS_TOKEN?.trim();
const CHECK = "API: guest to guest through the organizer";
const j = async (method, path, body, token) => {
  const r = await fetch(HUB + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const why = (r) => `${r.status} ${r.body?.error ?? ""} ${r.body?.message ?? ""}`.trim();
const hashes = [];
const fail = (msg) => {
  console.error("FAIL:", msg);
  logRun({ check: CHECK, ok: false, detail: msg, hashes });
  process.exit(1);
};

const health = (await j("GET", "/health")).body;
console.log("hub", JSON.stringify(health));
if (health.fiberMode !== "live" || health.settlement !== "organizer") fail(`hub is not the hosted demo (${JSON.stringify(health)})`);
const ada = await j("POST", "/trips", { name: "Guest route check (test)", displayName: "Ada" });
if (ada.status >= 300) fail(`create tab: ${why(ada)}`);
const t = ada.body.trip.id;
const join = async (name) => {
  const r = await j("POST", "/trips/join", { joinCode: ada.body.trip.joinCode, displayName: name });
  if (r.status >= 300) fail(`join ${name}: ${why(r)}`);
  return r.body;
};
const bao = await join("Bao");
const cho = await join("Cho");
const rec = await j("POST", `/trips/${t}/receipts`, { totalMinor: "300000000", memo: "Taxi", splitMode: "equal" }, bao.token);
if (rec.status !== 201) fail(`Bao's receipt for everyone: ${why(rec)}`);
const name = { [ada.body.member.id]: "Ada", [bao.member.id]: "Bao", [cho.member.id]: "Cho" };
const debts = rec.body.obligations.map((o) => `${name[o.fromMemberId]}->${name[o.toMemberId]} ${o.amountMinor}`).sort();
console.log("debts", debts.join(", "));
if (debts.join() !== ["Ada->Bao 200000000", "Cho->Ada 100000000"].join()) fail(`expected Ada->Bao 2 CKB and Cho->Ada 1 CKB, got ${debts.join(", ")}`);

const times = [];
async function pay(who, token) {
  const ob = rec.body.obligations.find((o) => o.fromMemberId === who);
  const t0 = Date.now();
  const r = await j("POST", `/trips/${t}/obligations/${ob.id}/pay`, { expectedAmountMinor: ob.amountMinor }, token);
  let p = r.body.payment;
  if (!p) fail(`${name[who]} pays: ${why(r)}`);
  while (p.status === "pending" && Date.now() - t0 < 90_000) {
    await new Promise((x) => setTimeout(x, 1500));
    p = (await j("GET", `/payments/${p.id}`, undefined, token)).body.payment;
  }
  if (p.paymentHash) hashes.push(p.paymentHash);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(name[who], "->", name[ob.toMemberId], p.amountMinor, p.status, p.paymentHash, `${secs}s`);
  if (p.status !== "succeeded") fail(`${name[who]}'s payment ended ${p.status}: ${p.error ?? ""}`);
  const proof = (await j("GET", `/proof/${p.paymentHash}`)).body;
  const sum = proof.preimage ? "0x" + createHash("sha256").update(Buffer.from(proof.preimage.slice(2), "hex")).digest("hex") : null;
  if (sum !== p.paymentHash) fail(`proof for ${p.paymentHash} does not check`);
  times.push(secs);
}
await pay(cho.member.id, cho.token);
await pay(ada.body.member.id, ada.body.token);
const view = (await j("GET", `/trips/${t}`, undefined, ada.body.token)).body;
if (view.obligations.some((o) => o.status !== "paid")) fail("a share is still open");
if (OPS) await j("POST", `/ops/trips/${t}/archive`, {}, OPS);
console.log("pass");
logRun({ check: CHECK, ok: true, detail: `Bao paid 3 CKB for all three; Cho paid Ada 1 CKB (${times[0]} s) and Ada paid Bao 2 CKB back over the channel (${times[1]} s); both secrets check`, hashes });
