import { App, LogLevel } from '@slack/bolt';
import { config } from 'dotenv';
import { createAlertServer, MIN_TOKEN_LENGTH } from './alerts/receiver.js';
import { createStatus } from './alerts/status.js';
import { registerListeners } from './listeners/index.js';

config({ quiet: true });

const missing = ['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN'].filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`Set ${missing.join(' and ')} (from the app's settings at api.slack.com/apps).`);
  process.exit(1);
}

const alertToken = process.env.ALERT_TOKEN?.trim();
const alertChannel = process.env.ALERT_CHANNEL?.trim();
const status = createStatus();

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  socketMode: true,
  appToken: process.env.SLACK_APP_TOKEN,
  logLevel: process.env.SLACK_LOG_LEVEL === 'debug' ? LogLevel.DEBUG : LogLevel.INFO,
  clientOptions: {
    slackApiUrl: process.env.SLACK_API_URL,
  },
});

registerListeners(app, { status, channel: alertChannel });

// Track the Socket Mode connection, so /health and the Home tab show whether Slack is reachable.
const socket = app.receiver?.client;
if (socket?.on) {
  socket.on('connected', () => status.setConnected(true));
  socket.on('disconnected', () => status.setConnected(false));
  socket.on('reconnecting', () => status.setConnected(false));
}

/** Evenlane alerts: the hub posts here over the private network; the bot posts them to the channel. */
const alerts = createAlertServer({
  token: alertToken,
  channel: alertChannel,
  post: (msg) => app.client.chat.postMessage(msg),
  status,
  logger: app.logger,
});

(async () => {
  try {
    await app.start();
    status.setConnected(true);
    app.logger.info('⚡️ Bolt app is running!');
    const port = Number(process.env.PORT ?? 8080);
    // "::" listens on IPv6 and IPv4, which Railway's private network uses.
    alerts.listen(port, '::', () => app.logger.info(`Alert receiver on :${port} (POST /alerts)`));
    if (!alertChannel) app.logger.error('ALERT_CHANNEL is not set: alerts are refused');
    if (!alertToken || alertToken.length < MIN_TOKEN_LENGTH)
      app.logger.error(`ALERT_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters: alerts are refused`);
  } catch (error) {
    app.logger.error('Failed to start the app', error);
    process.exit(1);
  }
})();

const stop = () => {
  alerts.close();
  app.stop().finally(() => process.exit(0));
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
