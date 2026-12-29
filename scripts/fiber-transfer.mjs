#!/usr/bin/env node
// Moves the demo Fiber nodes' state from the hub service to the nodes service over Railway's
// private network, exactly once, and serves the nodes service's health check.
//
//   serve  <dir>        Hub side. Streams <dir> as a .tgz to one caller with the bearer token
//                       (EVENLANE_TRANSFER_TOKEN). Only when that caller confirms (POST /ack with the
//                       archive's sha256) that it has unpacked it is <dir> renamed, so no node can ever
//                       start from this copy again. Without a matching confirmation within 10 minutes
//                       the copy stays in place and can be served again. Listens on
//                       [::]:EVENLANE_TRANSFER_PORT (default 9090), a port the public domain does not route to.
//   fetch  <url> <dir>  Nodes side. Downloads the .tgz, checks it holds both nodes, unpacks into <dir>,
//                       then confirms receipt. If the confirmation is refused, the unpacked copy is removed.
//   health              Nodes side. HTTP GET /api/health on [::]:PORT answers 200 while both
//                       fnn RPCs answer node_info (the platform's health check).
//
// Why once: a Fiber node started from an old copy of its channel state can publish a revoked
// commitment and lose the channel. After a transfer exactly one copy is live.
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";

const [cmd, ...args] = process.argv.slice(2);
const log = (m) => console.error(`[fiber-transfer] ${m}`);
const token = process.env.EVENLANE_TRANSFER_TOKEN ?? "";

function sameToken(header) {
  const got = Buffer.from(String(header ?? "").replace(/^Bearer\s+/i, ""));
  const want = Buffer.from(token);
  return token.length >= 32 && got.length === want.length && timingSafeEqual(got, want);
}

// When the nodes' RPC requires biscuit auth, probes send a token that only grants read("node").
const rpcHeaders = { "content-type": "application/json" };
if (process.env.EVENLANE_RPC_BISCUIT) rpcHeaders.authorization = `Bearer ${process.env.EVENLANE_RPC_BISCUIT}`;
// Railway's private network is IPv6; fall back to IPv4 where the kernel has no IPv6.
const ANY = existsSync("/proc/net/if_inet6") ? "::" : "0.0.0.0";

async function rpcOk(url) {
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: rpcHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "node_info", params: [] }),
      signal: AbortSignal.timeout(5000),
    });
    const j = await r.json();
    return !!j?.result?.pubkey;
  } catch {
    return false;
  }
}

