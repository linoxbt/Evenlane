import { fiberPortFromEnv, LiveFiberPort } from "@evenlane/fiber-port";
import { buildApp, sweepPending } from "./app.ts";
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

const app = buildApp({
  store,
  port,
  liveProofHash: env.EVENLANE_LIVE_PROOF_HASH || null,
  webDist: env.WEB_DIST ?? "./apps/web/dist",
  logger: true,
});

const sweep = () => sweepPending(store, port).catch((e) => app.log.warn(e));
await sweep();
setInterval(sweep, 10_000).unref();

const portNum = Number(env.PORT ?? env.HUB_PORT ?? 8787);
await app.listen({ port: portNum, host: env.HOST ?? (env.PORT ? "0.0.0.0" : "127.0.0.1") });
app.log.info(`Evenlane hub on :${portNum}, FIBER_MODE=${port.mode}`);
