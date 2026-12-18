#!/bin/sh
# Hosted volumes (Railway's included) mount as root. Give the database folder to the
# unprivileged user, then drop root before starting the hub. Fails closed: it will not run
# the hub as root unless EVENLANE_ALLOW_ROOT=1 is set on purpose.
set -eu
RUN_AS="${EVENLANE_RUN_AS:-node}"
if [ "$(id -u)" != "0" ]; then
  exec "$@"
fi
if [ "${EVENLANE_ALLOW_ROOT:-}" = "1" ]; then
  echo "evenlane-entrypoint: EVENLANE_ALLOW_ROOT=1, running as root" >&2
  exec "$@"
fi
if ! id "$RUN_AS" >/dev/null 2>&1; then
  echo "evenlane-entrypoint: user $RUN_AS does not exist; refusing to run as root" >&2
  exit 1
fi
if ! command -v setpriv >/dev/null 2>&1; then
  echo "evenlane-entrypoint: setpriv not found; refusing to run as root" >&2
  exit 1
fi
uid="$(id -u "$RUN_AS")"; gid="$(id -g "$RUN_AS")"
db_dir="$(dirname "${DATABASE_PATH:-/data/evenlane.sqlite}")"
case "$db_dir" in
  /data|/data/*)
    mkdir -p "$db_dir"
    chown -R "$uid:$gid" "$db_dir" ;;
  *)
    # Outside the volume: own only the folder itself, never a tree that may hold the app.
    mkdir -p "$db_dir"
    chown "$uid:$gid" "$db_dir" ;;
esac
exec setpriv --reuid="$uid" --regid="$gid" --init-groups -- "$@"
