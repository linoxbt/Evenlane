// Live browser-wallet check, with real Fiber payments on CKB testnet. Two people, each with a fresh
// browser profile (so two separate wallets), use only the web app's own buttons:
//   1. each makes a browser wallet on /wallet; Ada gets testnet CKB with the faucet button, Bao from
//      the faucet directly (the hub allows one claim a day per connection, and both run from here);
//   2. each opens a CKB channel from the wallet to the hub's receiving node, over wss;
//   3. Ada starts an own-node tab and connects her wallet as her node; Bao joins; Ada adds a 4 CKB
//      receipt split two ways, so Bao owes Ada 2 CKB;
//   4. Ada presses "Ask … with my wallet" (her wallet makes the invoice); Bao presses "Pay … from my
//      wallet" (his wallet pays over Fiber, Bao → hub node → Ada, and hands in the secret);
//   5. the share shows settled, and the proof's secret hashes to the payment hash;
//   6. both wallets close their channels (the CKB returns on chain), unless --keep.
//
//   node scripts/live/wallet-check.mjs     (EVENLANE_SITE, default https://evenlane.netlify.app)
// Each run appends a row to docs/live-checks.md and saves screenshots under docs/screenshots/.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logRun } from "./log.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const SITE = (process.env.EVENLANE_SITE ?? "https://evenlane.netlify.app").replace(/\/$/, "");
// The script's own API calls go to the hub (the hosted site's pages call it directly too).
const HUB = (process.env.EVENLANE_HUB ?? "https://evenlane-production.up.railway.app").replace(/\/$/, "") + "/api";
const KEEP = process.argv.includes("--keep");
const SHOTS = new URL("../../docs/screenshots/", import.meta.url).pathname;
const CHECK = "Browser wallets: own-node share";
const hashes = [];
const fail = (msg) => {
  console.error("FAIL:", msg);
  logRun({ check: CHECK, ok: false, detail: msg, hashes });
  process.exit(1);
};
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)} s]`, ...a);
const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: "127.0.0.1,localhost" } : undefined;
// EVENLANE_WALLET_PROFILES reuses the browser profiles (so the wallets) of an earlier run: steps
// already done there (funded, channel open) are skipped.
const root = process.env.EVENLANE_WALLET_PROFILES ?? mkdtempSync(join(tmpdir(), "evenlane-wallets-"));

async function person(name) {
  const ctx = await chromium.launchPersistentContext(join(root, name), { proxy, viewport: { width: 420, height: 900 }, deviceScaleFactor: 2 });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => /Content.Security.Policy|Refused to/.test(m.text()) && errors.push(m.text()));
  page.on("dialog", (d) => d.accept());
  return { name, ctx, page, errors };
}
const text = (p, sel) => p.page.locator(sel).first().innerText().catch(() => "");
const ckbOf = (s) => Number((s.match(/([\d,]+(?:\.\d+)?)\s*CKB/) ?? [])[1]?.replace(/,/g, "") ?? NaN);

async function makeWallet(p) {
  await p.page.goto(`${SITE}/wallet`);
  const create = p.page.getByRole("button", { name: "Create a wallet" });
  const running = p.page.getByRole("heading", { name: "Your wallet" });
  await Promise.race([create.waitFor({ timeout: 120_000 }), running.waitFor({ timeout: 120_000 })]);
  if (await create.isVisible()) await create.click();
  await running.waitFor({ timeout: 120_000 });
  await p.page.getByText("Connected", { exact: true }).waitFor({ timeout: 60_000 });
  const address = await p.page.locator(".kv:has-text('Address') code").getAttribute("title");
  const pubkey = await p.page.locator(".kv:has-text('Node key') code").getAttribute("title");
  log(p.name, "wallet running, connected to the hub's node; address", address?.slice(0, 18) + "…");
  return { address, pubkey };
}

async function waitFunded(p, min) {
  for (let i = 0; i < 90; i++) {
    const v = ckbOf(await text(p, ".kv:has-text('On chain') b"));
    if (v >= min) return v;
    await p.page.waitForTimeout(10_000);
  }
  fail(`${p.name}'s wallet got no testnet CKB in 15 minutes`);
}

