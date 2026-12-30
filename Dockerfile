# Evenlane hub + web. The same image runs the two demo Fiber testnet nodes as a separate service
# (EVENLANE_ROLE=nodes) or, with EVENLANE_RUN_NODES=1, next to the hub (fnn v0.10.1 needs glibc 2.39: Debian trixie).
# Pinned by tag and digest so a rebuild gets the same base image.
ARG NODE_IMAGE=node:22.24.0-trixie-slim@sha256:8aab0e10f343ab58893adc2250a47ec2bd1d3bf0d255e2d971a3045abbaea4e1

# ---- build: all dependencies, then the web bundle ----
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/hub/package.json apps/hub/
COPY apps/web/package.json apps/web/
COPY packages/ledger/package.json packages/ledger/
COPY packages/fiber-port/package.json packages/fiber-port/
COPY packages/shared/package.json packages/shared/
RUN npm ci
COPY . .
RUN npm run build

# ---- runtime: production dependencies, source and the built bundle only ----
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY apps/hub/package.json apps/hub/
COPY apps/web/package.json apps/web/
COPY packages/ledger/package.json packages/ledger/
COPY packages/fiber-port/package.json packages/fiber-port/
COPY packages/shared/package.json packages/shared/
RUN npm ci --omit=dev && npm cache clean --force
COPY tsconfig.json ./
COPY packages/shared/src packages/shared/src
COPY packages/ledger/src packages/ledger/src
COPY packages/fiber-port/src packages/fiber-port/src
COPY apps/hub/src apps/hub/src
COPY --from=build /app/apps/web/dist apps/web/dist
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY bin/fnn-v0.10.1-linux-x86_64.gz /tmp/fnn.gz
# The committed fnn v0.10.1 binary, checked so a swapped file cannot be built in.
RUN echo "c874b65573f09e3c62a42ce141651ea85ad2e4eda28056f80ee859d8a4cd1cbd  /tmp/fnn.gz" | sha256sum -c - \
 && gunzip -c /tmp/fnn.gz > /usr/local/bin/fnn && rm /tmp/fnn.gz && chmod 0755 /usr/local/bin/fnn && fnn --version
COPY scripts/node-bundle.mjs scripts/fiber-transfer.mjs scripts/s3-put.mjs scripts/node-log-watch.mjs scripts/node-udts.mjs scripts/node-public.mjs scripts/resolve-payment.ts scripts/migrate-to-postgres.ts scripts/
COPY scripts/docker-entrypoint.sh /usr/local/bin/evenlane-entrypoint
COPY scripts/supervise-live.sh /usr/local/bin/evenlane-supervise
RUN chmod 0755 /usr/local/bin/evenlane-entrypoint /usr/local/bin/evenlane-supervise && mkdir -p /data && chown node:node /data
ENV DATABASE_PATH=/data/evenlane.sqlite \
    WEB_DIST=/app/apps/web/dist \
    HOST=0.0.0.0
EXPOSE 8787
# Starts as root only long enough to give the (root-owned) volume to the node user.
ENTRYPOINT ["evenlane-entrypoint"]
CMD ["node", "--disable-warning=ExperimentalWarning", "--import", "tsx", "apps/hub/src/main.ts"]
