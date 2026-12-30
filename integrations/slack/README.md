# Evenlane alerts for Slack

A [Bolt for JavaScript](https://docs.slack.dev/tools/bolt-js) app that posts the Evenlane hub's operator
alerts to a Slack channel: a payment unresolved for 30 minutes, a payment that paid more than was left, a
late success, a failed rebalance (in either direction), a Fiber node `ERROR` line, a failed or crashed Railway
deploy, and the alert path itself going down. It runs as its own Railway service in the Evenlane project, connects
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

| Route          | What                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /alerts` | `{"text": "..."}` with `Authorization: Bearer <ALERT_TOKEN>`; posted to `ALERT_CHANNEL`. Refused when `ALERT_TOKEN` is shorter than 32 characters |
| `GET /health`  | 200 while the Slack connection is up, or reconnecting for less than 2 minutes; 503 otherwise. The hub's watchdog reads it                         |

## In Slack

The app has no slash commands, shortcuts or message handlers, and asks only for `chat:write` and
`chat:write.public`. Its **Home** tab shows the alert channel, whether the app is connected, how many
alerts it has posted (and how many Slack refused), and the last one.

## Deploying

There are two Slack apps: the development app (`.slack/apps.dev.json`), which `slack run` uses, and the
deployed app (`.slack/apps.json`), which the Railway service runs. To create or update the deployed app:

```bash
SLACK_TOKENS_OUT=/path/to/private/file slack deploy --team <team ID> --app deployed
```

The CLI installs the app and then runs `.slack/deploy-railway-vars.sh`, which writes the app's bot and
app-level tokens to that file (mode 600). Set them on the `evenlane-slack` service as `SLACK_BOT_TOKEN`
and `SLACK_APP_TOKEN`, then delete the file. Railway rebuilds the service from GitHub when
`integrations/slack/` changes on `main`.

## Development

```bash
npm install
```

```bash
npm test
```

```bash
npm run lint
```

```bash
slack run
```

`slack run` (the [Slack CLI](https://docs.slack.dev/tools/slack-cli)) runs the app locally with its own
tokens. The app manifest is in `manifest.json`; the bot needs `chat:write` and `chat:write.public` to post
to a public channel it has not joined.
