import { fiberPortFromEnv, LiveFiberPort } from "@evenlane/fiber-port";
import { buildApp } from "./app.ts";
import { Store } from "./store.ts";

const env = process.env;
const store = new Store(env.DATABASE_PATH ?? "./data/evenlane.sqlite");
// EVENLANE_AUTO_BIND=organizer (public live demo): each tab's organizer is paid on the payee node
// and every other member pays from the payer node, so nobody has to be bound by hand.
const autoBind = (env.EVENLANE_AUTO_BIND ?? "").trim().toLowerCase();
if (autoBind && autoBind !== "organizer") console.error(`[config] EVENLANE_AUTO_BIND=${JSON.stringify(autoBind)} is not supported; use "organizer" or leave it empty`);
const port = fiberPortFromEnv(env, {
  autoRole:
    autoBind === "organizer"
      ? (memberId) => {
          const m = store.member(memberId);
          if (!m) return undefined;
          return store.members(m.tripId)[0]?.id === memberId ? "payee" : "payer";
        }
      : undefined,
});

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

// Whole shannons from env, or a default. Blank keeps the default; "0" turns the cap off.
function minorFromEnv(name: string, def: bigint): bigint | undefined {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return def;
  if (!/^[0-9]+$/.test(raw.trim())) {
    console.error(`[config] ${name} must be a whole number of shannons; using ${def}`);
    return def;
  }
  const v = BigInt(raw.trim());
  return v === 0n ? undefined : v;
}

const app = buildApp({
  store,
  port,
  corsOrigins: (env.CORS_ORIGINS ?? "").split(","),
  webDist: env.WEB_DIST ?? "./apps/web/dist",
  logger: true,
  trustProxy: proxyHopsFromEnv(env.TRUST_PROXY),
  clientIpHeader: env.CLIENT_IP_HEADER || undefined,
  rateLimitPerMin: rateLimitFromEnv(env.RATE_LIMIT_PER_MIN),
  // In organizer mode (the hosted demo) guests share one node, so every debt must involve the organizer.
  settlement: autoBind === "organizer" ? "organizer" : "any",
  network: env.EVENLANE_NETWORK || "testnet",
  // Defaults keep a public demo from being drained: 500 CKB a day in all, 60 CKB a day per tab,
  // 20 payments an hour per client.
  dailyBudgetMinor: minorFromEnv("EVENLANE_DAILY_BUDGET_MINOR", 50_000_000_000n),
  tripDailyCapMinor: minorFromEnv("EVENLANE_TAB_DAILY_CAP_MINOR", 6_000_000_000n),
  payLimitPerHour: Number(env.PAY_LIMIT_PER_HOUR ?? 20) || 0,
  paymentsFrozen: env.EVENLANE_PAYMENTS_FROZEN === "1",
});

const sweep = () => app.payments.sweep().catch((e) => app.log.warn(e, "sweep failed"));
await sweep();
const timer = setInterval(sweep, 10_000);
// Move funds back to the paying node when it runs low (live nodes only; off with EVENLANE_REBALANCE=0).
let rebalanceTimer: NodeJS.Timeout | undefined;
if (port instanceof LiveFiberPort && env.EVENLANE_REBALANCE !== "0") {
  let running = false;
  let first = true;
  const rebalance = async () => {
    if (running) return;
    running = true;
    try {
      const r = await (port as LiveFiberPort).rebalance({ network: (env.EVENLANE_NETWORK as "testnet" | "mainnet") ?? "testnet" });
      if (r.action !== "none" || first) app.log.info(r, "rebalance");
      first = false;
    } catch (e) {
      app.log.warn(e, "rebalance failed");
    } finally {
      running = false;
    }
  };
  setTimeout(rebalance, 30_000);
  rebalanceTimer = setInterval(rebalance, Number(env.EVENLANE_REBALANCE_EVERY_MS ?? 600_000));
}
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
    if (rebalanceTimer) clearInterval(rebalanceTimer);
    try {
      await app.close();
      await app.payments.drain(10_000);
    } finally {
      store.close();
      process.exit(0);
    }
  });
}
