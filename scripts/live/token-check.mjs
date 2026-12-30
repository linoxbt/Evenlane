// Live stablecoin check against the hosted hub, with a real Fiber payment in a token channel:
//   1. create a tab that settles in tUSD (a testnet dollar) with two people and a 12 tUSD receipt;
//   2. pay the 6 tUSD share; the hub's nodes route it over their tUSD channel, not the CKB one;
//   3. check the proof: it names tUSD, and sha256(secret) equals the payment hash;
//   4. archive the test tab (when EVENLANE_OPS_TOKEN is set), so it leaves the public counts.
//
//   node scripts/live/token-check.mjs          (EVENLANE_HUB, EVENLANE_TOKEN_NAME, EVENLANE_OPS_TOKEN optional)
// Each run appends a row to docs/live-checks.md.
import { createHash } from "node:crypto";
import { logRun } from "./log.mjs";

const HUB = (process.env.EVENLANE_HUB ?? "https://evenlane-production.up.railway.app").replace(/\/$/, "") + "/api";
const OPS = process.env.EVENLANE_OPS_TOKEN?.trim();
const NAME = process.env.EVENLANE_TOKEN_NAME ?? "tUSD";
const CHECK = `API: ${NAME} tab`;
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
  logRun({ check: CHECK, ok: false, detail: msg, hashes });
  process.exit(1);
};

const health = (await j("GET", "/health")).body;
if (health.fiberMode !== "live") fail(`hub is not in live mode (${health.fiberMode})`);
const offered = (health.assets ?? []).find((a) => a.kind === "udt" && a.name.toLowerCase() === NAME.toLowerCase());
if (!offered) fail(`the hub doesn't offer ${NAME} (assets: ${(health.assets ?? []).map((a) => a.name).join(", ")})`);
const unit = 10n ** BigInt(offered.displayDecimals);

const ada = await j("POST", "/trips", { name: `Live ${NAME} check (test)`, displayName: "Ada", asset: { kind: "udt", name: NAME } });
if (ada.status >= 300 || !ada.body.trip) fail(`create tab: ${why(ada)}`);
const tripId = ada.body.trip.id;
if (ada.body.trip.asset?.kind !== "udt" || ada.body.trip.asset.name !== offered.name) fail(`tab asset is ${JSON.stringify(ada.body.trip.asset)}`);
const bao = await j("POST", "/trips/join", { joinCode: ada.body.trip.joinCode, displayName: "Bao" });
if (bao.status >= 300 || !bao.body.token) fail(`join tab: ${why(bao)}`);
const total = (12n * unit).toString();
const share = (6n * unit).toString();
const rc = await j("POST", `/trips/${tripId}/receipts`, { totalMinor: total, memo: "Dinner", splitMode: "equal" }, ada.body.token);
if (rc.status >= 300) fail(`add receipt: ${why(rc)}`);
const view = (await j("GET", `/trips/${tripId}`, undefined, bao.body.token)).body;
const ob = view.obligations.find((o) => o.fromMemberId === bao.body.member.id);
if (!ob || ob.amountMinor !== share) fail(`expected a 6 ${NAME} share, got ${ob?.amountMinor ?? "none"}`);

const t0 = Date.now();
const r = await j("POST", `/trips/${tripId}/obligations/${ob.id}/pay`, { expectedAmountMinor: share }, bao.body.token);
let p = r.body.payment;
if (!p) fail(`pay: ${why(r)}`);
while (p.status === "pending" && Date.now() - t0 < 90_000) {
  await new Promise((x) => setTimeout(x, 1500));
  p = (await j("GET", `/payments/${p.id}`, undefined, bao.body.token)).body.payment;
}
const hashes = p.paymentHash ? [p.paymentHash] : [];
const secs = ((Date.now() - t0) / 1000).toFixed(1);
console.log("payment", p.amountMinor, p.status, p.paymentHash, `${secs}s`, `fee ${p.feeMinor ?? "?"}`);
if (p.status !== "succeeded") fail(`payment ${p.paymentHash} ended ${p.status}: ${p.error ?? ""}`, hashes);

const proof = (await j("GET", `/proof/${p.paymentHash}`)).body;
const sum = proof.preimage ? "0x" + createHash("sha256").update(Buffer.from(proof.preimage.slice(2), "hex")).digest("hex") : null;
if (sum !== p.paymentHash) fail(`proof for ${p.paymentHash} does not check (${sum})`, hashes);
if (proof.asset?.name !== offered.name) fail(`proof names ${JSON.stringify(proof.asset)}, not ${offered.name}`, hashes);
const after = (await j("GET", `/trips/${tripId}`, undefined, bao.body.token)).body.obligations.find((o) => o.id === ob.id);
if (after.status !== "paid") fail(`share is ${after.status} after paying`, hashes);

if (OPS) await j("POST", `/ops/trips/${tripId}/archive`, {}, OPS);
const fee = p.feeMinor === "0" ? "no fee" : `fee ${p.feeMinor}`;
console.log(`pass: 6 ${NAME} share paid over the ${NAME} channel; proof names ${NAME} and its secret checks`);
logRun({ check: CHECK, ok: true, detail: `6 ${NAME} share of a 12 ${NAME} receipt paid in ${secs} s, ${fee}; proof names ${NAME}; secret checks`, hashes });
