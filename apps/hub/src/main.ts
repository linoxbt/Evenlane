import { fiberPortFromEnv, LiveFiberPort } from "@evenlane/fiber-port";
import { buildApp } from "./app.ts";
import { makeAlert, type Alerter } from "./alerts.ts";
import { Store } from "./store.ts";
import { TokenConfigSchema, type TokenConfig } from "@evenlane/shared";
import { z } from "zod";

const env = process.env;
// Postgres when DATABASE_URL is set (several hub instances can share it), else one SQLite file.
// EVENLANE_MIGRATE_FROM_SQLITE=1 copies the old SQLite file (DATABASE_PATH) into an empty Postgres at boot.
const store = await Store.open({
  databaseUrl: env.DATABASE_URL?.trim() || undefined,
  databasePath: env.DATABASE_PATH ?? "./data/evenlane.sqlite",
  migrateFrom: env.EVENLANE_MIGRATE_FROM_SQLITE === "1" ? env.DATABASE_PATH ?? "./data/evenlane.sqlite" : undefined,
});
console.log(`[store] ${store.dialect === "pg" ? "Postgres (DATABASE_URL)" : "SQLite (DATABASE_PATH)"}`);
const paymentsFrozen = env.EVENLANE_PAYMENTS_FROZEN === "1";
// EVENLANE_AUTO_BIND=organizer (public live demo): each tab's organizer is paid on the payee node
// and every other member pays from the payer node, so nobody has to be bound by hand.
const autoBind = (env.EVENLANE_AUTO_BIND ?? "").trim().toLowerCase();
if (autoBind && autoBind !== "organizer") console.error(`[config] EVENLANE_AUTO_BIND=${JSON.stringify(autoBind)} is not supported; use "organizer" or leave it empty`);
const port = fiberPortFromEnv(env, {
  autoRole:
    autoBind === "organizer"
      ? async (memberId) => {
          const m = await store.member(memberId);
          if (!m) return undefined;
          return (await store.members(m.tripId))[0]?.id === memberId ? "payee" : "payer";
        }
      : undefined,
});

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

// A positive whole number of milliseconds from env, or the default (blank, 0 or invalid keep the default).
function msFromEnv(name: string, def: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return def;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 1000) return n;
  console.error(`[config] ${name}=${JSON.stringify(raw)} must be a whole number of milliseconds, at least 1000; using ${def}`);
  return def;
}

// A whole number from env, or the default. Blank or invalid keep the default; "0" turns it off.
function countFromEnv(name: string, def: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return def;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 0) return n;
  console.error(`[config] ${name}=${JSON.stringify(raw)} is not a whole number; using ${def}`);
  return def;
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

const network = env.EVENLANE_NETWORK || "testnet";

// EVENLANE_TOKENS: a JSON list of tokens (stablecoins) tabs may settle in besides CKB. Each must also
// be on the Fiber nodes' udt_whitelist, with a channel funded in it. A bad list is ignored, loudly.
function tokensFromEnv(raw: string | undefined): TokenConfig[] {
  if (!raw?.trim()) return [];
  try {
    const list = z.array(TokenConfigSchema).max(10).parse(JSON.parse(raw));
    const names = new Set(list.map((t) => t.name.toLowerCase()));
    if (names.size !== list.length || names.has("ckb")) throw new Error("token names must be unique and not CKB");
    return list;
  } catch (e) {
    console.error(`[config] EVENLANE_TOKENS is not a valid token list (${(e as Error).message.slice(0, 200)}); tabs settle in CKB only`);
    return [];
  }
}
const tokens = tokensFromEnv(env.EVENLANE_TOKENS);
if (tokens.length) console.log(`[config] tokens offered: ${tokens.map((t) => t.name).join(", ")}`);
const hubTabs = network !== "mainnet" && env.EVENLANE_HUB_TABS !== "0";
if (network === "mainnet" && env.EVENLANE_HUB_TABS === "1") console.error("[config] EVENLANE_HUB_TABS=1 is ignored on mainnet: hub-node tabs are custodial and stay off");

