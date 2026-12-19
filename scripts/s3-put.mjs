#!/usr/bin/env node
// Uploads one file to an S3-compatible bucket (Railway buckets included) with AWS Signature V4.
// No SDK: the nodes image stays small, and this is the only S3 call Evenlane makes.
//   node scripts/s3-put.mjs <file> <object-key>
// Env: BACKUP_S3_ENDPOINT (https://...), BACKUP_S3_BUCKET, BACKUP_S3_REGION (default "auto"),
//      BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY,
//      BACKUP_S3_URL_STYLE ("virtual-host", the default, or "path").
import { readFileSync } from "node:fs";
import { createHash, createHmac } from "node:crypto";
import { pathToFileURL } from "node:url";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

// RFC 3986 encoding of each path segment, as SigV4 requires; "/" between segments is kept.
const encodePath = (p) => p.split("/").map((s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())).join("/");

/** Signs a request with AWS SigV4 and returns the headers to send (host excluded: fetch sets it). */
export function signV4({ method, url, payloadHash, accessKeyId, secretAccessKey, region, service = "s3", now = new Date(), extraHeaders = {} }) {
  const u = new URL(url);
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const headers = { host: u.host, "x-amz-date": amzDate, ...extraHeaders };
  if (payloadHash !== undefined && service === "s3") headers["x-amz-content-sha256"] = payloadHash;
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const canonicalHeaders = names.map((h) => `${h}:${lower[h]}\n`).join("");
  const signedHeaders = names.join(";");
  const query = [...u.searchParams].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
  const canonicalRequest = [method, encodePath(decodeURIComponent(u.pathname)) || "/", query, canonicalHeaders, signedHeaders, payloadHash ?? sha256("")].join("\n");
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\n");
  let key = hmac(`AWS4${secretAccessKey}`, day);
  for (const part of [region, service, "aws4_request"]) key = hmac(key, part);
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  const out = { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
  delete out.host;
  return { headers: out, signature };
}

export function objectUrl({ endpoint, bucket, key, style = "virtual-host" }) {
  const e = new URL(endpoint);
  const path = encodePath(key);
  return style === "path" ? `${e.origin}/${bucket}/${path}` : `${e.protocol}//${bucket}.${e.host}/${path}`;
}

async function main() {
  const [file, key] = process.argv.slice(2);
  const env = process.env;
  const need = (n) => env[n] || (console.error(`s3-put: ${n} is not set`), process.exit(2));
  if (!file || !key) { console.error("usage: s3-put.mjs <file> <object-key>"); process.exit(2); }
  const body = readFileSync(file);
  const url = objectUrl({ endpoint: need("BACKUP_S3_ENDPOINT"), bucket: need("BACKUP_S3_BUCKET"), key, style: env.BACKUP_S3_URL_STYLE || "virtual-host" });
  const payloadHash = sha256(body);
  const { headers } = signV4({
    method: "PUT", url, payloadHash,
    accessKeyId: need("BACKUP_S3_ACCESS_KEY_ID"), secretAccessKey: need("BACKUP_S3_SECRET_ACCESS_KEY"),
    region: env.BACKUP_S3_REGION || "auto",
    extraHeaders: { "content-type": "application/octet-stream" },
  });
  const res = await fetch(url, { method: "PUT", headers, body, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) {
    // The body of an S3 error names the problem (e.g. SignatureDoesNotMatch); it holds no secret.
    console.error(`s3-put: ${res.status} ${(await res.text()).slice(0, 300)}`);
    process.exit(1);
  }
  console.error(`s3-put: uploaded ${key} (${body.length} bytes)`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
