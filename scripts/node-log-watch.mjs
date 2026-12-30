// Sits between an fnn node and the container log: passes every line through unchanged, and sends each
// ERROR line to the hub (POST /api/ops/node-alert), which raises a "node_error" alert. The same module's
// errors go out at most once an hour from here; the hub limits them again.
//
//   fnn ... > >(node scripts/node-log-watch.mjs a) 2>&1
//
// fnn writes into this process, so it must never die early: errors are swallowed, and SIGTERM/SIGINT
// are ignored (it exits when fnn closes its output).
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const ANSI = /\u001b\[[0-9;]*m/g;

/** The module and message of an fnn ERROR line, or null for any other line. */
export function parseErrorLine(line) {
  const plain = line.replace(ANSI, '');
  const m = /\bERROR\s+([\w:]+):\s*(.*)$/.exec(plain);
  if (!m) return null;
  return { module: m[1], message: m[2].trim().slice(0, 1000) };
}

export function createWatcher({ node, hubUrl, token, send = fetch, now = () => Date.now(), repeatAfterMs = 60 * 60_000, log = () => {} }) {
  const last = new Map();
  const enabled = Boolean(hubUrl && token && token.length >= 32);
  return async function onLine(line) {
    const hit = parseErrorLine(line);
    if (!hit || !enabled) return false;
    const t = last.get(hit.module);
    if (t !== undefined && now() - t < repeatAfterMs) return false;
    last.set(hit.module, now());
    try {
      const r = await send(new URL('/api/ops/node-alert', hubUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ node, module: hit.module, message: hit.message }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) log(`[log-watch] hub answered ${r.status} to a node alert`);
      return r.ok;
    } catch (e) {
      log(`[log-watch] could not reach the hub: ${e.message}`);
      return false;
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const node = process.argv[2] === 'b' ? 'b' : 'a';
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => {});
  process.on('uncaughtException', (e) => console.error(`[log-watch] ${e.message}`));
  process.stdout.on('error', () => {});
  const onLine = createWatcher({
    node,
    hubUrl: process.env.EVENLANE_HUB_URL,
    token: process.env.EVENLANE_OPS_TOKEN,
    log: (m) => console.error(m),
  });
  if (!process.env.EVENLANE_HUB_URL || !process.env.EVENLANE_OPS_TOKEN) console.error(`[log-watch] node ${node}: EVENLANE_HUB_URL or EVENLANE_OPS_TOKEN not set; errors are only logged`);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    process.stdout.write(`${line}\n`);
    onLine(line).catch(() => {});
  });
  rl.on('close', () => setTimeout(() => process.exit(0), 200));
}