// Browser wallets: where they connect (node b over wss), where they read the chain, and a faucet on testnet.
function walletFromEnv() {
  const peerAddr = env.EVENLANE_WALLET_PEER_ADDR?.trim();
  const peerPubkey = env.EVENLANE_WALLET_PEER_PUBKEY?.trim();
  if (!peerAddr && !peerPubkey) return undefined;
  if (!peerAddr || !/^\/dns4\/[a-z0-9.-]+\/tcp\/\d+\/wss\/p2p\/\w+$/i.test(peerAddr) || !peerPubkey || !/^0[23][0-9a-f]{64}$/i.test(peerPubkey)) {
    console.error("[config] EVENLANE_WALLET_PEER_ADDR must be /dns4/<host>/tcp/<port>/wss/p2p/<peer id> and EVENLANE_WALLET_PEER_PUBKEY a node public key; browser wallets are off");
    return undefined;
  }
  const min = env.EVENLANE_WALLET_CHANNEL_MIN_MINOR?.trim() || "20000000000";
  const faucetOn = network === "testnet" && env.EVENLANE_WALLET_FAUCET !== "0";
  return {
    peerAddr,
    peerPubkey: peerPubkey.toLowerCase(),
    ckbRpcUrl: env.EVENLANE_WALLET_CKB_RPC?.trim() || "https://testnet.ckbapp.dev/",
    minChannelMinor: /^[0-9]+$/.test(min) ? min : "20000000000",
    faucetPerHour: countFromEnv("EVENLANE_WALLET_FAUCET_PER_HOUR", 30),
    faucet: faucetOn
      ? async (address: string) => {
          const r = await fetch("https://faucet-api.nervos.org/claim_events", {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({ claim_event: { address_hash: address, amount: "10000" } }),
            signal: AbortSignal.timeout(20_000),
          });
          return { ok: r.ok, status: r.status };
        }
      : undefined,
  };
}
const wallet = walletFromEnv();
if (wallet) console.log(`[config] browser wallets connect to ${wallet.peerAddr}${wallet.faucet ? " (faucet on)" : ""}`);

// Alerts are bound once the app (and its logger) exists.
let alertImpl: Alerter | null = null;
const opsToken = env.EVENLANE_OPS_TOKEN?.trim() || undefined;
const railwayToken = env.EVENLANE_RAILWAY_WEBHOOK_TOKEN?.trim() || undefined;
if (railwayToken && railwayToken.length < 32) console.error("[config] EVENLANE_RAILWAY_WEBHOOK_TOKEN must be at least 32 characters; the Railway webhook route is off");
if (opsToken && opsToken.length < 32) console.error("[config] EVENLANE_OPS_TOKEN must be at least 32 characters; operator routes are off");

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
  network,
  // Hub-node tabs are custodial (the hub holds both nodes), so they never run on mainnet.
  hubTabs,
  tokens,
  wallet,
  // Defaults keep a public demo from being drained: 500 CKB a day in all, 60 CKB a day per tab,
  // 20 payments an hour per client.
  dailyBudgetMinor: minorFromEnv("EVENLANE_DAILY_BUDGET_MINOR", 50_000_000_000n),
  tripDailyCapMinor: minorFromEnv("EVENLANE_TAB_DAILY_CAP_MINOR", 6_000_000_000n),
  payLimitPerHour: countFromEnv("PAY_LIMIT_PER_HOUR", 20),
  paymentsFrozen,
  maxPaymentMinor: port instanceof LiveFiberPort ? port.maxPaymentMinor : undefined,
  opsToken: opsToken && opsToken.length >= 32 ? opsToken : undefined,
  alert: (kind, info) => alertImpl?.(kind, info),
  alertTest: () => alertImpl!.test(),
  railwayWebhookToken: railwayToken && railwayToken.length >= 32 ? railwayToken : undefined,
});
alertImpl = makeAlert({
  webhookUrl: env.EVENLANE_ALERT_WEBHOOK_URL,
  webhookToken: env.EVENLANE_ALERT_WEBHOOK_TOKEN,
  slackBotToken: env.EVENLANE_ALERT_SLACK_BOT_TOKEN,
  slackChannel: env.EVENLANE_ALERT_SLACK_CHANNEL,
  log: app.log,
  hub: env.RAILWAY_PUBLIC_DOMAIN || undefined,
  memory: { claim: (k, at, windowMs) => store.claimAlert(k, at, windowMs) },
});
// Watchdog for the alert path itself: every 5 minutes, when the target is the Slack app.
setInterval(() => void alertImpl?.checkTarget().catch(() => undefined), 5 * 60_000).unref();

