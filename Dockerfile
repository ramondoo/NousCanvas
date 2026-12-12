FROM node:24-alpine

LABEL org.opencontainers.image.title="Nous Canvas" \
      org.opencontainers.image.description="Self-hosted mind-map app with realtime collaboration"

ENV NODE_ENV=production
WORKDIR /app

# Install only production server dependencies.
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev --no-audit --no-fund

# Runtime files: server, static web app, and shared Yjs model.
COPY --chown=node:node shared ./shared
COPY --chown=node:node server/src ./server/src
COPY --chown=node:node server/scripts ./server/scripts
COPY --chown=node:node server/package.json ./server/package.json
COPY --chown=node:node web ./web

# SQLite, uploads, outbox and backups live on this volume.
RUN mkdir -p /app/data && chown node:node /app/data
VOLUME ["/app/data"]

USER node
ENV PORT=8787 \
    NOUSCANVAS_DATA_DIR=/app/data

EXPOSE 8787

# Liveness only: this must stay dependency-free, otherwise a flaky disk or
# database turns into a restart loop. Real dependency checks live on /api/ready.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/src/server.js"]
