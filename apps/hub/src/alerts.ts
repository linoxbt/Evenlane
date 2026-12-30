// Operator alerts. Every alert is logged as "NEEDS OPERATOR"; when EVENLANE_ALERT_WEBHOOK_URL is set it
// is also POSTed there. A Slack incoming webhook gets Slack's `text`, a Discord webhook gets Discord's
// `content`, and any other endpoint gets the full JSON (with both), plus `Authorization: Bearer` when
// EVENLANE_ALERT_WEBHOOK_TOKEN is set. URLs must be https, except a service on Railway's private
// network (`http://<service>.railway.internal`), such as the Evenlane Slack app in integrations/slack.
// Sending never throws and never blocks a payment.
import type { Alert, AlertKind } from "./payments.ts";

type Log = { warn: (o: unknown, msg?: string) => void };

const TITLES: Record<AlertKind, string> = {
  payment_stuck: "A payment has been unresolved for a long time",
  overpaid: "A payment paid more than was left on a share",
  late_success: "A payment recorded as not sent did complete",
  rebalance_failed: "Moving funds back to the paying node failed",
};

export type AlertTestResult = { configured: boolean; delivered: boolean; status?: number; error?: string };
export type Alerter = Alert & { test: () => Promise<AlertTestResult> };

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

export function makeAlert(opts: { webhookUrl?: string; webhookToken?: string; log: Log; hub?: string; repeatAfterMs?: number; fetchImpl?: typeof fetch }): Alerter {
  const url = opts.webhookUrl?.trim() || null;
  if (url && !allowedAlertUrl(url)) opts.log.warn({ url: url.replace(/\?.*/, "") }, "EVENLANE_ALERT_WEBHOOK_URL must be https (or http to *.railway.internal); alerts are logged only");
  const bearer = opts.webhookToken?.trim() || null;
  const target = targetOf(url);
  const repeatAfterMs = opts.repeatAfterMs ?? 60 * 60_000;
  const last = new Map<string, number>();
  const send = opts.fetchImpl ?? fetch;
  const prefix = `Evenlane${opts.hub ? ` (${opts.hub})` : ""}`;

  const post = (text: string, extra: Record<string, unknown>) =>
    send(target!.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(bearer && target!.kind === "generic" ? { authorization: `Bearer ${bearer}` } : {}) },
      body: alertBody(target!.kind, text, extra),
      signal: AbortSignal.timeout(5000),
    });

  const alert: Alert = (kind, info) => {
    // The same alert about the same thing goes out at most once an hour.
    const key = `${kind}:${String(info.paymentId ?? info.reason ?? "")}`;
    const t = last.get(key);
    if (t && Date.now() - t < repeatAfterMs) return;
    last.set(key, Date.now());
    if (last.size > 1000) for (const [k, v] of last) if (Date.now() - v > repeatAfterMs) last.delete(k);

    opts.log.warn({ alert: kind, ...info }, `NEEDS OPERATOR: ${TITLES[kind]}`);
    if (!target) return;
    const detail = Object.entries(info)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => `${k}: ${String(v)}`)
      .join("\n");
    post(`${prefix}: ${TITLES[kind]}\n${detail}`, { kind, at: new Date().toISOString(), ...info })
      .then((r) => {
        if (!r.ok) opts.log.warn({ status: r.status }, "alert webhook answered with an error");
      })
      .catch((e) => opts.log.warn({ err: (e as Error).message }, "alert webhook unreachable"));
  };

  /** Sends one test message and reports whether the channel took it. */
  const test = async (): Promise<AlertTestResult> => {
    if (!target) return { configured: false, delivered: false };
    try {
      const r = await post(`${prefix}: test alert. Stuck payments, overpayments, late successes and failed rebalances will appear here.`, {
        kind: "test",
        at: new Date().toISOString(),
      });
      return { configured: true, delivered: r.ok, status: r.status };
    } catch (e) {
      return { configured: true, delivered: false, error: (e as Error).message };
    }
  };

  return Object.assign(alert, { test });
}
