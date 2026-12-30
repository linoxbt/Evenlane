#!/usr/bin/env node
// Restore drill for the encrypted channel-state backups, without starting a node.
//
//   EVENLANE_BACKUP_KEY=... node scripts/backup-drill.mjs <backup.tgz.enc>
//
// Get the newest backup from the `fiber-backups` Railway bucket (dashboard: Download, or the Railway
// tool get-bucket-file, which gives a one-hour link). The drill checks that:
//   1. EVENLANE_BACKUP_KEY decrypts the archive (AES-256-GCM, so any tampering fails here);
//   2. it holds both nodes' key, config and channel store (RocksDB CURRENT and MANIFEST);
//   3. the key password in the archive unlocks each node's encrypted ckb/key, as fnn would.
// It prints no secret and deletes everything it unpacked. Never start a second copy of nodes that are
// still running: two nodes with the same channel state can lose the channel's funds (docs/operations.md).
import { execFileSync } from "node:child_process";
import { createDecipheriv, scryptSync } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const file = process.argv[2];
const key = process.env.EVENLANE_BACKUP_KEY;
if (!file || !key) {
  console.error("usage: EVENLANE_BACKUP_KEY=... node scripts/backup-drill.mjs <backup.tgz.enc>");
  process.exit(2);
}
const bundle = fileURLToPath(new URL("./node-bundle.mjs", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "evenlane-drill-"));
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};

// fnn's ckb/key: version(1) | salt(16) | nonce(12) | AES-256-GCM(key, 32 bytes) | tag(16); key = scrypt(password, N=2^17, r=8, p=1).
function unlocks(keyFile, password) {
  const buf = readFileSync(keyFile);
  const k = scryptSync(Buffer.from(password), buf.subarray(1, 17), 32, { N: 1 << 17, r: 8, p: 1, maxmem: 512 * 1024 * 1024 });
  const d = createDecipheriv("aes-256-gcm", k, buf.subarray(17, 29));
  d.setAuthTag(buf.subarray(buf.length - 16));
  try {
    return Buffer.concat([d.update(buf.subarray(29, buf.length - 16)), d.final()]).length === 32;
  } catch {
    return false;
  }
}

try {
  const tgz = join(work, "b.tgz");
  try {
    execFileSync(process.execPath, [bundle, "decrypt", file, tgz], { env: { ...process.env, EVENLANE_NODES_BUNDLE_KEY: key }, stdio: "pipe" });
    check("backup key decrypts the archive", true, `${(statSync(file).size / 1e6).toFixed(1)} MB`);
  } catch {
    check("backup key decrypts the archive", false, "wrong key, or the file is damaged");
    throw new Error("stop");
  }
  const x = join(work, "x");
  execFileSync("mkdir", ["-p", x]);
  execFileSync("tar", ["xzf", tgz, "-C", x]);
  const pwFile = join(x, ".password");
  const password = existsSync(pwFile) ? readFileSync(pwFile, "utf8").split("\n")[0] : null;
  check("key password is in the archive", Boolean(password));
  for (const n of ["a", "b"]) {
    const store = join(x, n, "fiber", "store");
    const files = existsSync(store) ? readdirSync(store) : [];
    const complete = ["ckb/key", "config.yml"].every((f) => existsSync(join(x, n, f))) && files.includes("CURRENT") && files.some((f) => f.startsWith("MANIFEST-"));
    check(`node ${n}: key, config and channel store present`, complete, `${files.length} store files`);
    if (password) check(`node ${n}: password unlocks its CKB key`, unlocks(join(x, n, "ckb", "key"), password));
  }
} catch (e) {
  if (e.message !== "stop") check("drill ran", false, e.message);
} finally {
  rmSync(work, { recursive: true, force: true });
}
const ok = results.length > 0 && results.every(Boolean);
console.log(ok ? "\nRESTORABLE: this backup has everything a restore needs." : "\nNOT RESTORABLE: see the failed checks above.");
process.exit(ok ? 0 : 1);
