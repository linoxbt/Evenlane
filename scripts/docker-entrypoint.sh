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
if [ "${EVENLANE_RUN_NODES:-}" = "1" ]; then
  # Hosted live mode: unpack the demo node folders onto the volume once, then supervise
  # fnn (payer + payee) and the hub together as the unprivileged user.
  nodes_dir="${EVENLANE_NODES_DIR:-/data/fiber}"
  if [ ! -f "$nodes_dir/a/config.yml" ]; then
    # The bundle is a snapshot from first deploy. Its channel state is old: a node that starts
    # from stale channel state can broadcast a revoked commitment and lose the channel funds.
    # So it is unpacked only when an operator says so (first deploy, or a fresh-channel reset).
    if [ "${EVENLANE_ALLOW_BUNDLE_UNPACK:-}" != "1" ]; then
      echo "evenlane-entrypoint: $nodes_dir has no node state. Refusing to unpack the old bundle." >&2
      echo "evenlane-entrypoint: restore a backup from /data/backups (see docs/operations.md), or set EVENLANE_ALLOW_BUNDLE_UNPACK=1 for a first deploy." >&2
      exit 1
    fi
    : "${EVENLANE_NODES_BUNDLE_KEY:?EVENLANE_NODES_BUNDLE_KEY is required to unpack the node bundle}"
    mkdir -p "$nodes_dir"
    tmp="$(mktemp)"
    node /app/scripts/node-bundle.mjs decrypt /app/deploy/nodes.bundle.enc "$tmp"
    tar xzf "$tmp" -C "$nodes_dir"
    rm -f "$tmp"
    echo "evenlane-entrypoint: unpacked demo nodes into $nodes_dir" >&2
  fi
  # Cold backup of channel state before the nodes start: the stores are closed now, so the copy
  # is consistent. Keeps the newest EVENLANE_BACKUP_KEEP (default 10) on the volume.
  backup_dir="${EVENLANE_BACKUP_DIR:-/data/backups}"
  mkdir -p "$backup_dir"
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  if tar czf "$backup_dir/fiber-$stamp.tgz.part" -C "$nodes_dir" --exclude='*.log' --exclude='*.pid' . ; then
    mv "$backup_dir/fiber-$stamp.tgz.part" "$backup_dir/fiber-$stamp.tgz"
    echo "evenlane-entrypoint: channel-state backup $backup_dir/fiber-$stamp.tgz" >&2
  else
    rm -f "$backup_dir/fiber-$stamp.tgz.part"
    echo "evenlane-entrypoint: WARNING channel-state backup failed" >&2
  fi
  ls -1t "$backup_dir"/fiber-*.tgz 2>/dev/null | tail -n +"$(( ${EVENLANE_BACKUP_KEEP:-10} + 1 ))" | xargs -r rm -f
  chmod -R go-rwx "$backup_dir"
  chown -R "$uid:$gid" "$nodes_dir"
  chmod -R go-rwx "$nodes_dir"
  exec setpriv --reuid="$uid" --regid="$gid" --init-groups -- /usr/local/bin/evenlane-supervise "$@"
fi
exec setpriv --reuid="$uid" --regid="$gid" --init-groups -- "$@"
