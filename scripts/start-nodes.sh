#!/usr/bin/env bash
# Starts the two demo fnn nodes (a = payer, b = payee) in the background.
# Needs: fnn v0.10.1 on PATH (or FNN=/path/to/fnn), nodes/{a,b}/ from scripts/gen-node-keys.ts.
# FIBER_SECRET_KEY_PASSWORD encrypts each node's ckb/key on first start.
set -euo pipefail
FNN="${FNN:-fnn}"
command -v "$FNN" >/dev/null 2>&1 || { echo "fnn not found: build it from nervosnetwork/fiber v0.10.1 and set FNN=/path/to/fnn"; exit 1; }
export FIBER_SECRET_KEY_PASSWORD="${FIBER_SECRET_KEY_PASSWORD:?set FIBER_SECRET_KEY_PASSWORD}"
export RUST_LOG="${RUST_LOG:-info}"
for n in a b; do
  dir="nodes/$n"
  [ -f "$dir/config.yml" ] || { echo "missing $dir/config.yml; run: npx tsx scripts/gen-node-keys.ts"; exit 1; }
  if [ -f "$dir/fnn.pid" ] && kill -0 "$(cat "$dir/fnn.pid")" 2>/dev/null; then echo "node $n already running"; continue; fi
  (cd "$dir" && { nohup "$FNN" -c config.yml -d . > fnn.log 2>&1 & echo $! > fnn.pid; })
  echo "started node $n (pid $(cat "$dir/fnn.pid")), log $dir/fnn.log"
done
