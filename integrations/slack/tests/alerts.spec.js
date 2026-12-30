import assert from 'node:assert';
import { after, describe, it } from 'node:test';
import { authorized, createAlertServer, slackMessage } from '../alerts/receiver.js';
import { createStatus } from '../alerts/status.js';

describe('alert receiver', () => {
  const posted = [];
  let fail = false;
  const status = createStatus();
  status.setConnected(true);
  const server = createAlertServer({
    token: 't'.repeat(40),
    channel: 'C123',
    post: async (msg) => {
      if (fail) throw new Error('channel_not_found');
      posted.push(msg);
    },
    status,
    logger: { info: () => {}, error: () => {} },
  });
  const ready = new Promise((r) => server.listen(0, '127.0.0.1', r));
  after(() => server.close());
  const call = async (path, { method = 'POST', auth, body } = {}) => {
    await ready;
    const { port } = server.address();
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
      body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body ?? {})) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };

  it('checks the bearer token in constant time', () => {
    assert.equal(authorized(`Bearer ${'t'.repeat(40)}`, 't'.repeat(40)), true);
    assert.equal(authorized('Bearer nope', 't'.repeat(40)), false);
    assert.equal(authorized(undefined, 't'.repeat(40)), false);
    assert.equal(authorized('Bearer x', ''), false);
    // A short shared token is never accepted, even when it matches.
    assert.equal(authorized('Bearer short-token', 'short-token'), false);
  });

  it('formats an alert with a bold title and the details below', () => {
    const msg = slackMessage({ text: 'Evenlane: A payment is stuck\npaymentId: p1\nminutes: 31' });
    assert.equal(msg.blocks.length, 2);
    assert.match(msg.blocks[0].text.text, /\*Evenlane: A payment is stuck\*/);
    assert.match(msg.blocks[1].text.text, /paymentId: p1/);
    assert.equal(slackMessage({ text: '  ' }), null);
  });

  it('posts an authorized alert to the channel', async () => {
    const r = await call('/alerts', { auth: `Bearer ${'t'.repeat(40)}`, body: { text: 'Evenlane: test alert' } });
    assert.deepEqual(r, { status: 200, body: { ok: true } });
    assert.equal(posted.at(-1).channel, 'C123');
    assert.match(posted.at(-1).text, /test alert/);
    assert.equal(status.snapshot().posted, 1);
    assert.equal(status.snapshot().lastAlert.title, 'Evenlane: test alert');
  });

  it('refuses a missing or wrong token, bad JSON and an empty alert', async () => {
    const before = posted.length;
    assert.equal((await call('/alerts', { body: { text: 'x' } })).status, 401);
    assert.equal((await call('/alerts', { auth: 'Bearer wrong', body: { text: 'x' } })).status, 401);
    assert.equal((await call('/alerts', { auth: `Bearer ${'t'.repeat(40)}`, body: 'not json' })).status, 400);
    assert.equal((await call('/alerts', { auth: `Bearer ${'t'.repeat(40)}`, body: { text: '' } })).status, 400);
    assert.equal(posted.length, before);
  });

  it('reports a Slack failure as 502 and answers health checks', async () => {
    fail = true;
    assert.equal((await call('/alerts', { auth: `Bearer ${'t'.repeat(40)}`, body: { text: 'x' } })).status, 502);
    fail = false;
    assert.equal(status.snapshot().failed, 1);
    assert.deepEqual(await call('/health', { method: 'GET' }), {
      status: 200,
      body: { ok: true, slack: 'connected', alerts: true },
    });
    assert.equal((await call('/nope', { method: 'GET' })).status, 404);
  });
});

describe('alert receiver without a usable token', () => {
  it('refuses alerts when ALERT_TOKEN is shorter than 32 characters', async () => {
    const status = createStatus();
    status.setConnected(true);
    const server = createAlertServer({
      token: 'short',
      channel: 'C1',
      post: async () => assert.fail('must not post'),
      status,
      logger: { info: () => {}, error: () => {} },
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    const r = await fetch(`http://127.0.0.1:${port}/alerts`, {
      method: 'POST',
      headers: { authorization: 'Bearer short', 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'x' }),
    });
    assert.equal(r.status, 503);
    const h = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(h.alerts, false);
    server.close();
  });
});
