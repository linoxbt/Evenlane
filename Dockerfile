# Evenlane hub + web in one container. Hosted demo runs FIBER_MODE=mock.
FROM node:22-slim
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
ENV NODE_ENV=production \
    FIBER_MODE=mock \
    DATABASE_PATH=/data/evenlane.sqlite \
    WEB_DIST=/app/apps/web/dist \
    HOST=0.0.0.0
EXPOSE 8787
CMD ["npx", "tsx", "apps/hub/src/main.ts"]
