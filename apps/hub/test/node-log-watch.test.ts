// The fnn log watcher: ERROR lines become hub alerts, at most once an hour per module.
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain ESM script without type declarations
import { parseErrorLine, createWatcher } from "../../../scripts/node-log-watch.mjs";

const WATCHTOWER =
  "  \u001b[2m2026-12-29T01:30:30.282206Z\u001b[0m \u001b[31mERROR\u001b[0m \u001b[1;31mfnn::watchtower::actor\u001b[0m\u001b[31m: \u001b[31mFailed to get transactions: http error: `error decoding response body`\u001b[0m";

test("parses fnn's coloured ERROR lines and ignores the rest", () => {
  assert.deepEqual(parseErrorLine(WATCHTOWER), {
    module: "fnn::watchtower::actor",
    message: "Failed to get transactions: http error: `error decoding response body`",
  });
  assert.equal(parseErrorLine("2026-12-29T01:30:30Z  INFO fnn::fiber::network: connected"), null);
  assert.equal(parseErrorLine("[supervise] rpc ready http://127.0.0.1:8227"), null);
});

test("sends one alert per module per hour, with the ops token", async () => {
  let t = 0;
  const sent: { url: string; auth: string; body: any }[] = [];
  const send = (async (u: URL, init: any) => {
    sent.push({ url: String(u), auth: init.headers.authorization, body: JSON.parse(init.body) });
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  const onLine = createWatcher({ node: "a", hubUrl: "https://hub.example", token: "o".repeat(40), send, now: () => t });
  assert.equal(await onLine(WATCHTOWER), true);
  assert.equal(await onLine(WATCHTOWER), false);
  t += 60 * 60_000;
  assert.equal(await onLine(WATCHTOWER), true);
  assert.equal(await onLine("INFO fine"), false);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].url, "https://hub.example/api/ops/node-alert");
  assert.equal(sent[0].auth, `Bearer ${"o".repeat(40)}`);
  assert.deepEqual(sent[0].body, { node: "a", module: "fnn::watchtower::actor", message: "Failed to get transactions: http error: `error decoding response body`" });
});

test("never throws: an unreachable hub or a missing token only skips the alert", async () => {
  const down = createWatcher({ node: "b", hubUrl: "https://hub.example", token: "o".repeat(40), send: (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch });
  assert.equal(await down(WATCHTOWER), false);
  const off = createWatcher({ node: "b", hubUrl: "https://hub.example", token: "short" });
  assert.equal(await off(WATCHTOWER), false);
});
