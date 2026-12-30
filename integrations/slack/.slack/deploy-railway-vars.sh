#!/usr/bin/env bash
# Slack CLI deploy hook for the Evenlane alerts app. `slack deploy` creates and installs the deployed
# app, then runs this script with the app's bot and app-level tokens in the environment. Railway builds
# the service from GitHub, so this script does not upload code: it writes the two tokens to a private
# file ($SLACK_TOKENS_OUT, mode 600) for the operator to set on the evenlane-slack service, then
# deletes the file. The tokens never appear in arguments or output.
set -euo pipefail
: "${SLACK_BOT_TOKEN:?the Slack CLI did not pass SLACK_BOT_TOKEN to the deploy hook}"
: "${SLACK_APP_TOKEN:?the Slack CLI did not pass SLACK_APP_TOKEN to the deploy hook}"
: "${SLACK_TOKENS_OUT:?set SLACK_TOKENS_OUT to a private file path for the tokens of the deployed app}"
app_id="$(node -e 'const a=require("./.slack/apps.json");console.log(Object.values(a.apps||{}).map((x)=>x.app_id).join(","))' 2>/dev/null || echo unknown)"
umask 077
printf 'SLACK_BOT_TOKEN=%s\nSLACK_APP_TOKEN=%s\n' "$SLACK_BOT_TOKEN" "$SLACK_APP_TOKEN" > "$SLACK_TOKENS_OUT"
echo "deploy hook: tokens for deployed app ${app_id} written to ${SLACK_TOKENS_OUT}"
echo "Set them on the evenlane-slack Railway service (SLACK_BOT_TOKEN, SLACK_APP_TOKEN), then delete the file."
