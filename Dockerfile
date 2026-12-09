# syntax=docker/dockerfile:1
# Ciberdelia — imagen única (estáticos + API + WebSocket).
# Build:  docker build -t ciberdelia .
# Run:    docker run --rm -p 3000:3000 -e ADMIN_TOKEN=<token-largo> -v ciberdelia-data:/data ciberdelia
# Abstracta por diseño: no lleva credenciales ni integración con proveedor alguno.
FROM node:20-alpine

ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    STORAGE_DIR=/data

WORKDIR /app

# dependencias del servidor (ws, lamejs) — capas cacheables
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev && npm cache clean --force

# código de servidor + cliente estático (sin paso de build: ES modules nativos)
COPY server/ ./server/
COPY client/ ./client/

# Storage persistente (seed automático en el primer arranque)
RUN addgroup -S vpp && adduser -S vpp -G vpp \
 && mkdir -p /data && chown vpp:vpp /data
USER vpp
VOLUME ["/data"]

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=4s --start-period=6s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1 || exit 1

CMD ["node", "server/src/server.js"]
