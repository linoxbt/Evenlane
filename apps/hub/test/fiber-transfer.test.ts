// The one-time move of the Fiber node state from the hub service to the nodes service.
// Two copies of one node's channel state must never both run, so: a wrong token gets nothing,
// the source is renamed once the receiver has it all, a second request is refused, and a
// receiver that drops mid-transfer leaves the source in place for a retry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { request } from "node:http";

const SCRIPT = resolve(import.meta.dirname, "../../../scripts/fiber-transfer.mjs");
const TOKEN = randomBytes(32).toString("hex");

function makeSource(root: string, bytes = 64_000): string {
  const src = join(root, "fiber");
  for (const n of ["a", "b"]) {
    mkdirSync(join(src, n), { recursive: true });
    writeFileSync(join(src, n, "config.yml"), `node: ${n}\n`);
  }
  writeFileSync(join(src, "a", "store.bin"), randomBytes(bytes));
  writeFileSync(join(src, "a", "fnn.log"), "not copied\n");
  return src;
}

function run(args: string[], env: Record<string, string>): Promise<{ code: number; out: string }> {
  return new Promise((ok) => {
    const p = spawn(process.execPath, [SCRIPT, ...args], { env: { ...process.env, ...env } });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (code) => ok({ code: code ?? 1, out }));
  });
}

async function serve(dir: string, port: number): Promise<ChildProcess> {
  const p = spawn(process.execPath, [SCRIPT, "serve", dir], {
    env: { ...process.env, EVENLANE_TRANSFER_TOKEN: TOKEN, EVENLANE_TRANSFER_PORT: String(port) },
  });
  await new Promise<void>((ok) => p.stderr!.on("data", (d) => String(d).includes("serving") && ok()));
  return p;
}

const exited = (p: ChildProcess) => new Promise<void>((ok) => (p.exitCode !== null ? ok() : p.on("exit", () => ok())));

test("node state moves exactly once and the source can never start again", async () => {
  const root = mkdtempSync(join(tmpdir(), "evl-xfer-"));
  const src = makeSource(root);
  const port = 19_000 + Math.floor(Math.random() * 1000);
  const server = await serve(src, port);
  const url = `http://127.0.0.1:${port}/fiber.tgz`;

  const bad = await run(["fetch", url, join(root, "bad")], { EVENLANE_TRANSFER_TOKEN: "x".repeat(40) });
  assert.notEqual(bad.code, 0);
  assert.match(bad.out, /401/);
  assert.ok(existsSync(join(src, "a", "config.yml")), "a refused request must not move the source");

  const good = await run(["fetch", url, join(root, "dst")], { EVENLANE_TRANSFER_TOKEN: TOKEN });
  assert.equal(good.code, 0, good.out);
  assert.deepEqual(readFileSync(join(root, "dst", "a", "store.bin")), readFileSync(readdirSync(root).filter((n) => n.startsWith("fiber.transferred-")).map((n) => join(root, n, "a", "store.bin"))[0]!));
  assert.equal(existsSync(join(root, "dst", "a", "fnn.log")), false, "logs are not copied");
  await exited(server);
  assert.equal(existsSync(src), false, "the source is renamed so it cannot start");

  const again = await run(["fetch", url, join(root, "dst2")], { EVENLANE_TRANSFER_TOKEN: TOKEN });
  assert.notEqual(again.code, 0, "a second fetch must fail");
});

test("a receiver that drops mid-transfer leaves the source for a retry", async () => {
  const root = mkdtempSync(join(tmpdir(), "evl-xfer-"));
  const src = makeSource(root, 30_000_000);
  const port = 20_000 + Math.floor(Math.random() * 1000);
  const server = await serve(src, port);

  await new Promise<void>((ok) => {
    const req = request({ host: "127.0.0.1", port, path: "/fiber.tgz", headers: { authorization: `Bearer ${TOKEN}` } }, (res) => {
      res.once("data", () => { req.destroy(); ok(); });
    });
    req.on("error", () => ok());
    req.end();
  });
  await new Promise((ok) => setTimeout(ok, 300));
  assert.ok(existsSync(join(src, "a", "config.yml")), "an interrupted transfer must not move the source");

  const retry = await run(["fetch", `http://127.0.0.1:${port}/fiber.tgz`, join(root, "dst")], { EVENLANE_TRANSFER_TOKEN: TOKEN });
  assert.equal(retry.code, 0, retry.out);
  await exited(server);
  assert.equal(existsSync(src), false);
});

test("the source is retired only on a matching confirmation; a wrong checksum keeps it", async () => {
  const root = mkdtempSync(join(tmpdir(), "evl-xfer-"));
  const src = makeSource(root);
  const port = 21_000 + Math.floor(Math.random() * 1000);
  const server = await serve(src, port);
  const url = `http://127.0.0.1:${port}`;
  const auth = { authorization: `Bearer ${TOKEN}` };
  const body = await (await fetch(`${url}/fiber.tgz`, { headers: auth })).arrayBuffer();
  assert.ok(body.byteLength > 0);
  await new Promise((ok) => setTimeout(ok, 100));
  assert.ok(existsSync(join(src, "a", "config.yml")), "the download alone must not retire the source");
  const wrong = await fetch(`${url}/ack`, { method: "POST", headers: auth, body: JSON.stringify({ sha256: "0".repeat(64) }) });
  assert.equal(wrong.status, 409);
  assert.ok(existsSync(join(src, "a", "config.yml")), "a wrong checksum must not retire the source");
  // Back to idle: a proper fetch (download, unpack, confirm) now completes the move.
  const good = await run(["fetch", `${url}/fiber.tgz`, join(root, "dst")], { EVENLANE_TRANSFER_TOKEN: TOKEN });
  assert.equal(good.code, 0, good.out);
  await exited(server);
  assert.equal(existsSync(src), false);
});
