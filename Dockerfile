# Evenlane hub + web in one container. The hosted demo runs FIBER_MODE=mock.
# Pinned by tag and digest so a rebuild gets the same base image.
ARG NODE_IMAGE=node:22.24.0-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070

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
COPY scripts/docker-entrypoint.sh /usr/local/bin/evenlane-entrypoint
RUN chmod 0755 /usr/local/bin/evenlane-entrypoint && mkdir -p /data && chown node:node /data
ENV FIBER_MODE=mock \
    DATABASE_PATH=/data/evenlane.sqlite \
    WEB_DIST=/app/apps/web/dist \
    HOST=0.0.0.0 \
    TRUST_PROXY=1
EXPOSE 8787
# Starts as root only long enough to give the (root-owned) volume to the node user.
ENTRYPOINT ["evenlane-entrypoint"]
CMD ["node", "--import", "tsx", "apps/hub/src/main.ts"]
