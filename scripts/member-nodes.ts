// Sets up two member Fiber nodes (Ada and Bao) that the hub does not control, for the own-node live
// check (scripts/live/own-node-check.mjs). Creates keys and testnet configs in a directory you choose,
// prints the addresses to fund, and with --claim asks the testnet faucet for CKB.
//
// Usage: tsx scripts/member-nodes.ts <dir> [--claim]
// Needs FIBER_TESTNET_CONFIG = fiber's config/testnet/config.yml (v0.10.1).
// Then start each node:  cd <dir>/ada && FIBER_SECRET_KEY_PASSWORD=... fnn -c config.yml -d .
import { ccc } from "@ckb-ccc/core";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [base, flag] = process.argv.slice(2);
const cfgSrc = process.env.FIBER_TESTNET_CONFIG;
if (!base || !cfgSrc || !existsSync(cfgSrc)) {
  console.error("usage: FIBER_TESTNET_CONFIG=.../config/testnet/config.yml tsx scripts/member-nodes.ts <dir> [--claim]");
  process.exit(1);
}
const client = new ccc.ClientPublicTestnet();
const NODES = [
  { name: "ada", rpc: 8247, p2p: 8120 },
  { name: "bao", rpc: 8257, p2p: 8121 },
];
for (const n of NODES) {
  const dir = join(base, n.name);
  mkdirSync(join(dir, "ckb"), { recursive: true });
  const keyPath = join(dir, "ckb", "key");
  const addrPath = join(dir, "address.txt");
  if (!existsSync(keyPath)) {
    const hex = randomBytes(32).toString("hex");
    writeFileSync(keyPath, `${hex}\n`, { mode: 0o600 });
    writeFileSync(addrPath, `${await new ccc.SignerCkbPrivateKey(client, `0x${hex}`).getRecommendedAddress()}\n`);
  }
  const cfgPath = join(dir, "config.yml");
  if (!existsSync(cfgPath)) {
    let cfg = readFileSync(cfgSrc, "utf8");
    cfg = cfg.replace('listening_addr: "/ip4/0.0.0.0/tcp/8228"', `listening_addr: "/ip4/127.0.0.1/tcp/${n.p2p}"`);
    cfg = cfg.replace('listening_addr: "127.0.0.1:8227"', `listening_addr: "127.0.0.1:${n.rpc}"`);
    writeFileSync(cfgPath, cfg);
  }
  const address = readFileSync(addrPath, "utf8").trim();
  console.log(`${n.name}: rpc http://127.0.0.1:${n.rpc} p2p ${n.p2p}\n  address ${address}`);
  if (flag === "--claim") {
    const res = await fetch("https://faucet-api.nervos.org/claim_events", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ claim_event: { address_hash: address, amount: "10000" } }),
    });
    console.log(`  faucet: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
}
process.exit(0);
