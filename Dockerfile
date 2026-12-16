FROM node:24-bookworm-slim

WORKDIR /app
RUN mkdir -p /data && chown node:node /data
COPY package.json ./
COPY src ./src
ENV NODE_ENV=production DATA_DIR=/data
USER node
EXPOSE 8787
CMD ["node", "src/server.js"]
