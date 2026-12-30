// What the app knows about itself: its Slack connection and the alerts it has posted. Shown on the
// app's Home tab and behind GET /health.

/** How long a dropped Slack connection may last before /health reports the app as down. */
export const RECONNECT_GRACE_MS = 2 * 60_000;

export function createStatus(now = () => Date.now()) {
  const s = {
    startedAt: now(),
    connected: false,
    everConnected: false,
    changedAt: now(),
    posted: 0,
    failed: 0,
    lastAlert: null,
  };
  return {
    setConnected(connected) {
      if (s.connected !== connected) {
        s.connected = connected;
        s.changedAt = now();
        if (connected) s.everConnected = true;
      }
    },
    recordPosted(title) {
      s.posted += 1;
      s.lastAlert = { title, at: now() };
    },
    recordFailed() {
      s.failed += 1;
    },
    /** Healthy while connected to Slack, or briefly reconnecting after having connected. */
    healthy() {
      if (s.connected) return true;
      return s.everConnected && now() - s.changedAt < RECONNECT_GRACE_MS;
    },
    snapshot() {
      return { ...s, lastAlert: s.lastAlert && { ...s.lastAlert } };
    },
  };
}
