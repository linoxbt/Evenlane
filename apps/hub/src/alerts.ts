// Operator alerts. Every alert is logged as "NEEDS OPERATOR"; when EVENLANE_ALERT_WEBHOOK_URL is set it
// is also POSTed there. A Slack incoming webhook gets Slack's `text`, a Discord webhook gets Discord's
// `content`, and any other endpoint gets the full JSON (with both), plus `Authorization: Bearer` when
// EVENLANE_ALERT_WEBHOOK_TOKEN is set. URLs must be https, except a service on Railway's private
// network (`http://<service>.railway.internal`), such as the Evenlane Slack app in integrations/slack.
//
// Delivery is retried with growing delays. With EVENLANE_ALERT_SLACK_BOT_TOKEN and
// EVENLANE_ALERT_SLACK_CHANNEL the hub also posts straight to Slack when the main target is down, and
// a watchdog reports when the Slack app itself stops answering. Sending never throws and never blocks
// a payment.
import type { Alert, AlertKind } from "./payments.ts";

type Log = { warn: (o: unknown, msg?: string) => void; error?: (o: unknown, msg?: string) => void };

const TITLES: Record<AlertKind, string> = {
  payment_stuck: "A payment has been unresolved for a long time",
  overpaid: "A payment paid more than was left on a share",
  late_success: "A payment recorded as not sent did complete",
  rebalance_failed: "Moving funds back to the paying node failed",
  node_error: "A Fiber node reported an error",
  deploy_failed: "A Railway deployment failed or crashed",
  alerts_down: "The Slack alerts app is not answering",
};

/** A shared token shorter than this is refused: alerts to that target are only logged. */
export const MIN_ALERT_TOKEN_LENGTH = 32;
/** Delays between delivery attempts: about 45 minutes of retries in all. */
export const DEFAULT_RETRY_DELAYS_MS = [5_000, 30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000];

export type AlertTestResult = { configured: boolean; delivered: boolean; via?: "primary" | "fallback"; status?: number; error?: string };
export type Alerter = Alert & {
  test: () => Promise<AlertTestResult>;
  /** One watchdog check of the main target's /health (Railway private network only). */
  checkTarget: () => Promise<boolean | null>;
};
/** Where "already sent" times are kept, so the hourly limit survives a restart. */
/**
 * Where alerts remember when they last went out. `claim` records "sent at `at`" and returns true only if
 * the alert was not sent in the last `windowMs`, in one step, so two instances never both send it.
 */
export type AlertMemory = { claim(key: string, at: number, windowMs: number): boolean | Promise<boolean> };

type Target = { url: string; kind: "slack" | "discord" | "generic" };

/** https anywhere, or plain http only to a service on Railway's private network. */
export function allowedAlertUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || (u.protocol === "http:" && u.hostname.endsWith(".railway.internal"));
  } catch {
    return false;
  }
}

function targetOf(url: string | null): Target | null {
  if (!url || !allowedAlertUrl(url)) return null;
  const host = new URL(url).hostname;
  if (host === "hooks.slack.com") return { url, kind: "slack" };
  if (host === "discord.com" || host === "discordapp.com") return { url, kind: "discord" };
  return { url, kind: "generic" };
}

/** The body for one target: each chat service gets only the fields it understands. */
export function alertBody(kind: Target["kind"], text: string, extra: Record<string, unknown>): string {
  if (kind === "slack") return JSON.stringify({ text });
  if (kind === "discord") return JSON.stringify({ content: text.slice(0, 1900) });
  return JSON.stringify({ text, content: text.slice(0, 1900), ...extra });
}

function memoryMap(): AlertMemory {
  const m = new Map<string, number>();
  return {
    claim: (k, at, windowMs) => {
      const t = m.get(k);
      if (t !== undefined && at - t < windowMs) return false;
      m.set(k, at);
      if (m.size > 1000) for (const [key, v] of m) if (at - v > 24 * 60 * 60_000) m.delete(key);
      return true;
    },
  };
}