// Serve first, then talk to the nodes: a slow or restarting nodes service must not hold up the
// health check. The boot sweep and every later sweep run one at a time (the engine guards it).
const portNum = Number(env.PORT ?? env.HUB_PORT ?? 8787);
await app.listen({ port: portNum, host: env.HOST ?? (env.PORT ? "0.0.0.0" : "127.0.0.1") });
app.log.info(`Evenlane hub on :${portNum}, FIBER_MODE=${port.mode}${paymentsFrozen ? " (payments paused)" : ""}`);

// Background jobs (sweeper, rebalancer) run on one instance at a time: the one holding the leader lock.
// With SQLite there is only one instance, which always leads. Another instance takes over within a
// sweep interval of the leader going away.
let leading: boolean | null = null;
const lead = async (): Promise<boolean> => {
  const now = await store.isLeader().catch(() => false);
  if (now !== leading) app.log.info(now ? "leader: this instance runs the background jobs" : "follower: another instance runs the background jobs");
  leading = now;
  return now;
};
const sweep = async () => {
  if (!(await lead())) return;
  await app.payments.sweep().catch((e) => app.log.warn(e, "sweep failed"));
};
void (async () => {
  if (port instanceof LiveFiberPort) {
    try {
      await port.boot();
    } catch (e) {
      app.log.error(`[fiber] live mode: could not reach the demo nodes at boot: ${(e as Error).message}`);
    }
  }
  await sweep();
})();
const timer = setInterval(sweep, 10_000);
timer.unref();

// Move funds back to the paying node when it runs low (live nodes only; off with EVENLANE_REBALANCE=0).
// Paused with the payments switch, so balances hold still while an operator restores or checks the nodes.
let rebalanceTimer: NodeJS.Timeout | undefined;
if (port instanceof LiveFiberPort && env.EVENLANE_REBALANCE !== "0" && !paymentsFrozen) {
  let running = false;
  const reported = new Set<string>();
  // CKB first, then each token the hub offers: each currency's channel is balanced on its own.
  const currencies = [
    { name: "CKB", udt: null, unitMinor: 100_000_000n },
    ...tokens.map((t) => ({ name: t.name, udt: t.script, unitMinor: 10n ** BigInt(t.displayDecimals) })),
  ];
  const rebalance = async () => {
    if (running || !(await lead())) return;
    running = true;
    try {
      for (const c of currencies) {
        try {
          const r = await (port as LiveFiberPort).rebalance({
            network: (env.EVENLANE_NETWORK as "testnet" | "mainnet") ?? "testnet",
            udt: c.udt,
            unitMinor: c.unitMinor,
          });
          if (r.action !== "none" || !reported.has(c.name)) app.log.info({ ...r, currency: c.name }, "rebalance");
          reported.add(c.name);
          if (r.action === "failed") {
            alertImpl?.("rebalance_failed", { reason: `${c.name}: ${r.reason ?? "the node reported the move as failed"}`, amountMinor: r.amountMinor });
          }
        } catch (e) {
          app.log.warn({ err: e, currency: c.name }, "rebalance failed");
          alertImpl?.("rebalance_failed", { reason: `${c.name}: ${(e as Error).message}` });
        }
      }
    } finally {
      running = false;
    }
  };
  setTimeout(rebalance, 30_000).unref();
  rebalanceTimer = setInterval(rebalance, msFromEnv("EVENLANE_REBALANCE_EVERY_MS", 600_000));
}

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
      await store.close().catch(() => undefined);
      process.exit(0);
    }
  });
}
