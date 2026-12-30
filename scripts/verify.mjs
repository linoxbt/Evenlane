#!/usr/bin/env node
// `pnpm verify` (or `npm run verify`): runs every check the project has and records each result.
//
// Steps: typecheck, every app test file, the web build, the Slack app's lint and tests, and a
// dependency audit of both packages. Each test is recorded by file and name, with its time, in
// docs/test-results.md (for people) and docs/test-results.json (for tools). Exits 1 if any step fails.
//
//   pnpm verify                 run everything and write the results
//   pnpm verify --no-write      run everything, write nothing (CI)
//   pnpm verify --skip-audit    leave out the audit (it needs the npm registry)

import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const slack = join(root, "integrations/slack");
const args = new Set(process.argv.slice(2));
const write = !args.has("--no-write");
const skipAudit = args.has("--skip-audit");
const work = mkdtempSync(join(tmpdir(), "evenlane-verify-"));

function run(cmd, cmdArgs, cwd = root, extraEnv = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(cmd, cmdArgs, { cwd, env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", ...extraEnv } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", (e) => resolve({ code: 127, out: String(e), ms: Date.now() - started }));
    child.on("close", (code) => resolve({ code: code ?? 1, out, ms: Date.now() - started }));
  });
}

const unescape = (s) =>
  s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

// Node's JUnit reporter: one <testcase> per test, with a <failure> child when it fails.
function parseJunit(xml) {
  const cases = [];
  const re = /<testcase\s+name="([^"]*)"\s+time="([^"]*)"[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g;
  for (const m of xml.matchAll(re)) {
    const body = m[4] ?? "";
    const status = /<failure/.test(body) ? "fail" : /<skipped/.test(body) ? "skip" : "pass";
    const reason = status === "fail" ? unescape((body.match(/message="([^"]*)"/) ?? [])[1] ?? "failed") : undefined;
    cases.push({ name: unescape(m[1]), ms: Math.round(Number(m[2]) * 1000), status, reason });
  }
  return cases;
}

const testFiles = (dir, suffix) =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(suffix)).sort().map((f) => join(dir, f)) : [];

async function testFile(file, cwd, execArgv, env = {}, tag = "") {
  const report = join(work, `${tag}${relative(root, file).replace(/[\\/]/g, "_")}.xml`);
  const res = await run(
    process.execPath,
    [...execArgv, "--test", "--test-reporter=junit", `--test-reporter-destination=${report}`, file],
    cwd,
    env,
  );
  const cases = existsSync(report) ? parseJunit(readFileSync(report, "utf8")) : [];
  const failed = res.code !== 0 && !cases.some((c) => c.status === "fail");
  if (failed) cases.push({ name: "(file did not run)", ms: res.ms, status: "fail", reason: res.out.trim().split("\n").slice(-5).join(" ") });
  return { file: relative(root, file), ms: res.ms, cases };
}

async function pool(items, size, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]);
      }
    }),
  );
  return results;
}

const steps = [];
const log = (s) => process.stdout.write(`${s}\n`);
const mark = { pass: "✓", fail: "✗", skip: "–" };

async function command(name, cmd, cmdArgs, cwd, note) {
  const res = await run(cmd, cmdArgs, cwd);
  const step = { name, status: res.code === 0 ? "pass" : "fail", ms: res.ms, detail: note?.(res) };
  if (step.status === "fail") step.output = res.out.trim().split("\n").slice(-15).join("\n");
  steps.push(step);
  log(`${mark[step.status]} ${name} (${(res.ms / 1000).toFixed(1)} s)${step.detail ? ` — ${step.detail}` : ""}`);
  if (step.output) log(step.output.replace(/^/gm, "    "));
  return step;
}

