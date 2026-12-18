// End-to-end live check (docs/SPEC.md §20). Not part of npm test.
// Needs a hub running with FIBER_MODE=live and EVENLANE_MEMBER_NODE_MAP_FILE pointing at
// the same file this script writes (default data/node-map.txt).
// Usage: FIBER_LIVE=1 npx tsx scripts/demo-payment.ts
import { writeFileSync } from "node:fs";
import { rpc } from "@evenlane/fiber-port";

if (process.env.FIBER_LIVE !== "1") {
  console.error("Set FIBER_LIVE=1 to run the live demo payment.");
  process.exit(2);
}
const HUB = process.env.EVENLANE_HUB_URL ?? "http://127.0.0.1:8787";
const MAP_FILE = process.env.EVENLANE_MEMBER_NODE_MAP_FILE ?? "data/node-map.txt";
const PAYER = { url: process.env.EVENLANE_PAYER_RPC_URL ?? "http://127.0.0.1:8227", biscuit: process.env.EVENLANE_PAYER_BISCUIT || undefined };

async function api(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(`${HUB}/api${path}`, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json: any = await res.json();
  if (!res.ok && res.status !== 202) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json)}`);
  return json;
}

const health = await api("GET", "/health");
if (health.fiberMode !== "live") throw new Error("hub is not in FIBER_MODE=live");

const ada = await api("POST", "/trips", { name: process.env.DEMO_TRIP_NAME ?? "Lisbon weekend", displayName: "Ada" });
const tripId = ada.trip.id;
const bao = await api("POST", "/trips/join", { joinCode: ada.trip.joinCode, displayName: "Bao" });
const cho = await api("POST", "/trips/join", { joinCode: ada.trip.joinCode, displayName: "Cho" });
writeFileSync(MAP_FILE, `${ada.member.id}:payee,${bao.member.id}:payer\n`);
console.log(`trip ${tripId} join code ${ada.trip.joinCode}; bound Ada=payee Bao=payer in ${MAP_FILE}`);

await api("POST", `/trips/${tripId}/receipts`, { totalMinor: "1000000000", memo: "dinner", splitMode: "equal" }, ada.token);
const view = await api("GET", `/trips/${tripId}`, undefined, bao.token);
const ob = view.obligations.find((o: any) => o.fromMemberId === bao.member.id);
console.log(`Bao owes Ada ${ob.amountMinor} shannons (obligation ${ob.id})`);

let { payment } = await api("POST", `/trips/${tripId}/obligations/${ob.id}/pay`, undefined, bao.token);
while (payment.status === "pending") {
  await new Promise((r) => setTimeout(r, 2000));
  ({ payment } = await api("GET", `/payments/${payment.id}`, undefined, bao.token));
}
console.log(`payment ${payment.status}: hash=${payment.paymentHash} fee=${payment.feeMinor}`);
const node = await rpc<any>(PAYER, "get_payment", { payment_hash: payment.paymentHash });
console.log(`get_payment on payer node: status=${node.status} fee=${node.fee}`);
console.log(`\nOpen the tab as each person (tokens are per device):`);
console.log(`  Ada: ${HUB}/t/${tripId}  token ${ada.token}`);
console.log(`  Bao: ${HUB}/t/${tripId}  token ${bao.token}`);
console.log(`  Cho: ${HUB}/t/${tripId}  token ${cho.token}`);
process.exit(payment.status === "succeeded" && String(node.status).toLowerCase() === "success" ? 0 : 1);
