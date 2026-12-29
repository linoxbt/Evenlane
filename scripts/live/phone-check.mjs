// Live browser check of the hosted web app on an iPhone 13 viewport, with a real Fiber payment:
//   landing page and menu, the comparison table on a phone, creating a tab, joining it from a second
//   phone, adding a receipt, paying 0.4 CKB of a 1 CKB share from the pay sheet, the "paid / left" row,
//   and the proof page verifying the payment secret in the browser. No page errors are allowed.
// Screenshots go to docs/screens/ (2x, for people to look at).
//
//   node scripts/live/phone-check.mjs     (needs Playwright with Chromium; EVENLANE_OPS_TOKEN optional)
// Each run appends a row to docs/live-checks.md.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { logRun } from "./log.mjs";

const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");
const WEB = (process.env.EVENLANE_WEB ?? "https://evenlane.netlify.app").replace(/\/$/, "");
const HUB = (process.env.EVENLANE_HUB ?? "https://evenlane-production.up.railway.app").replace(/\/$/, "");
const OPS = process.env.EVENLANE_OPS_TOKEN?.trim();
const SHOTS = process.env.EVENLANE_SHOTS ?? "docs/screens";
mkdirSync(SHOTS, { recursive: true });

const browser = await chromium.launch();
const errors = [];
const phone = async () => {
  const ctx = await browser.newContext({ ...devices["iPhone 13"], deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  // Netlify injects its own toolbar script, which the app's security policy blocks: not ours.
  page.on("console", (m) => m.type() === "error" && !/netlify|Content Security Policy|404/i.test(m.text()) && errors.push("console: " + m.text()));
  return page;
};
const hashes = [];
const finish = async (ok, detail) => {
  await browser.close();
  console.log(ok ? "pass:" : "FAIL:", detail);
  logRun({ check: "Phone browser: part payment", ok, detail, hashes, web: WEB });
  process.exit(ok ? 0 : 1);
};

try {
  const ada = await phone();
  const bao = await phone();
  await ada.goto(WEB + "/");
  await ada.waitForTimeout(2500);
  await ada.screenshot({ path: `${SHOTS}/landing.png` });
  const menuHidden = await ada.evaluate(() => getComputedStyle(document.querySelector(".menu-panel")).visibility === "hidden");
  if (!menuHidden) await finish(false, "the closed menu panel is visible");
  await ada.goto(WEB + "/fiber");
  await ada.waitForTimeout(1200);
  const overflow = await ada.evaluate(() => [...document.querySelectorAll(".compare-row")].some((x) => x.scrollWidth > x.clientWidth + 1));
  if (overflow) await finish(false, "the comparison table overflows a phone screen");

  await ada.goto(WEB + "/new");
  await ada.screenshot({ path: `${SHOTS}/new-tab.png` });
  await ada.fill('input[placeholder="Lisbon weekend"]', "Live phone check (test)");
  await ada.fill('input[placeholder="Ada"]', "Ada");
  await ada.click('button:has-text("Create tab")');
  await ada.waitForURL(/\/t\//);
  await ada.waitForTimeout(800);
  const code = (await ada.locator(".code-big").textContent()).trim();
  const tripId = ada.url().split("/t/")[1];

  await bao.goto(`${WEB}/j/${code}`);
  await bao.waitForTimeout(800);
  await bao.screenshot({ path: `${SHOTS}/join.png` });
  await bao.fill('input[placeholder="Cho"]', "Bao");
  await bao.click('button:has-text("Join tab")');
  await bao.waitForURL(/\/t\//);

  await ada.reload();
  await ada.waitForTimeout(800);
  await ada.fill('input[placeholder="Dinner"]', "Dinner");
  await ada.fill('input[placeholder="10"]', "2");
  await ada.click('button:has-text("Add receipt")');
  await ada.waitForTimeout(1500);
  await ada.screenshot({ path: `${SHOTS}/tab-organizer.png` });

  await bao.reload();
  await bao.waitForTimeout(1500);
  await bao.click('button:has-text("Settle up")');
  await bao.waitForTimeout(500);
  await bao.fill(".pay-part input", "0.4");
  await bao.screenshot({ path: `${SHOTS}/pay-sheet.png` });
  const t0 = Date.now();
  await bao.click(".sheet .btn.primary.wide");
  await bao.waitForSelector(".sheet .settled", { timeout: 90_000 });
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const left = (await bao.locator(".sheet p.center.muted").last().textContent()).trim();
  await bao.screenshot({ path: `${SHOTS}/paid.png` });
  if (!/0\.6 CKB is still left/.test(left)) await finish(false, `after paying 0.4 CKB: "${left}"`);
  const proofHref = await bao.locator('.sheet a[href^="/proof/"]').first().getAttribute("href");
  hashes.push(proofHref.split("/proof/")[1]);
  await bao.keyboard.press("Escape");
  await bao.waitForTimeout(2500);
  const row = (await bao.locator(".ob").first().textContent()).replace(/\s+/g, " ");
  if (!/0\.4 paid, 0\.6 left/.test(row)) await finish(false, `share row reads "${row}"`);
  await bao.locator(".payments").scrollIntoViewIfNeeded();
  await bao.screenshot({ path: `${SHOTS}/tab-after-part.png` });

  await bao.goto(WEB + proofHref);
  await bao.waitForSelector("text=Verified in your browser", { timeout: 20_000 });
  await bao.screenshot({ path: `${SHOTS}/proof.png` });

  if (OPS) await fetch(`${HUB}/api/ops/trips/${tripId}/archive`, { method: "POST", headers: { authorization: `Bearer ${OPS}`, "content-type": "application/json" }, body: "{}" });
  if (errors.length) await finish(false, `page errors: ${errors.join("; ").slice(0, 200)}`);
  await finish(true, `0.4 CKB of a 1 CKB share paid from the pay sheet in ${secs} s; row shows 0.4 paid, 0.6 left; proof page verified the secret; no page errors`);
} catch (e) {
  await finish(false, (e && e.message ? e.message : String(e)).split("\n")[0]);
}
