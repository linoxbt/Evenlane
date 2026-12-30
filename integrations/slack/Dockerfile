FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY app.js ./
COPY alerts ./alerts
COPY listeners ./listeners
USER node
EXPOSE 8080
CMD ["node", "app.js"]
