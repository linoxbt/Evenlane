import assert from 'node:assert';
import { describe, it } from 'node:test';
import { createStatus, RECONNECT_GRACE_MS } from '../alerts/status.js';

describe('status', () => {
  it('is unhealthy before the first Slack connection', () => {
    assert.equal(createStatus().healthy(), false);
  });

  it('stays healthy during a short reconnect, then reports the outage', () => {
    let t = 1_000;
    const status = createStatus(() => t);
    status.setConnected(true);
    assert.equal(status.healthy(), true);
    t += 1_000;
    status.setConnected(false);
    t += RECONNECT_GRACE_MS - 1;
    assert.equal(status.healthy(), true);
    t += 2;
    assert.equal(status.healthy(), false);
    status.setConnected(true);
    assert.equal(status.healthy(), true);
  });

  it('counts posted and refused alerts and keeps the last one', () => {
    let t = 5;
    const status = createStatus(() => t);
    status.recordPosted('first');
    t = 9;
    status.recordPosted('second');
    status.recordFailed();
    const s = status.snapshot();
    assert.equal(s.posted, 2);
    assert.equal(s.failed, 1);
    assert.deepEqual(s.lastAlert, { title: 'second', at: 9 });
  });
});
