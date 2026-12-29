// Operator alerts. Every alert is logged as "NEEDS OPERATOR"; when EVENLANE_ALERT_WEBHOOK_URL is set it
// is also POSTed there as JSON with both `text` (Slack) and `content` (Discord) fields, so a chat channel
// or any HTTP endpoint can receive it. Sending never throws and never blocks a payment.
import type { Alert, AlertKind } from "./payments.ts";

type Log = { warn: (o: unknown, msg?: string) => void };

const TITLES: Record<AlertKind, string> = {
  payment_stuck: "A payment has been unresolved for a long time",
  overpaid: "A payment paid more than was left on a share",
  late_success: "A payment recorded as not sent did complete",
  rebalance_failed: "Moving funds back to the paying node failed",
};

export function makeAlert(opts: { webhookUrl?: string; log: Log; hub?: string; repeatAfterMs?: number; fetchImpl?: typeof fetch }): Alert {
  const url = opts.webhookUrl?.trim() || null;
  if (url && !/^https:\/\//.test(url)) opts.log.warn({ url: url.replace(/\?.*/, "") }, "EVENLANE_ALERT_WEBHOOK_URL must be https; alerts are logged only");
  const target = url && /^https:\/\//.test(url) ? url : null;
  const repeatAfterMs = opts.repeatAfterMs ?? 60 * 60_000;
  const last = new Map<string, number>();
  const send = opts.fetchImpl ?? fetch;

  return (kind, info) => {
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
    const text = `Evenlane${opts.hub ? ` (${opts.hub})` : ""}: ${TITLES[kind]}\n${detail}`;
    send(target, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, content: text.slice(0, 1900), kind, at: new Date().toISOString(), ...info }),
      signal: AbortSignal.timeout(5000),
    })
      .then((r) => {
        if (!r.ok) opts.log.warn({ status: r.status }, "alert webhook answered with an error");
      })
      .catch((e) => opts.log.warn({ err: (e as Error).message }, "alert webhook unreachable"));
  };
}
