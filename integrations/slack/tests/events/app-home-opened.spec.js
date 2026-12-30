import assert from 'node:assert';
import { beforeEach, describe, it, mock } from 'node:test';
import { createStatus } from '../../alerts/status.js';
import { createAppHomeOpenedCallback, homeView } from '../../listeners/events/app-home-opened.js';

describe('home tab', () => {
  let client;
  let logger;
  let status;
  let callback;

  beforeEach(() => {
    client = { views: { publish: mock.fn() } };
    logger = { error: mock.fn() };
    status = createStatus();
    callback = createAppHomeOpenedCallback({ status, channel: 'C0BR2K08D55' });
  });

  it('publishes the status view to the user who opened the Home tab', async () => {
    status.setConnected(true);
    status.recordPosted('Evenlane: test alert');
    await callback({ client, event: { tab: 'home', user: 'U123' }, logger });
    assert.equal(client.views.publish.mock.callCount(), 1);
    const { user_id, view } = client.views.publish.mock.calls[0].arguments[0];
    assert.equal(user_id, 'U123');
    const text = JSON.stringify(view);
    assert.match(text, /<#C0BR2K08D55>/);
    assert.match(text, /connected/);
    assert.match(text, /Evenlane: test alert/);
  });

  it('ignores the Messages and About tabs', async () => {
    await callback({ client, event: { tab: 'messages', user: 'U123' }, logger });
    assert.equal(client.views.publish.mock.callCount(), 0);
  });

  it('logs a failed publish instead of throwing', async () => {
    const error = new Error('boom');
    client.views.publish = mock.fn(() => {
      throw error;
    });
    await callback({ client, event: { tab: 'home', user: 'U123' }, logger });
    assert.deepEqual(logger.error.mock.calls[0].arguments, [error]);
  });

  it('says when no alert has been posted and when the channel is missing', () => {
    const text = JSON.stringify(homeView(createStatus().snapshot(), undefined));
    assert.match(text, /none since the app started/);
    assert.match(text, /not set/);
    assert.match(text, /reconnecting/);
  });
});
