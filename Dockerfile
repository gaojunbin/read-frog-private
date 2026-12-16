FROM node:24-bookworm-slim

WORKDIR /app
RUN mkdir -p /data && chown node:node /data
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY --chown=node:node src ./src
ENV NODE_ENV=production DATA_DIR=/data
USER node
EXPOSE 8787
CMD ["node", "src/server.js"]
