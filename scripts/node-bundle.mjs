#!/usr/bin/env node
// Encrypts or decrypts the demo Fiber node folders (keys + channel state) for the hosted deploy.
// The repo is public, so only the encrypted bundle is committed; the key lives in a Railway variable.
//   node scripts/node-bundle.mjs encrypt <in.tgz> <out.enc>   (key from EVENLANE_NODES_BUNDLE_KEY)
//   node scripts/node-bundle.mjs decrypt <in.enc> <out.tgz>
// Format: "EVNB1" | salt(16) | iv(12) | tag(16) | AES-256-GCM ciphertext; key = scrypt(pass, salt, 32).
import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes, scryptSync, createCipheriv, createDecipheriv } from "node:crypto";
const [mode, inPath, outPath] = process.argv.slice(2);
const pass = process.env.EVENLANE_NODES_BUNDLE_KEY;
if (!pass || !inPath || !outPath || !["encrypt", "decrypt"].includes(mode)) {
  console.error("usage: EVENLANE_NODES_BUNDLE_KEY=... node-bundle.mjs encrypt|decrypt <in> <out>");
  process.exit(2);
}
const MAGIC = Buffer.from("EVNB1");
const data = readFileSync(inPath);
if (mode === "encrypt") {
  const salt = randomBytes(16), iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", scryptSync(pass, salt, 32), iv);
  const body = Buffer.concat([c.update(data), c.final()]);
  writeFileSync(outPath, Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]));
} else {
  if (!data.subarray(0, 5).equals(MAGIC)) { console.error("not an Evenlane node bundle"); process.exit(1); }
  const salt = data.subarray(5, 21), iv = data.subarray(21, 33), tag = data.subarray(33, 49);
  const d = createDecipheriv("aes-256-gcm", scryptSync(pass, salt, 32), iv);
  d.setAuthTag(tag);
  writeFileSync(outPath, Buffer.concat([d.update(data.subarray(49)), d.final()]), { mode: 0o600 });
}
