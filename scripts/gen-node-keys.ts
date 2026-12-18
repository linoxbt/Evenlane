// Creates nodes/<name>/ckb/key (32-byte hex secret, one line) for each demo node
// if missing, copies the testnet config, and prints the testnet address to fund.
// Usage: tsx scripts/gen-node-keys.ts
import { ccc } from "@ckb-ccc/core";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NODES = [
  { name: "a", role: "payer", rpc: 8227, p2p: 8118 },
  { name: "b", role: "payee", rpc: 8237, p2p: 8119 },
];
// Path to config/testnet/config.yml from a nervosnetwork/fiber checkout (v0.10.1).
const FIBER_CONFIG = process.env.FIBER_TESTNET_CONFIG;
const CKB_RPC = process.env.CKB_RPC_URL ?? "https://testnet.ckb.dev/";

const client = new ccc.ClientPublicTestnet();
for (const n of NODES) {
  const dir = join("nodes", n.name);
  mkdirSync(join(dir, "ckb"), { recursive: true });
  const keyPath = join(dir, "ckb", "key");
  if (!existsSync(keyPath)) writeFileSync(keyPath, randomBytes(32).toString("hex") + "\n", { mode: 0o600 });
  const cfgPath = join(dir, "config.yml");
  if (!existsSync(cfgPath)) {
    if (!FIBER_CONFIG || !existsSync(FIBER_CONFIG)) {
      console.error(`missing ${cfgPath}: set FIBER_TESTNET_CONFIG to fiber's config/testnet/config.yml`);
      process.exit(1);
    }
    let cfg = readFileSync(FIBER_CONFIG, "utf8");
    cfg = cfg.replace('listening_addr: "/ip4/0.0.0.0/tcp/8228"', `listening_addr: "/ip4/127.0.0.1/tcp/${n.p2p}"`);
    cfg = cfg.replace('listening_addr: "127.0.0.1:8227"', `listening_addr: "127.0.0.1:${n.rpc}"`);
    cfg = cfg.replace('rpc_url: "https://testnet.ckbapp.dev/"', `rpc_url: "${CKB_RPC}"`);
    writeFileSync(cfgPath, cfg);
  }
  const secret = "0x" + readFileSync(keyPath, "utf8").trim();
  // fnn may encrypt ckb/key in place on first start; then the address is in nodes/<n>/address.txt
  let address: string;
  if (/^0x[0-9a-f]{64}$/.test(secret)) {
    const signer = new ccc.SignerCkbPrivateKey(client, secret);
    address = await signer.getRecommendedAddress();
    writeFileSync(join(dir, "address.txt"), address + "\n");
  } else {
    address = readFileSync(join(dir, "address.txt"), "utf8").trim();
  }
  console.log(`node ${n.name} (${n.role}) rpc 127.0.0.1:${n.rpc} p2p ${n.p2p}\n  fund: ${address}`);
}
process.exit(0);
