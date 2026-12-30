// Browser wallets: what the hub tells them, and the testnet faucet it calls on their behalf.
import { testStore } from "./test-store.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeFiberPort } from "../../../packages/fiber-port/test/fake-port.ts";
import { buildApp, type AppOptions } from "../src/app.ts";

const PEER = "/dns4/fiber-nodes-production.up.railway.app/tcp/443/wss/p2p/QmSTRp5Bap8tVrrxJ4SdyeUkWVtzwDSAkZxofZBZkvTGZt";
const PUBKEY = "02" + "ab".repeat(32);
const ADDR = "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqvp2u7tt643kpsntd60x92304jef5as78gap2vlf";
const ADDR2 = "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqgn2th9cxg73u30uyyss92lmd0gr5p5geclmh5aa";

function setup(wallet: Partial<NonNullable<AppOptions["wallet"]>> | null, extra: Partial<AppOptions> = {}) {
  const claims: string[] = [];
  const app = buildApp({
    store: testStore(),
    port: new FakeFiberPort(),
    pollMs: 1,
    pollTimeoutMs: 50,
    clientIpHeader: "x-real-ip",
    wallet:
      wallet === null
        ? undefined
        : {
            peerAddr: PEER,
            peerPubkey: PUBKEY,
            ckbRpcUrl: "https://testnet.ckbapp.dev/",
            minChannelMinor: "20000000000",
            faucet: async (address) => {
              claims.push(address);
              return { ok: true, status: 200 };
            },
            ...wallet,
          },
    ...extra,
  });
  const call = async (method: string, url: string, body?: unknown, ip = "203.0.113.7") => {
    const res = await app.inject({ method: method as any, url, payload: body as any, headers: { "x-real-ip": ip } });
    return { status: res.statusCode, body: res.json() as any };
  };
  return { call, claims };
}

test("health tells a browser wallet which node to open a channel to, and whether a faucet is on", async () => {
  const s = setup({});
  const h = (await s.call("GET", "/api/health")).body;
  assert.deepEqual(h.wallet, { peerAddr: PEER, peerPubkey: PUBKEY, ckbRpcUrl: "https://testnet.ckbapp.dev/", minChannelMinor: "20000000000", faucet: true });
  const off = setup(null);
  assert.equal((await off.call("GET", "/api/health")).body.wallet, null);
  const noFaucet = setup({ faucet: undefined });
  assert.equal((await noFaucet.call("GET", "/api/health")).body.wallet.faucet, false);
  assert.equal((await noFaucet.call("POST", "/api/wallet/faucet", { address: ADDR })).status, 404);
});

test("the faucet takes only testnet addresses, once a day per connection and per address", async () => {
  const s = setup({});
  for (const bad of ["ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqvp2u7tt643kpsntd60x92304jef5as78gap2vlf", "hello", "ckt1short"]) {
    const r = await s.call("POST", "/api/wallet/faucet", { address: bad });
    assert.equal(r.status, 400, bad);
  }
  assert.equal(s.claims.length, 0, "a bad address never reaches the faucet");
  assert.equal((await s.call("POST", "/api/wallet/faucet", { address: ADDR })).status, 202);
  assert.deepEqual(s.claims, [ADDR]);
  // Same connection, another address: refused.
  const again = await s.call("POST", "/api/wallet/faucet", { address: ADDR2 });
  assert.equal(again.status, 429);
  assert.equal(again.body.error, "FAUCET_LIMIT");
  // Another connection, the same address: refused too.
  assert.equal((await s.call("POST", "/api/wallet/faucet", { address: ADDR }, "198.51.100.9")).status, 429);
  // Another connection, another address: fine.
  assert.equal((await s.call("POST", "/api/wallet/faucet", { address: ADDR2 }, "198.51.100.9")).status, 202);
  assert.equal(s.claims.length, 2);
});

test("the faucet has a cap per hour across the hub, says when the faucet refuses, and is off on mainnet", async () => {
  const capped = setup({ faucetPerHour: 1 });
  assert.equal((await capped.call("POST", "/api/wallet/faucet", { address: ADDR }, "192.0.2.1")).status, 202);
  const busy = await capped.call("POST", "/api/wallet/faucet", { address: ADDR2 }, "192.0.2.2");
  assert.equal(busy.status, 429);
  assert.equal(busy.body.error, "FAUCET_BUSY");

  // A claim the faucet turns down is given back, so the person can try again.
  let up = false;
  const refused = setup({ faucet: async () => (up ? { ok: true, status: 200 } : { ok: false, status: 422 }) });
  const r = await refused.call("POST", "/api/wallet/faucet", { address: ADDR });
  assert.equal(r.status, 502);
  assert.equal(r.body.error, "FAUCET_FAILED");
  up = true;
  assert.equal((await refused.call("POST", "/api/wallet/faucet", { address: ADDR })).status, 202);

  const main = setup({}, { network: "mainnet", hubTabs: false });
  assert.equal((await main.call("POST", "/api/wallet/faucet", { address: ADDR })).status, 404);
  assert.equal(main.claims.length, 0);
});
