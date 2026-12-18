// Opens one direct testnet channel from the payer node (a) to the payee node (b).
// Safe to re-run: exits early if a ready channel already exists. (docs/SPEC.md §17)
// Usage: npx tsx scripts/open-demo-channel.ts
import { rpc, isChannelReady, channelStateName, type NodeConf } from "@evenlane/fiber-port";
import { minorToHex, hexToMinor, formatMinor } from "@evenlane/ledger";

const A: NodeConf = { url: process.env.EVENLANE_PAYER_RPC_URL ?? "http://127.0.0.1:8227", biscuit: process.env.EVENLANE_PAYER_BISCUIT || undefined };
const B: NodeConf = { url: process.env.EVENLANE_PAYEE_RPC_URL ?? "http://127.0.0.1:8237", biscuit: process.env.EVENLANE_PAYEE_BISCUIT || undefined };
const FUNDING = process.env.EVENLANE_CHANNEL_FUNDING_MINOR ?? "200000000000"; // 2000 CKB
const TIMEOUT_S = Number(process.env.CHANNEL_READY_TIMEOUT_S ?? 900);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const a = await rpc<any>(A, "node_info");
const b = await rpc<any>(B, "node_info");
console.log(`node a (payer) pubkey=${a.pubkey} version=${a.version}`);
console.log(`node b (payee) pubkey=${b.pubkey} version=${b.version} addresses=${JSON.stringify(b.addresses)}`);
console.log(`node b auto-accept min=${hexToMinor(b.open_channel_auto_accept_min_ckb_funding_amount)} accept amount=${b.auto_accept_channel_ckb_funding_amount ? hexToMinor(b.auto_accept_channel_ckb_funding_amount) : "?"}`);

const existing = (await rpc<any>(A, "list_channels", { pubkey: b.pubkey })).channels ?? [];
const ready = existing.find((c: any) => isChannelReady(c.state));
if (ready) {
  console.log(`ready channel already open: ${ready.channel_id}`);
  process.exit(0);
}

const multiaddr = process.env.EVENLANE_PAYEE_MULTIADDR || (b.addresses ?? []).find((x: string) => x.includes("127.0.0.1")) || b.addresses?.[0];
if (!multiaddr) throw new Error("No multiaddr for node b; set EVENLANE_PAYEE_MULTIADDR");
console.log(`connect_peer a -> ${multiaddr}`);
await rpc(A, "connect_peer", { address: multiaddr, save: true });
await sleep(2000);

const pending = (await rpc<any>(A, "list_channels", { pubkey: b.pubkey, only_pending: true })).channels ?? [];
let tempId: string | null = null;
if (pending.length) {
  console.log(`a pending channel exists (${channelStateName(pending[0].state)}); waiting on it`);
} else {
  console.log(`open_channel funding=${FUNDING} (${formatMinor(FUNDING)} CKB, ${minorToHex(FUNDING)})`);
  const r = await rpc<any>(A, "open_channel", { pubkey: b.pubkey, funding_amount: minorToHex(FUNDING), public: true });
  tempId = r.temporary_channel_id;
  console.log(`temporary_channel_id=${tempId}`);
}

const deadline = Date.now() + TIMEOUT_S * 1000;
let triedAccept = false;
let last = "";
while (Date.now() < deadline) {
  await sleep(5000);
  const chans = ((await rpc<any>(A, "list_channels", { pubkey: b.pubkey })).channels ?? []).concat(
    (await rpc<any>(A, "list_channels", { pubkey: b.pubkey, only_pending: true })).channels ?? [],
  );
  const c = chans.find((x: any) => isChannelReady(x.state));
  if (c) {
    console.log(`CHANNEL_READY channel_id=${c.channel_id} local_balance=${c.local_balance} remote_balance=${c.remote_balance}`);
    process.exit(0);
  }
  const st = chans.map((x: any) => channelStateName(x.state)).join(",") || "none";
  if (st !== last) console.log(`state: ${st}`);
  last = st;
  // If b did not auto-accept within ~20s, accept explicitly without adding funds.
  if (tempId && !triedAccept && st.includes("negotiatingfunding") && Date.now() > deadline - TIMEOUT_S * 1000 + 20_000) {
    triedAccept = true;
    try {
      const r = await rpc<any>(B, "accept_channel", { temporary_channel_id: tempId, funding_amount: "0x0" });
      console.log(`accept_channel on b -> channel_id=${r.channel_id}`);
    } catch (e) {
      console.log(`accept_channel on b failed (likely already auto-accepted): ${(e as Error).message}`);
    }
  }
}
console.error(`timed out after ${TIMEOUT_S}s; last state ${last}. Re-run to keep waiting.`);
process.exit(1);
