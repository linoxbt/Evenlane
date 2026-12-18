import { fiberPortFromEnv, LiveFiberPort } from "@evenlane/fiber-port";
import { buildApp } from "./app.ts";
import { Store } from "./store.ts";

const env = process.env;
const store = new Store(env.DATABASE_PATH ?? "./data/evenlane.sqlite");
const port = fiberPortFromEnv(env);

if (port instanceof LiveFiberPort) {
  try {
    await port.boot();
  } catch (e) {
    console.error(`[fiber] live mode: could not reach the demo nodes at boot: ${(e as Error).message}`);
  }
}

// "0" turns rate limiting off on purpose; a blank or invalid value keeps the default.
function rateLimitFromEnv(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 300;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 0) return n;
  console.error(`[config] RATE_LIMIT_PER_MIN=${JSON.stringify(raw)} is not a whole number; using 300`);
  return 300;
}

// TRUST_PROXY is the number of proxy hops in front of the hub (Railway: 1). Never "trust everything".
function proxyHopsFromEnv(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 0;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 0 && n <= 5) return n;
  console.error(`[config] TRUST_PROXY=${JSON.stringify(raw)} must be the number of proxy hops (0-5); using 0`);
  return 0;
}

const app = buildApp({
  store,
  port,
  liveProofHash: env.EVENLANE_LIVE_PROOF_HASH || null,
  webDist: env.WEB_DIST ?? "./apps/web/dist",
  logger: true,
  trustProxy: proxyHopsFromEnv(env.TRUST_PROXY),
  clientIpHeader: env.CLIENT_IP_HEADER || undefined,
  rateLimitPerMin: rateLimitFromEnv(env.RATE_LIMIT_PER_MIN),
});

const sweep = () => app.payments.sweep().catch((e) => app.log.warn(e, "sweep failed"));
await sweep();
const timer = setInterval(sweep, 10_000);
timer.unref();

const portNum = Number(env.PORT ?? env.HUB_PORT ?? 8787);
await app.listen({ port: portNum, host: env.HOST ?? (env.PORT ? "0.0.0.0" : "127.0.0.1") });
app.log.info(`Evenlane hub on :${portNum}, FIBER_MODE=${port.mode}`);

// Clean shutdown on redeploy: stop taking requests, let in-flight payments reach the node, close the DB.
// Anything still pending is resolved by the sweeper on the next boot (its payment hash is stored).
let closing = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, async () => {
    if (closing) return;
    closing = true;
    app.log.info(`${sig}: shutting down`);
    clearInterval(timer);
    try {
      await app.close();
      await app.payments.drain(10_000);
    } finally {
      store.close();
      process.exit(0);
    }
  });
}
