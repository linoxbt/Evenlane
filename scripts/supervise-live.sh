#!/usr/bin/env bash
# Hosted live mode: runs the two demo Fiber nodes and the hub in one container, as the
# unprivileged user. If any of the three exits, the others are stopped and the container exits
# non-zero so the platform restarts it. SIGTERM is passed on so fnn can close its store cleanly.
set -uo pipefail
NODES_DIR="${EVENLANE_NODES_DIR:-/data/fiber}"
FNN="${FNN:-/usr/local/bin/fnn}"
export RUST_LOG="${RUST_LOG:-info}"
LOG_WATCH="${EVENLANE_LOG_WATCH:-/app/scripts/node-log-watch.mjs}"
# The node-key password ships inside the encrypted bundle (.password); an env value wins.
if [ -z "${FIBER_SECRET_KEY_PASSWORD:-}" ] && [ -f "$NODES_DIR/.password" ]; then
  FIBER_SECRET_KEY_PASSWORD="$(cat "$NODES_DIR/.password")"
fi
: "${FIBER_SECRET_KEY_PASSWORD:?FIBER_SECRET_KEY_PASSWORD (or .password in the node bundle) is required}"
export FIBER_SECRET_KEY_PASSWORD
pids=()
stop_all() { for p in "${pids[@]}"; do kill -TERM "$p" 2>/dev/null; done; wait; }
trap 'echo "[supervise] stopping"; stop_all; exit 0' TERM INT
for n in a b; do
  echo "[supervise] starting fnn node $n"
  if [ -f "$LOG_WATCH" ]; then
    # Every line still reaches the container log; ERROR lines also become hub alerts.
    (cd "$NODES_DIR/$n" && exec "$FNN" -c config.yml -d . > >(node "$LOG_WATCH" "$n") 2>&1) &
  else
    (cd "$NODES_DIR/$n" && exec "$FNN" -c config.yml -d .) &
  fi
  pids+=($!)
done
wait_rpc() {
  node -e '
    const url = process.argv[1]; const until = Date.now() + 180000;
    (async () => { for (;;) {
      const headers = { "content-type": "application/json" };
      if (process.env.EVENLANE_RPC_BISCUIT) headers.authorization = "Bearer " + process.env.EVENLANE_RPC_BISCUIT;
      try { const r = await fetch(url, { method: "POST", headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "node_info", params: [] }) });
        const j = await r.json().catch(() => null);
        if (r.ok && j && j.result) { console.log("[supervise] rpc ready " + url); return; } } catch {}
      if (Date.now() > until) { console.error("[supervise] rpc not ready " + url); process.exit(1); }
      await new Promise((ok) => setTimeout(ok, 1000)); } })();' "$1"
}
wait_rpc "${EVENLANE_PAYER_RPC_URL:-http://127.0.0.1:8227}" || { stop_all; exit 1; }
wait_rpc "${EVENLANE_PAYEE_RPC_URL:-http://127.0.0.1:8237}" || { stop_all; exit 1; }
"$@" &
pids+=($!)
wait -n
code=$?
echo "[supervise] a process exited (code $code); stopping the rest"
stop_all
exit 1
