#!/usr/bin/env node
// Lets browser wallets reach the hub's receiving node (b) and open channels to it. Run by the nodes
// service at boot, before the nodes start. Idempotent, and reversible: unset the variables to undo.
//
//   EVENLANE_PAYEE_PUBLIC_P2P=1          listen for peers on all interfaces (fnn also speaks WebSocket
//                                        on the same port, which a public HTTPS domain forwards to)
//   EVENLANE_WALLET_CHANNEL_MIN_MINOR    least a wallet must fund a channel with for b to accept it
//   EVENLANE_WALLET_CHANNEL_ADD_MINOR    what b adds to each channel it accepts, so it can pay wallets
//
//   node scripts/node-public.mjs nodes/b/config.yml
import { readFileSync, writeFileSync } from "node:fs";

const MARK = "# evenlane-node-public";
const KEYS = {
  open_channel_auto_accept_min_ckb_funding_amount: "EVENLANE_WALLET_CHANNEL_MIN_MINOR",
  auto_accept_channel_ckb_funding_amount: "EVENLANE_WALLET_CHANNEL_ADD_MINOR",
};

export function patch(text, env) {
  const pub = env.EVENLANE_PAYEE_PUBLIC_P2P === "1";
  let lines = text.split("\n").filter((l) => !l.includes(MARK));
  const fiber = lines.findIndex((l) => /^fiber:\s*$/.test(l));
  if (fiber < 0) throw new Error("config.yml has no fiber: section");
  // Only the fiber section's own listening address (the rpc: section has one too).
  let end = lines.findIndex((l, i) => i > fiber && /^[a-z_]+:/.test(l));
  if (end < 0) end = lines.length;
  for (let i = fiber + 1; i < end; i++) {
    const m = lines[i].match(/^  listening_addr: "\/ip4\/(127\.0\.0\.1|0\.0\.0\.0)\/tcp\/(\d+)"\s*$/);
    if (m) lines[i] = `  listening_addr: "/ip4/${pub ? "0.0.0.0" : "127.0.0.1"}/tcp/${m[2]}"`;
  }
  const add = [];
  for (const [key, name] of Object.entries(KEYS)) {
    const v = env[name]?.trim();
    if (!v) continue;
    if (!/^[0-9]{1,20}$/.test(v)) throw new Error(`${name} must be a whole number of shannons`);
    // A value the stock config already sets is replaced, not duplicated.
    lines = lines.filter((l, i) => !(i > fiber && i < end && new RegExp(`^  ${key}:`).test(l)));
    add.push(`  ${key}: ${v} ${MARK}`);
  }
  lines.splice(fiber + 1, 0, ...add);
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  for (const f of process.argv.slice(2)) {
    const before = readFileSync(f, "utf8");
    const after = patch(before, process.env);
    if (after !== before) writeFileSync(f, after);
    const listen = after.split("\n").find((l) => /^  listening_addr: "\/ip4/.test(l));
    console.log(`node-public: ${f}: ${listen?.trim()}${Object.values(KEYS).some((k) => process.env[k]) ? ", wallet channel amounts set" : ""}`);
  }
}
