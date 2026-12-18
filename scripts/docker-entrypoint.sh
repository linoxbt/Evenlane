#!/bin/sh
# Hosted volumes (Railway's included) mount as root. Give the database folder to the
# unprivileged user, then drop root before starting the hub.
set -eu
RUN_AS="${EVENLANE_RUN_AS:-node}"
if [ "$(id -u)" = "0" ] && id "$RUN_AS" >/dev/null 2>&1; then
  uid="$(id -u "$RUN_AS")"; gid="$(id -g "$RUN_AS")"
  db_dir="$(dirname "${DATABASE_PATH:-/data/evenlane.sqlite}")"
  mkdir -p "$db_dir"
  chown -R "$uid:$gid" "$db_dir"
  if command -v setpriv >/dev/null 2>&1; then
    exec setpriv --reuid="$uid" --regid="$gid" --init-groups -- "$@"
  fi
  echo "evenlane-entrypoint: setpriv not found, running as root" >&2
fi
exec "$@"
