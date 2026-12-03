FROM node:23.11.1-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:23.11.1-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=7524 \
    WS_PORT=7525 \
    BIND_ADDRESS=0.0.0.0 \
    DATA_DIR=/data \
    STRATIX_SERVE_FRONTEND=1
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 7524 7525
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:7524/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "dist/stratix-gateway/index.js"]
