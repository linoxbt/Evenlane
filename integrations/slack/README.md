# Evenlane alerts for Slack

A [Bolt for JavaScript](https://docs.slack.dev/tools/bolt-js) app that posts the Evenlane hub's operator
alerts to a Slack channel: a payment unresolved for 30 minutes, a payment that paid more than was left, a
late success, and a failed rebalance. It runs as its own Railway service in the Evenlane project, connects
to Slack over Socket Mode, and takes alerts from the hub over Railway's private network.

```mermaid
flowchart LR
  HUB["Evenlane hub"] -- "POST /alerts<br/>Bearer ALERT_TOKEN<br/>(private network)" --> APP["Evenlane alerts<br/>(this app)"]
  APP -- "chat.postMessage<br/>(Socket Mode bot)" --> SL["#channel"]
```

## Configuration

| Variable          | Purpose                                                                         |
| ----------------- | ------------------------------------------------------------------------------- |
| `SLACK_BOT_TOKEN` | Bot User OAuth Token (`xoxb-…`), from **OAuth & Permissions**                   |
| `SLACK_APP_TOKEN` | App-level token with `connections:write` (`xapp-…`), from **Basic Information** |
| `ALERT_TOKEN`     | Shared secret; the hub sends it as `EVENLANE_ALERT_WEBHOOK_TOKEN`               |
| `ALERT_CHANNEL`   | Channel ID the alerts go to                                                     |
| `PORT`            | Port of the alert receiver (default 8080)                                       |
| `SLACK_LOG_LEVEL` | `debug` for verbose logs (default `info`)                                       |

On the hub, set `EVENLANE_ALERT_WEBHOOK_URL=http://<this service>.railway.internal:8080/alerts` and
`EVENLANE_ALERT_WEBHOOK_TOKEN` to the same value as `ALERT_TOKEN`. The hub accepts plain http only for
`*.railway.internal` hosts.

## Endpoints

| Route          | What                                                                                    |
| -------------- | --------------------------------------------------------------------------------------- |
| `POST /alerts` | `{"text": "..."}` with `Authorization: Bearer <ALERT_TOKEN>`; posted to `ALERT_CHANNEL` |
| `GET /health`  | 200 once the app is connected to Slack                                                  |

## Development

```bash
npm install
```

```bash
npm test
```

```bash
slack run
```

`slack run` (the [Slack CLI](https://docs.slack.dev/tools/slack-cli)) runs the app locally with its own
tokens. The app manifest is in `manifest.json`; the bot needs `chat:write` and `chat:write.public` to post
to a public channel it has not joined.
