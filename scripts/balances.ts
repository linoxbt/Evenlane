// Prints the L1 testnet CKB balance of each demo node's funding address.
import { ccc } from "@ckb-ccc/core";
import { readFileSync } from "node:fs";
const client = new ccc.ClientPublicTestnet();
for (const n of ["a", "b"]) {
  const addr = readFileSync(`nodes/${n}/address.txt`, "utf8").trim();
  const { script } = await ccc.Address.fromString(addr, client);
  const cap = await client.getBalance([script]);
  console.log(`node ${n}: ${ccc.fixedPointToString(cap)} CKB  ${addr}`);
}
process.exit(0);
