// The app's Home tab: where alerts go, whether the app is connected, and the last alert it posted.
const time = (ms) => `<!date^${Math.floor(ms / 1000)}^{date_short_pretty} {time}|${new Date(ms).toISOString()}>`;

/** Block Kit for the Home tab, from the app's status and the alert channel. */
export function homeView(snapshot, channel) {
  const last = snapshot.lastAlert
    ? `*Last alert:* ${snapshot.lastAlert.title}\n${time(snapshot.lastAlert.at)}`
    : '*Last alert:* none since the app started.';
  return {
    type: 'home',
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: 'Evenlane alerts' } },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `The Evenlane hub sends its operator alerts here, and this app posts them to ${channel ? `<#${channel}>` : 'the alerts channel (not set)'}: a payment unresolved for 30 minutes, an overpayment, a late success, a failed rebalance, and errors from the Fiber nodes' watchtower.`,
        },
      },
      { type: 'divider' },
      {
        type: 'section',
        fields: [
          {
            type: 'mrkdwn',
            text: `*Slack connection:*\n${snapshot.connected ? ':large_green_circle: connected' : ':red_circle: reconnecting'}`,
          },
          { type: 'mrkdwn', text: `*Running since:*\n${time(snapshot.startedAt)}` },
          { type: 'mrkdwn', text: `*Alerts posted:*\n${snapshot.posted}` },
          { type: 'mrkdwn', text: `*Posts Slack refused:*\n${snapshot.failed}` },
        ],
      },
      { type: 'section', text: { type: 'mrkdwn', text: last } },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: '<https://evenlane.netlify.app|Evenlane> · <https://github.com/linoxbt/evenlane/blob/main/docs/operations.md#sending-alerts-to-slack|Operations guide>',
          },
        ],
      },
    ],
  };
}

export const createAppHomeOpenedCallback =
  ({ status, channel }) =>
  async ({ client, event, logger }) => {
    if (event.tab !== 'home') return;
    try {
      await client.views.publish({ user_id: event.user, view: homeView(status.snapshot(), channel) });
    } catch (error) {
      logger.error(error);
    }
  };