async function openChannel(p) {
  await p.page.getByLabel(/Your side/).fill("1000");
  await p.page.getByRole("button", { name: "Open channel" }).click();
  const ready = p.page.getByText("You can pay");
  const error = p.page.locator("p.error");
  await Promise.race([ready.waitFor({ timeout: 900_000 }), error.waitFor({ timeout: 900_000 })]);
  if (await error.isVisible()) fail(`${p.name}'s channel: ${await error.innerText()}`);
  log(p.name, "channel ready:", (await text(p, ".wallet-balances")).replace(/\s+/g, " "));
}

const browser = { ada: await person("ada"), bao: await person("bao") };
const { ada, bao } = browser;
try {
  const health = await (await fetch(`${HUB}/health`).catch(() => null))?.json().catch(() => null);
  log("site", SITE, "hub wallet peer", health?.wallet?.peerAddr ?? "(health via the hub's own address)");

  const [wa, wb] = [await makeWallet(ada), await makeWallet(bao)];
  // Testnet CKB: Ada with the page's faucet button, Bao from the faucet directly (the hub allows one
  // claim a day per connection, and both run from here). Skipped for a wallet that already has some.
  await ada.page.waitForTimeout(5_000); // a refresh of balances and channels
  const hasChannel = async (p) => p.page.getByText("You can pay").isVisible();
  const balance = async (p) => ckbOf(await text(p, ".kv:has-text('On chain') b"));
  if (!(await hasChannel(ada)) && !((await balance(ada)) >= 2000)) {
    await ada.page.getByRole("button", { name: /Get 10,000 testnet CKB/ }).click();
    await ada.page.locator(".settled, .error").first().waitFor({ timeout: 60_000 });
    const faucetNote = await text(ada, ".settled, .error");
    if (!/Claimed/.test(faucetNote)) fail(`faucet button: ${faucetNote}`);
    log("ada", "faucet button:", faucetNote.slice(0, 60));
  }
  if (!(await hasChannel(bao)) && !((await balance(bao)) >= 2000)) {
    const fb = await fetch("https://faucet-api.nervos.org/claim_events", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ claim_event: { address_hash: wb.address, amount: "10000" } }),
    });
    log("bao", "faucet claim HTTP", fb.status);
  }
  for (const p of [ada, bao]) if (!(await hasChannel(p))) log(p.name, "on chain", await waitFunded(p, 2000), "CKB");
  await ada.page.screenshot({ path: join(SHOTS, "wallet-funded.png"), fullPage: true });

  // One after the other, as two people would: the hub's node funds one wallet channel at a time.
  for (const p of [ada, bao]) {
    if (await hasChannel(p)) log(p.name, "channel already open:", (await text(p, ".wallet-balances")).replace(/\s+/g, " "));
    else await openChannel(p);
  }
  await ada.page.screenshot({ path: join(SHOTS, "wallet-channel.png"), fullPage: true });

  // Ada starts an own-node tab and connects her wallet as her node.
  await ada.page.goto(`${SITE}/new`);
  await ada.page.getByLabel("What's it for?").fill("Wallet check (test)");
  await ada.page.getByLabel("Your name").fill("Ada");
  await ada.page.getByText("Everyone uses their own Fiber node").click();
  await ada.page.getByRole("button", { name: "Create tab" }).click();
  await ada.page.waitForURL(/\/t\//, { timeout: 60_000 });
  const tripId = ada.page.url().split("/t/")[1].split(/[?#]/)[0];
  await ada.page.getByRole("button", { name: "Use my browser wallet" }).click({ timeout: 120_000 });
  await ada.page.getByText("This is your").waitFor({ timeout: 30_000 });
  log("ada", "own-node tab", tripId, "with her wallet as her node");

  const adaToken = await ada.page.evaluate((id) => localStorage.getItem(`evenlane.token.${id}`), tripId);
  const api = (path, init = {}) =>
    fetch(`${HUB}${path}`, { ...init, headers: { "content-type": "application/json", authorization: `Bearer ${adaToken}`, ...(init.headers ?? {}) } }).then((r) => r.json());
  const view = await api(`/trips/${tripId}`);
  await bao.page.goto(`${SITE}/j/${view.trip.joinCode}`);
  await bao.page.getByLabel("Your name").fill("Bao");
  await bao.page.getByRole("button", { name: "Join tab" }).click();
  await bao.page.waitForURL(/\/t\//, { timeout: 60_000 });
  await api(`/trips/${tripId}/receipts`, { method: "POST", body: JSON.stringify({ totalMinor: "400000000", memo: "Dinner", splitMode: "equal" }) });
  log("ada", "added a 4 CKB receipt; Bao owes Ada 2 CKB");

  // Ada asks with her wallet.
  await ada.page.reload();
  await ada.page.getByRole("button", { name: "Request" }).click({ timeout: 60_000 });
  await ada.page.getByRole("button", { name: /with my wallet/ }).click({ timeout: 120_000 });
  await ada.page.getByText("Invoice sent to Bao").waitFor({ timeout: 60_000 });
  log("ada", "her wallet made the invoice and posted it");

  // Bao pays from his wallet.
  await bao.page.reload();
  await bao.page.getByRole("button", { name: "Pay invoice" }).click({ timeout: 60_000 });
  const payBtn = bao.page.getByRole("button", { name: /from my wallet/ });
  await payBtn.waitFor({ timeout: 180_000 });
  const tPay = Date.now();
  await payBtn.click();
  await bao.page.getByText("Settled.").waitFor({ timeout: 180_000 });
  const paySecs = ((Date.now() - tPay) / 1000).toFixed(1);
  await bao.page.screenshot({ path: join(SHOTS, "wallet-paid.png"), fullPage: true });
  const proofHref = await bao.page.getByRole("link", { name: "See the payment proof" }).getAttribute("href");
  const hash = proofHref.split("/proof/")[1];
  hashes.push(hash);
  const proof = await (await fetch(`${HUB}/proof/${hash}`)).json();
  const sum = "0x" + createHash("sha256").update(Buffer.from(proof.preimage.slice(2), "hex")).digest("hex");
  if (sum !== hash) fail(`proof ${hash} does not check`);
  if (proof.custody !== "member") fail(`proof says custody ${proof.custody}, expected member`);
  if (proof.payeePubkey && wa.pubkey && proof.payeePubkey.replace(/^0x/, "") !== wa.pubkey.replace(/^0x/, "")) fail("the payee is not Ada's wallet");
  log("bao", `paid 2 CKB from his wallet in ${paySecs} s; proof ${hash.slice(0, 12)}… checks; custody: member`);

  for (const p of [ada, bao]) if (p.errors.length) fail(`${p.name}'s page errors: ${p.errors.slice(0, 2).join(" | ")}`);

  if (!KEEP) {
    for (const p of [ada, bao]) {
      await p.page.goto(`${SITE}/wallet`);
      await p.page.getByRole("button", { name: "Close channel" }).click({ timeout: 120_000 });
      const closing = p.page.getByText(/closing/i).first();
      const error = p.page.locator("p.error");
      await Promise.race([closing.waitFor({ timeout: 90_000 }), error.waitFor({ timeout: 90_000 })]);
      if (await error.isVisible()) fail(`${p.name}'s channel close: ${await error.innerText()}`);
      log(p.name, "channel closing; its CKB returns on chain");
    }
  }
  logRun({ check: CHECK, ok: true, detail: `two new browser wallets opened channels to the hub's node over wss; Bao paid Ada's 2 CKB invoice from his wallet in ${paySecs} s (Bao → hub node → Ada); secret checks; custody: member`, hashes });
  console.log("pass: browser wallet to browser wallet over Fiber; secret checks");
} catch (e) {
  for (const p of [ada, bao]) await p.page.screenshot({ path: join(root, `${p.name}-fail.png`), fullPage: true }).catch(() => {});
  fail(`${e.message.split("\n")[0]} (screenshots in ${root})`);
} finally {
  // Closing a channel takes a moment of the node running; give it before the tabs go.
  await ada.page.waitForTimeout(KEEP ? 0 : 20_000).catch(() => {});
  await ada.ctx.close();
  await bao.ctx.close();
}
