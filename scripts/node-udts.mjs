#!/usr/bin/env node
// Put the tokens in EVENLANE_NODE_UDTS on a Fiber node's udt_whitelist (config.yml, `ckb:` section),
// so the node opens, accepts and pays over channels in them. Run by the nodes service at boot,
// before the nodes start. Idempotent: lines it added before are replaced, nothing else is touched.
//
//   EVENLANE_NODE_UDTS='[{"name":"tUSD","script":{"code_hash":"0x..","hash_type":"type","args":"0x.."},
//     "cell_deps":[{"type_id":{"code_hash":"0x..","hash_type":"type","args":"0x.."}}],
//     "auto_accept_amount":100000000}]' node scripts/node-udts.mjs nodes/a/config.yml nodes/b/config.yml
//
// Each entry is fnn's own udt_whitelist format. JSON is valid YAML, so each is written as one line.
import { readFileSync, writeFileSync } from "node:fs";

const MARK = "# evenlane-node-udts";
const raw = process.env.EVENLANE_NODE_UDTS?.trim();
const files = process.argv.slice(2);

function entries() {
  if (!raw) return [];
  const list = JSON.parse(raw);
  if (!Array.isArray(list)) throw new Error("EVENLANE_NODE_UDTS must be a JSON list");
  const hex = (v, n) => typeof v === "string" && new RegExp(`^0x[0-9a-fA-F]${n ? `{${n}}` : "*"}$`).test(v);
  const script = (s) => s && hex(s.code_hash, 64) && ["type", "data", "data1", "data2"].includes(s.hash_type) && hex(s.args);
  for (const e of list) {
    if (!e || typeof e.name !== "string" || !/^[A-Za-z0-9._-]{1,16}$/.test(e.name)) throw new Error("each token needs a short name");
    if (!script(e.script)) throw new Error(`${e.name}: script must be {code_hash, hash_type, args}`);
    if (!Array.isArray(e.cell_deps) || !e.cell_deps.length) throw new Error(`${e.name}: cell_deps is required`);
    for (const d of e.cell_deps) {
      const ok = (d.type_id && script(d.type_id)) || (d.cell_dep && hex(d.cell_dep.out_point?.tx_hash, 64) && ["code", "dep_group"].includes(d.cell_dep.dep_type));
      if (!ok) throw new Error(`${e.name}: each cell dep is {type_id: script} or {cell_dep: {out_point, dep_type}}`);
    }
    if (e.auto_accept_amount !== undefined && !(Number.isSafeInteger(e.auto_accept_amount) && e.auto_accept_amount >= 0)) {
      throw new Error(`${e.name}: auto_accept_amount must be a whole number of base units`);
    }
  }
  return list;
}

export function patch(text, list) {
  const lines = text.split("\n").filter((l) => !l.includes(MARK));
  if (!list.length) return lines.join("\n");
  const at = lines.findIndex((l) => /^  udt_whitelist:\s*$/.test(l));
  const add = list.map((e) => `    - ${JSON.stringify(e)} ${MARK}`);
  if (at >= 0) {
    // Skip names the config already lists (e.g. RUSD from the stock testnet config).
    const block = [];
    for (let i = at + 1; i < lines.length && /^(    |\s*$)/.test(lines[i]); i++) block.push(lines[i]);
    const keep = add.filter((_, i) => !block.some((l) => new RegExp(`name:\\s*"?${list[i].name}"?\\s*$`).test(l)));
    lines.splice(at + 1, 0, ...keep);
  } else {
    const ckb = lines.findIndex((l) => /^ckb:\s*$/.test(l));
    if (ckb < 0) throw new Error("config.yml has no ckb: section");
    lines.splice(ckb + 1, 0, "  udt_whitelist:", ...add);
  }
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const list = entries();
  for (const f of files) {
    const before = readFileSync(f, "utf8");
    const after = patch(before, list);
    if (after !== before) writeFileSync(f, after);
    console.log(`node-udts: ${f}: ${list.length ? list.map((e) => e.name).join(", ") : "no extra tokens"}`);
  }
}
