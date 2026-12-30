import { App, LogLevel } from '@slack/bolt';
import { config } from 'dotenv';
import { createAlertServer } from './alerts/receiver.js';
import { registerListeners } from './listeners/index.js';

config();

const missing = ['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN'].filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`Set ${missing.join(' and ')} (from the app's settings at api.slack.com/apps).`);
  process.exit(1);
}

/** Initialization */
const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  socketMode: true,
  appToken: process.env.SLACK_APP_TOKEN,
  logLevel: process.env.SLACK_LOG_LEVEL === 'debug' ? LogLevel.DEBUG : LogLevel.INFO,
  clientOptions: {
    slackApiUrl: process.env.SLACK_API_URL,
  },
});

/** Register Listeners */
registerListeners(app);

/** Evenlane alerts: the hub posts here over the private network; the bot posts them to the channel. */
let ready = false;
const alerts = createAlertServer({
  token: process.env.ALERT_TOKEN,
  channel: process.env.ALERT_CHANNEL,
  post: (msg) => app.client.chat.postMessage(msg),
  isReady: () => ready,
  logger: app.logger,
});

/** Start the Bolt App */
(async () => {
  try {
    await app.start();
    ready = true;
    app.logger.info('⚡️ Bolt app is running!');
    const port = Number(process.env.PORT ?? 8080);
    // "::" listens on IPv6 and IPv4, which Railway's private network uses.
    alerts.listen(port, '::', () => app.logger.info(`Alert receiver on :${port} (POST /alerts)`));
    if (!process.env.ALERT_TOKEN || !process.env.ALERT_CHANNEL)
      app.logger.info('ALERT_TOKEN or ALERT_CHANNEL not set: alerts are refused');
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