async function suite(name, files, cwd, execArgv, env = {}, tag = "") {
  const started = Date.now();
  const results = await pool(files, 4, (f) => testFile(f, cwd, execArgv, env, tag));
  const cases = results.flatMap((r) => r.cases);
  const failed = cases.filter((c) => c.status === "fail");
  const step = {
    name,
    status: failed.length || !cases.length ? "fail" : "pass",
    ms: Date.now() - started,
    detail: `${cases.length - failed.length}/${cases.length} tests pass in ${files.length} files`,
    files: results,
  };
  steps.push(step);
  log(`${mark[step.status]} ${name} (${(step.ms / 1000).toFixed(1)} s) — ${step.detail}`);
  for (const r of results) for (const c of r.cases) if (c.status === "fail") log(`    ✗ ${r.file}: ${c.name}\n      ${c.reason}`);
  return step;
}

async function audit(name, cwd) {
  if (skipAudit) {
    steps.push({ name, status: "skip", ms: 0, detail: "left out (--skip-audit)" });
    log(`– ${name} — left out`);
    return;
  }
  const res = await run(process.platform === "win32" ? "npm.cmd" : "npm", ["audit", "--omit=dev", "--json"], cwd);
  let detail;
  let status;
  try {
    const v = JSON.parse(res.out).metadata.vulnerabilities;
    const total = Object.values(v).reduce((a, b) => a + b, 0);
    status = total === 0 ? "pass" : "fail";
    detail = total === 0 ? "0 vulnerabilities in production dependencies" : `${total} vulnerabilities (${JSON.stringify(v)})`;
  } catch {
    status = "skip";
    detail = "the npm registry could not be reached";
  }
  steps.push({ name, status, ms: res.ms, detail });
  log(`${mark[status]} ${name} (${(res.ms / 1000).toFixed(1)} s) — ${detail}`);
}

const started = Date.now();
log("Evenlane verify\n");

const tsc = join(root, "node_modules/typescript/bin/tsc");
await command("Typecheck (hub, packages, web)", process.execPath, [tsc, "-p", "tsconfig.json", "--noEmit"], root);

const appFiles = [
  ...readdirSync(join(root, "packages")).flatMap((p) => testFiles(join(root, "packages", p, "test"), ".test.ts")),
  ...testFiles(join(root, "apps/hub/test"), ".test.ts"),
];
// The hub's own tests use SQLite above; they run again on Postgres when a test database is given
// (CI starts one), as several hub instances share Postgres in production.
const testDb = process.env.EVENLANE_TEST_DATABASE_URL?.trim();
await suite("App tests (money rules, Fiber adapter, hub)", appFiles, root, ["--import", "tsx"], { EVENLANE_TEST_DATABASE_URL: "" });
if (testDb) {
  await suite("Hub tests on Postgres (multi-instance)", testFiles(join(root, "apps/hub/test"), ".test.ts"), root, ["--import", "tsx"], { EVENLANE_TEST_DATABASE_URL: testDb }, "pg_");
} else {
  steps.push({ name: "Hub tests on Postgres (multi-instance)", status: "skip", ms: 0, detail: "set EVENLANE_TEST_DATABASE_URL to a Postgres database to run them" });
  log("– Hub tests on Postgres — left out: set EVENLANE_TEST_DATABASE_URL to a Postgres database");
}

// pnpm keeps the web app's dependencies in apps/web; npm hoists them. Resolve from apps/web for both.
const vite = join(dirname(createRequire(join(root, "apps/web/package.json")).resolve("vite/package.json")), "bin/vite.js");
await command("Web app build", process.execPath, [vite, "build", "--logLevel", "error"], join(root, "apps/web"));

