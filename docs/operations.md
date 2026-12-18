# Operating the hosted Fiber nodes

The hosted demo runs two `fnn` v0.10.1 nodes (payer `a`, payee `b`) next to the hub on Railway.
Their channel state lives on the Railway volume at `/data/fiber`.

## Why channel state matters
A Fiber node that starts from **old** channel state can publish a revoked commitment, and the
other side can then claim the whole channel. Never start a node from an old copy while the
channel is open, and never run the same node keys in two places.

## Backups
- **On every boot**, before the nodes start, the entrypoint writes a cold copy of `/data/fiber`
  to `/data/backups/fiber-<UTC time>.tgz` (the stores are closed, so the copy is consistent).
  The newest 10 are kept (`EVENLANE_BACKUP_KEEP`).
- **Railway volume backups** keep copies of the whole volume (database + node state) outside
  the running container. Schedule them in the service's Backups tab.
- Each node also writes fnn's own channel backups under `fiber/backups`.

## If the volume is lost
The container will **refuse to start** rather than unpack the bundle in `deploy/`, because that
bundle holds channel state from the first deploy. To recover:
1. Set `EVENLANE_PAYMENTS_FROZEN=1` so the hub refuses new payments (503 `PAYMENTS_PAUSED`).
2. Restore the newest backup into `/data/fiber` (Railway volume backup, or the newest
   `/data/backups/fiber-*.tgz`).
3. Start the service and check both nodes with `list_channels`: the channel balances must match
   the last settled payments in the hub.
4. Clear `EVENLANE_PAYMENTS_FROZEN`.

If no current backup exists, close the channel from the side that has current state, and open a
new channel. Only then set `EVENLANE_ALLOW_BUNDLE_UNPACK=1` with a **new** bundle.

## Switches
| Variable | Effect |
|---|---|
| `EVENLANE_PAYMENTS_FROZEN=1` | Pay requests answer 503; nothing is sent. |
| `EVENLANE_ALLOW_BUNDLE_UNPACK=1` | Allows unpacking `deploy/nodes.bundle.enc` into an empty volume. First deploy only. |
| `EVENLANE_BACKUP_KEEP` | Boot backups to keep (default 10). |