export function makeAlert(opts: {
  webhookUrl?: string;
  webhookToken?: string;
  slackBotToken?: string;
  slackChannel?: string;
  slackApi?: string;
  log: Log;
  hub?: string;
  repeatAfterMs?: number;
  retryDelaysMs?: number[];
  memory?: AlertMemory;
  fetchImpl?: typeof fetch;
}): Alerter {
  const logError = (o: unknown, msg: string) => (opts.log.error ? opts.log.error(o, msg) : opts.log.warn(o, msg));
  const url = opts.webhookUrl?.trim() || null;
  if (url && !allowedAlertUrl(url)) logError({ url: url.replace(/\?.*/, "") }, "EVENLANE_ALERT_WEBHOOK_URL must be https (or http to *.railway.internal); alerts are logged only");
  const bearer = opts.webhookToken?.trim() || null;
  let target = targetOf(url);
  if (target?.kind === "generic" && bearer && bearer.length < MIN_ALERT_TOKEN_LENGTH) {
    logError({}, `EVENLANE_ALERT_WEBHOOK_TOKEN must be at least ${MIN_ALERT_TOKEN_LENGTH} characters; alerts to the webhook are off`);
    target = null;
  }
  const botToken = opts.slackBotToken?.trim() || null;
  const fallbackChannel = opts.slackChannel?.trim() || null;
  const fallback = botToken && fallbackChannel ? { botToken, channel: fallbackChannel } : null;
  const slackApi = opts.slackApi ?? "https://slack.com/api";
  const repeatAfterMs = opts.repeatAfterMs ?? 60 * 60_000;
  const retryDelays = opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const memory = opts.memory ?? memoryMap();
  const send = opts.fetchImpl ?? fetch;
  const prefix = `Evenlane${opts.hub ? ` (${opts.hub})` : ""}`;

  /** The main target: a webhook or the Slack app. Resolves with the HTTP status; throws when unreachable. */
  const postPrimary = async (text: string, extra: Record<string, unknown>): Promise<number> => {
    const r = await send(target!.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(bearer && target!.kind === "generic" ? { authorization: `Bearer ${bearer}` } : {}) },
      body: alertBody(target!.kind, text, extra),
      signal: AbortSignal.timeout(5000),
    });
    return r.status;
  };

  /** Straight to Slack's chat.postMessage with the bot token, when the main target cannot take it. */
  const postFallback = async (text: string): Promise<boolean> => {
    const r = await send(`${slackApi}/chat.postMessage`, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8", authorization: `Bearer ${fallback!.botToken}` },
      body: JSON.stringify({ channel: fallback!.channel, text: text.slice(0, 3000) }),
      signal: AbortSignal.timeout(5000),
    });
    const j = (await r.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    if (!j?.ok) throw new Error(`Slack refused the post: ${j?.error ?? r.status}`);
    return true;
  };

  /** One attempt: the main target first, then the direct Slack post. */
  const attempt = async (text: string, extra: Record<string, unknown>, primary = true): Promise<{ via: "primary" | "fallback"; status?: number } | { error: string; status?: number }> => {
    let status: number | undefined;
    let error = "no alert target";
    if (target && primary) {
      try {
        status = await postPrimary(text, extra);
        if (status >= 200 && status < 300) return { via: "primary", status };
        error = `the alert target answered ${status}`;
      } catch (e) {
        error = (e as Error).message;
      }
    }
    if (fallback) {
      try {
        await postFallback(text);
        return { via: "fallback", status };
      } catch (e) {
        error = `${error}; ${(e as Error).message}`;
      }
    }
    return { error, status };
  };

  /** Delivers in the background, retrying with growing delays until it gets through or runs out. */
  const deliver = (text: string, extra: Record<string, unknown>, primary = true, n = 0): void => {
    attempt(text, extra, primary).then((r) => {
      if ("via" in r) {
        if (r.via === "fallback" && primary) opts.log.warn({}, "alert sent straight to Slack: the main alert target did not take it");
        return;
      }
      const delay = retryDelays[n];
      if (delay === undefined) {
        logError({ err: r.error, attempts: n + 1 }, "alert NOT delivered; giving up (it is in this log)");
        return;
      }
      opts.log.warn({ err: r.error, retryInMs: delay }, "alert not delivered; will retry");
      setTimeout(() => deliver(text, extra, primary, n + 1), delay).unref?.();
    });
  };

  const textOf = (kind: AlertKind, info: Record<string, unknown>) => {
    const detail = Object.entries(info)
      .filter(([k, v]) => k !== "key" && v !== undefined && v !== null && v !== "")
      .map(([k, v]) => `${k}: ${String(v)}`)
      .join("\n");
    return `${prefix}: ${TITLES[kind]}${detail ? `\n${detail}` : ""}`;
  };

  const recent = new Map<string, number>();
  const alert: Alert = (kind, info) => {
    if (recent.size > 1000) for (const [k, v] of recent) if (Date.now() - v > repeatAfterMs) recent.delete(k);
    // The same alert about the same thing goes out at most once an hour, across restarts.
    const key = `${kind}:${String(info.paymentId ?? info.key ?? info.reason ?? "")}`;
    // This process's own record first (no wait), then the database's, which other instances share.
    const local = recent.get(key);
    if (local && Date.now() - local < repeatAfterMs) return;
    recent.set(key, Date.now());
    void (async () => {
      if (!(await memory.claim(key, Date.now(), repeatAfterMs))) return;
      opts.log.warn({ alert: kind, ...info }, `NEEDS OPERATOR: ${TITLES[kind]}`);
      if (!target && !fallback) return;
      // When the Slack app itself is down, only the direct post can carry the news.
      deliver(textOf(kind, info), { kind, at: new Date().toISOString(), ...info }, kind !== "alerts_down");
    })().catch((e) => opts.log.warn(e, "alert bookkeeping failed"));
  };

  /** Sends one test message and reports whether, and how, it got through. */
  const test = async (): Promise<AlertTestResult> => {
    if (!target && !fallback) return { configured: false, delivered: false };
    const r = await attempt(`${prefix}: test alert. Stuck payments, overpayments, late successes, failed rebalances, node errors and failed deploys will appear here.`, {
      kind: "test",
      at: new Date().toISOString(),
    });
    return "via" in r ? { configured: true, delivered: true, via: r.via, status: r.status } : { configured: true, delivered: false, status: r.status, error: r.error };
  };

  // Watchdog: two failed health checks in a row raise "alerts_down" (sent straight to Slack).
  let misses = 0;
  const checkTarget = async (): Promise<boolean | null> => {
    if (target?.kind !== "generic" || !new URL(target.url).hostname.endsWith(".railway.internal")) return null;
    let ok = false;
    try {
      const r = await send(new URL("/health", target.url), { signal: AbortSignal.timeout(5000) });
      ok = r.ok;
    } catch {
      ok = false;
    }
    misses = ok ? 0 : misses + 1;
    if (misses === 2) alert("alerts_down", { key: "health", target: new URL(target.url).host, detail: "two health checks in a row failed; alerts go straight to Slack until it is back" });
    return ok;
  };

  return Object.assign(alert, { test, checkTarget });
}
