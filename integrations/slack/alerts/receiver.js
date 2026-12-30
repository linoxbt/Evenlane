// Receives Evenlane hub alerts over Railway's private network and posts them to a Slack channel
// with the app's bot token. The hub sends `POST /alerts` with `Authorization: Bearer <ALERT_TOKEN>`
// and a JSON body whose `text` is the alert. `GET /health` answers for Railway's health check.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const MAX_BODY = 16 * 1024;
/** The shared alert token must be at least this long, or alerts are refused. */
export const MIN_TOKEN_LENGTH = 32;
const digest = (s) => createHash('sha256').update(s).digest();

/** True when the request carries the shared alert token. Compared in constant time. */
export function authorized(header, token) {
  const m = /^Bearer\s+(\S+)$/.exec(header ?? '');
  return Boolean(token && token.length >= MIN_TOKEN_LENGTH && m && timingSafeEqual(digest(m[1]), digest(token)));
}

/** Turns an alert body into a Slack message: the first line bold, the details after it. */
export function slackMessage(body) {
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (!text) return null;
  const [title, ...rest] = text.split('\n');
  const detail = rest.filter(Boolean).join('\n');
  return {
    text: text.slice(0, 3000),
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: `:rotating_light: *${title.slice(0, 280)}*` } },
      ...(detail ? [{ type: 'section', text: { type: 'mrkdwn', text: `\`\`\`${detail.slice(0, 2800)}\`\`\`` } }] : []),
    ],
  };
}

/**
 * @param {{ token?: string, channel?: string, post: (msg: object) => Promise<unknown>, status: ReturnType<typeof import('./status.js').createStatus>, logger: { info: Function, error: Function } }} opts
 */
export function createAlertServer({ token, channel, post, status, logger }) {
  const configured = Boolean(token && token.length >= MIN_TOKEN_LENGTH && channel);
  return createServer((req, res) => {
    const reply = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/health') {
      const ok = status.healthy();
      return reply(ok ? 200 : 503, {
        ok,
        slack: status.snapshot().connected ? 'connected' : 'disconnected',
        alerts: configured,
      });
    }
    if (req.method !== 'POST' || req.url !== '/alerts') return reply(404, { error: 'not found' });
    if (!configured) return reply(503, { error: 'alerts are not configured' });
    if (!authorized(req.headers.authorization, token)) return reply(401, { error: 'unauthorized' });

    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reply(413, { error: 'too large' });
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', async () => {
      if (res.headersSent) return;
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return reply(400, { error: 'invalid JSON' });
      }
      const msg = slackMessage(body);
      if (!msg) return reply(400, { error: 'text is required' });
      try {
        await post({ channel, ...msg });
        const title = msg.text.split('\n')[0];
        status.recordPosted(title);
        logger.info(`alert posted: ${title}`);
        reply(200, { ok: true });
      } catch (error) {
        status.recordFailed();
        logger.error('posting the alert to Slack failed', error);
        reply(502, { error: 'Slack refused the message' });
      }
    });
  });
}
