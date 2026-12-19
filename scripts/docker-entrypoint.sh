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
nodes_dir="${EVENLANE_NODES_DIR:-/data/fiber}"
role="${EVENLANE_ROLE:-}"
if [ "$role" = "nodes" ] && [ ! -f "$nodes_dir/a/config.yml" ] && [ -n "${EVENLANE_IMPORT_URL:-}" ]; then
  # Separate nodes service, first boot: take the node state from the hub service, exactly once.
  # Retries while the hub has not started serving it yet (it serves only with its nodes stopped).
  mkdir -p "$nodes_dir"
  tries=0
  until node /app/scripts/fiber-transfer.mjs fetch "$EVENLANE_IMPORT_URL" "$nodes_dir"; do
    tries=$((tries + 1))
    if [ "$tries" -ge 60 ]; then echo "evenlane-entrypoint: no node state received; stopping" >&2; exit 1; fi
    sleep 10
  done
fi
if [ "$role" = "nodes" ] || [ "${EVENLANE_RUN_NODES:-}" = "1" ]; then
  # Hosted live mode: unpack the demo node folders onto the volume once, then supervise
  # fnn (payer + payee) and the hub together as the unprivileged user.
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
    if [ -n "${BACKUP_S3_BUCKET:-}" ] && [ -n "${EVENLANE_BACKUP_KEY:-}" ]; then
      # Copy off the volume, encrypted (the archive holds the node keys and their password).
      # In the background: a slow or failed upload must never keep the nodes from starting.
      (
        enc="$backup_dir/fiber-$stamp.tgz.enc"
        if EVENLANE_NODES_BUNDLE_KEY="$EVENLANE_BACKUP_KEY" node /app/scripts/node-bundle.mjs encrypt "$backup_dir/fiber-$stamp.tgz" "$enc" \
          && node /app/scripts/s3-put.mjs "$enc" "fiber/fiber-$stamp.tgz.enc"; then
          echo "evenlane-entrypoint: off-volume copy fiber/fiber-$stamp.tgz.enc uploaded" >&2
        else
          echo "evenlane-entrypoint: WARNING off-volume copy of the backup failed" >&2
        fi
        rm -f "$enc"
      ) &
    fi
  else
    rm -f "$backup_dir/fiber-$stamp.tgz.part"
    echo "evenlane-entrypoint: WARNING channel-state backup failed" >&2
  fi
  ls -1t "$backup_dir"/fiber-*.tgz 2>/dev/null | tail -n +"$(( ${EVENLANE_BACKUP_KEEP:-10} + 1 ))" | xargs -r rm -f
  chmod -R go-rwx "$backup_dir"
  if [ "$role" = "nodes" ]; then
    # RPC reachable from the private network, so biscuit auth is required (fnn refuses otherwise).
    : "${EVENLANE_RPC_BISCUIT_PUBLIC_KEY:?EVENLANE_RPC_BISCUIT_PUBLIC_KEY is required for the nodes service}"
    if [ -f /proc/net/if_inet6 ]; then any="[::]"; else any="0.0.0.0"; fi
    for n in a b; do
      cfg="$nodes_dir/$n/config.yml"
      sed -i -E '/^  biscuit_public_key:/d' "$cfg"
      sed -i -E "s|^  listening_addr: \"[^\"]*:(82[0-9]7)\"|  listening_addr: \"$any:\\1\"\n  biscuit_public_key: \"$EVENLANE_RPC_BISCUIT_PUBLIC_KEY\"|" "$cfg"
      grep -q '^  biscuit_public_key:' "$cfg" || { echo "evenlane-entrypoint: could not set RPC auth in $cfg" >&2; exit 1; }
    done
  fi
  chown -R "$uid:$gid" "$nodes_dir"
  chmod -R go-rwx "$nodes_dir"
  if [ "$role" = "nodes" ]; then
    # Nodes only: the supervised third process is the health endpoint, not the hub.
    exec setpriv --reuid="$uid" --regid="$gid" --init-groups -- /usr/local/bin/evenlane-supervise node /app/scripts/fiber-transfer.mjs health
  fi
  exec setpriv --reuid="$uid" --regid="$gid" --init-groups -- /usr/local/bin/evenlane-supervise "$@"
fi
if [ "${EVENLANE_EXPORT_FIBER:-}" = "1" ] && [ -f "$nodes_dir/a/config.yml" ]; then
  # Hub without nodes, moving them to the nodes service: hand the stopped node state over once.
  chown -R "$uid:$gid" "$nodes_dir"
  setpriv --reuid="$uid" --regid="$gid" --init-groups -- node /app/scripts/fiber-transfer.mjs serve "$nodes_dir" &
fi
exec setpriv --reuid="$uid" --regid="$gid" --init-groups -- "$@"
