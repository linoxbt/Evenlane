// Appends one row to docs/live-checks.md, the log of real checks against the hosted app.
import { appendFileSync, existsSync, writeFileSync } from "node:fs";

const FILE = process.env.EVENLANE_LIVE_LOG ?? "docs/live-checks.md";
const HEAD = `# Live checks

Every row is one run of a script in \`scripts/live/\` against the hosted app, with real Fiber payments on
CKB testnet. The scripts append their own rows; nothing here is typed by hand. Each payment hash opens a
proof page that checks the payment secret in your browser, and \`docs/testnet-evidence.md\` lists every
payment the hub has recorded.

| When (UTC) | Check | Result | Payments | Commit |
| --- | --- | --- | --- | --- |
`;

export function logRun({ check, ok, detail, hashes = [], web = "https://evenlane.netlify.app" }) {
  if (process.env.EVENLANE_LIVE_LOG === "off") return;
  if (!existsSync(FILE)) writeFileSync(FILE, HEAD);
  const when = new Date().toISOString().replace("T", " ").slice(0, 16);
  const pays = hashes.map((h) => `[\`${h.slice(0, 10)}…\`](${web}/proof/${h})`).join(" ");
  const commit = process.env.EVENLANE_COMMIT ?? "";
  appendFileSync(FILE, `| ${when} | ${check} | ${ok ? "pass" : "**FAIL**"}: ${detail.replace(/\|/g, "/")} | ${pays} | ${commit ? `\`${commit.slice(0, 7)}\`` : ""} |\n`);
}
