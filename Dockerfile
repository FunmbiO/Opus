# syntax=docker/dockerfile:1

# ---- build the dashboard ----
FROM node:22-bookworm-slim AS dashboard
WORKDIR /app/dashboard
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci
COPY dashboard/ ./
# The dashboard imports ../../shared/*.json at build time, so it must exist at /app/shared.
COPY shared/ /app/shared/
RUN npm run build

# ---- run the agent ----
FROM node:22-bookworm-slim AS run
# HOST stays on loopback: the only way in is the Tailscale container that shares this network.
ENV NODE_ENV=production \
    HOST=127.0.0.1 \
    PORT=8787 \
    DB_PATH=/app/agent/data/aide.db \
    OPUS_KEY_DIR=/keys
WORKDIR /app/agent
COPY agent/package.json agent/package-lock.json ./
# TypeScript compiles the agent here, and tsx runs the maintenance scripts (npm run password, restore). Both are
# devDependencies, which NODE_ENV=production makes npm skip, so ask for them explicitly.
RUN npm ci --include=dev && npm cache clean --force
COPY agent/ ./
RUN npm run build
COPY shared/ /app/shared/
COPY seed/ /app/seed/
COPY --from=dashboard /app/dashboard/dist /app/dashboard/dist
# data = database, files, backups. keys = the master key, kept on its own volume.
RUN mkdir -p /app/agent/data /keys && chown -R node:node /app/agent/data /keys
USER node
# Asked by bash itself, not by starting a second Node every half minute (about 45 MB each time).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/${PORT:-8787} && printf 'GET /api/auth/status HTTP/1.0\\r\\nHost: localhost\\r\\n\\r\\n' >&3 && read -r line <&3 && [[ $line == *' 200 '* ]]"]
# One plain Node process running compiled code. The limits keep its heap small on a 2 GB server.
CMD ["node", "--disable-warning=ExperimentalWarning", "--max-old-space-size=384", "--max-semi-space-size=8", "build/cli.js", "serve"]