if (existsSync(join(slack, "node_modules"))) {
  const biome = join(slack, "node_modules/@biomejs/biome/bin/biome");
  await command("Slack app lint", process.execPath, [biome, "check", "."], slack);
  const slackFiles = [
    ...testFiles(join(slack, "tests"), ".spec.js"),
    ...readdirSync(join(slack, "tests"), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .flatMap((d) => readdirSync(join(slack, "tests", d.name), { recursive: true })
        .filter((f) => String(f).endsWith(".spec.js"))
        .map((f) => join(slack, "tests", d.name, String(f)))),
  ].sort();
  await suite("Slack app tests", slackFiles, slack, []);
} else {
  steps.push({ name: "Slack app lint and tests", status: "fail", ms: 0, detail: "integrations/slack has no node_modules: run `npm ci --prefix integrations/slack`" });
  log("✗ Slack app lint and tests — install its dependencies first: npm ci --prefix integrations/slack");
}

await audit("Dependency audit (app)", root);
await audit("Dependency audit (Slack app)", slack);

const failed = steps.filter((s) => s.status === "fail");
const tests = steps.flatMap((s) => s.files ?? []).flatMap((f) => f.cases);
const passed = tests.filter((t) => t.status === "pass").length;
const totalMs = Date.now() - started;
log(`\n${failed.length ? "✗ FAILED" : "✓ ALL CHECKS PASS"}: ${passed}/${tests.length} tests, ${steps.length - failed.length}/${steps.length} steps, ${(totalMs / 1000).toFixed(1)} s`);

if (write) {
  const head = await run("git", ["rev-parse", "--short", "HEAD"]);
  const commit = head.code === 0 ? head.out.trim() : "unknown";
  const status = await run("git", ["status", "--porcelain", "--untracked-files=no", "--", ".", ":!docs/test-results.*"]);
  const dirty = status.code === 0 && status.out.trim() ? " (with uncommitted changes)" : "";
  const when = new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC";
  const icon = { pass: "pass", fail: "**FAIL**", skip: "not run" };
  const md = [
    "# Test results",
    "",
    "Written by `pnpm verify` (`scripts/verify.mjs`). Run it again to refresh this file; don't edit it by hand.",
    "",
    `| | |`,
    `| --- | --- |`,
    `| Result | ${failed.length ? `**${failed.length} step(s) failed**` : "all checks pass"} |`,
    `| Tests | ${passed} / ${tests.length} pass |`,
    `| Run | ${when}, commit \`${commit}\`${dirty}, Node ${process.version}, ${(totalMs / 1000).toFixed(1)} s |`,
    "",
    "Live checks against the hosted app and the testnet are in [live-checks.md](live-checks.md) and",
    "[testnet-evidence.md](testnet-evidence.md); they need the ops token, so `pnpm verify` doesn't run them.",
    "",
    "## Steps",
    "",
    "| Step | Result | Time | Detail |",
    "| --- | --- | --- | --- |",
    ...steps.map((s) => `| ${s.name} | ${icon[s.status]} | ${(s.ms / 1000).toFixed(1)} s | ${s.detail ?? ""} |`),
    "",
  ];
  for (const s of steps.filter((x) => x.files)) {
    md.push(`## ${s.name}`, "");
    for (const f of s.files) {
      const ok = f.cases.filter((c) => c.status === "pass").length;
      md.push(`### \`${f.file}\` (${ok}/${f.cases.length})`, "", "| | Test | Time |", "| --- | --- | --- |");
      for (const c of f.cases) {
        const name = c.name.replace(/\|/g, "\\|");
        md.push(`| ${icon[c.status]} | ${name}${c.reason ? ` — ${c.reason.replace(/\|/g, "\\|")}` : ""} | ${c.ms} ms |`);
      }
      md.push("");
    }
  }
  writeFileSync(join(root, "docs/test-results.md"), md.join("\n"));
  writeFileSync(
    join(root, "docs/test-results.json"),
    `${JSON.stringify({ when, commit, dirty: Boolean(dirty), node: process.version, ms: totalMs, passed, total: tests.length, steps }, null, 2)}\n`,
  );
  log("Recorded in docs/test-results.md and docs/test-results.json");
}

process.exit(failed.length ? 1 : 0);