if (cmd === "serve") {
  const dir = args[0];
  if (token.length < 32) throw new Error("EVENLANE_TRANSFER_TOKEN must be at least 32 characters");
  if (!existsSync(join(dir, "a", "config.yml")) || !existsSync(join(dir, "b", "config.yml"))) {
    log(`${dir} holds no node state; nothing to serve`);
    process.exit(0);
  }
  // idle -> sending -> awaiting-ack -> done. Back to idle if anything goes wrong before the ack.
  let state = "idle";
  let sentHash = null;
  let ackTimer = null;
  const ackWithinMs = Number(process.env.EVENLANE_TRANSFER_ACK_MS ?? 10 * 60_000);
  const reset = (why) => {
    log(`${why}; this copy stays in place and can be served again`);
    state = "idle";
    sentHash = null;
    if (ackTimer) clearTimeout(ackTimer);
  };
  const server = createServer((req, res) => {
    if (!sameToken(req.headers.authorization)) return res.writeHead(req.url === "/fiber.tgz" || req.url === "/ack" ? 401 : 404).end();
    if (req.method === "POST" && req.url === "/ack") {
      let body = "";
      req.on("data", (d) => (body += d).length > 1000 && req.destroy());
      req.on("end", () => {
        let got = null;
        try {
          got = JSON.parse(body).sha256;
        } catch {}
        if (state !== "awaiting-ack" || !sentHash) return res.writeHead(409).end("nothing awaiting confirmation\n");
        if (got !== sentHash) {
          res.writeHead(409).end("checksum does not match what was sent\n");
          return reset("receiver reported a different checksum");
        }
        clearTimeout(ackTimer);
        // This copy must never run again: the nodes service now owns the only live state.
        const moved = `${dir}.transferred-${new Date().toISOString().replace(/[:.]/g, "")}`;
        renameSync(dir, moved);
        state = "done";
        log(`transfer confirmed by the receiver; local copy moved to ${moved}`);
        res.writeHead(200).end("ok\n");
        server.close();
      });
      return;
    }
    if (req.method !== "GET" || req.url !== "/fiber.tgz") return res.writeHead(404).end();
    if (state !== "idle") return res.writeHead(410).end(state === "done" ? "already transferred\n" : "a transfer is in progress\n");
    state = "sending";
    log("transfer started");
    res.writeHead(200, { "content-type": "application/gzip" });
    const tar = spawn("tar", ["czf", "-", "-C", dir, "--exclude=*.log", "--exclude=*.pid", "."], { stdio: ["ignore", "pipe", "inherit"] });
    const hash = createHash("sha256");
    tar.stdout.on("data", (d) => hash.update(d));
    tar.stdout.pipe(res);
    let tarCode = null;
    let sent = false;
    const settle = () => {
      if (tarCode === null || !sent || state !== "sending") return;
      if (tarCode !== 0) return reset(`tar failed (${tarCode})`);
      sentHash = hash.digest("hex");
      state = "awaiting-ack";
      log("archive sent; waiting for the receiver to confirm");
      ackTimer = setTimeout(() => reset("no confirmation from the receiver"), ackWithinMs);
    };
    tar.on("close", (code) => { tarCode = code ?? 1; settle(); });
    res.on("finish", () => { sent = true; settle(); });
    res.on("close", () => {
      if (res.writableFinished) return;
      tar.kill();
      if (state === "sending") reset("receiver went away mid-transfer");
    });
  });
  const port = Number(process.env.EVENLANE_TRANSFER_PORT ?? 9090);
  server.listen(port, ANY, () => log(`serving ${dir} once on ${ANY} port ${port}`));
} else if (cmd === "fetch") {
  const [url, dir] = args;
  // Kept on the volume (never deleted): if anything below fails, this file is the node state.
  const tmp = join(dirname(dir), `fiber-transfer-${new Date().toISOString().replace(/[:.]/g, "")}.tgz`);
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`transfer source answered ${res.status}`);
  const out = createWriteStream(tmp, { mode: 0o600 });
  const failed = new Promise((_, bad) => out.on("error", bad));
  failed.catch(() => {});
  const hash = createHash("sha256");
  for await (const chunk of res.body) {
    hash.update(chunk);
    if (!out.write(chunk)) await Promise.race([new Promise((ok) => out.once("drain", ok)), failed]);
  }
  await Promise.race([new Promise((ok, bad) => out.end((e) => (e ? bad(e) : ok()))), failed]);
  const list = spawnSync("tar", ["tzf", tmp], { encoding: "utf8" });
  if (list.status !== 0 || !/(^|\n)\.\/a\/config\.yml\n/.test(list.stdout) || !/(^|\n)\.\/b\/config\.yml\n/.test(list.stdout)) {
    throw new Error(`transfer archive ${tmp} does not hold both nodes`);
  }
  mkdirSync(dir, { recursive: true });
  const x = spawnSync("tar", ["xzf", tmp, "-C", dir], { stdio: "inherit" });
  if (x.status !== 0) {
    rmSync(join(dir, "a"), { recursive: true, force: true }); // no half-unpacked node may start
    throw new Error(`could not unpack ${tmp}`);
  }
  log(`unpacked node state into ${dir}`);
  // Tell the source it can retire its copy. If it refuses, remove what was unpacked: the source still
  // holds the live state, and two copies must never both run.
  const ack = await fetch(url.replace(/fiber\.tgz$/, "ack"), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ sha256: hash.digest("hex") }),
    signal: AbortSignal.timeout(30_000),
  }).catch((e) => ({ ok: false, status: String(e.message) }));
  if (!ack.ok) {
    rmSync(join(dir, "a"), { recursive: true, force: true });
    rmSync(join(dir, "b"), { recursive: true, force: true });
    throw new Error(`the source did not accept the confirmation (${ack.status}); removed the unpacked copy`);
  }
  log("source confirmed; this service now holds the only copy");
} else if (cmd === "health") {
  const urls = [process.env.EVENLANE_PAYER_RPC_URL ?? "http://127.0.0.1:8227", process.env.EVENLANE_PAYEE_RPC_URL ?? "http://127.0.0.1:8237"];
  const port = Number(process.env.PORT ?? 8080);
  createServer(async (req, res) => {
    const ok = (await Promise.all(urls.map(rpcOk))).every(Boolean);
    res.writeHead(ok ? 200 : 503, { "content-type": "application/json" }).end(JSON.stringify({ ok, nodes: urls.length }));
  }).listen(port, ANY, () => log(`health on ${ANY} port ${port}`));
} else {
  console.error("usage: fiber-transfer.mjs serve <dir> | fetch <url> <dir> | health");
  process.exit(2);
}
