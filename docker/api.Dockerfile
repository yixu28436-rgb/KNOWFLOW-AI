# syntax=docker/dockerfile:1.7
#
# KnowFlow AI — API image (API + in-process job worker)
#
# Node 24 is REQUIRED: apps/api runs TypeScript directly via Node's native type
# stripping. There is no build step and no tsx/esbuild anywhere in this image.
#
# Build from the repository root:
#   docker build -f docker/api.Dockerfile -t knowflow-api .
# Normally built through docker-compose.yml:
#   docker compose build api
#
# Optional build args (also forwarded from docker-compose.yml):
#   NODE_IMAGE   base image (default node:24-bookworm-slim; linux/amd64 + linux/arm64)
#   PNPM_VERSION pnpm version (default 11.28.5, matches packageManager)
#   NPM_REGISTRY npm registry (default https://registry.npmjs.org; e.g. a mirror)
#
# The runtime image contains: production node_modules for @knowflow/api and its
# workspace dependencies, apps/api/src, all packages/*/src and
# packages/database/migrations (read at runtime for migrations), and the
# healthcheck helper. It contains NO .env, secrets, local data, tests or web
# sources. The web UI is served by docker/web.Dockerfile (nginx).

ARG NODE_IMAGE=node:24-bookworm-slim

# ---------------------------------------------------------------------------
# Stage 1 — production dependencies for the API workspace closure
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS prod-deps

ARG PNPM_VERSION=11.28.5
ARG NPM_REGISTRY=https://registry.npmjs.org

ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}

# A minimal C/C++ toolchain is kept ONLY in this stage as a fallback for native
# modules that do not ship a prebuilt linux/arm64 or linux/amd64 binary
# (@node-rs/argon2, onnxruntime-node, ...). It is not copied into the runtime.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates python3 make g++ \
    && rm -rf /var/lib/apt/lists/* \
    && npm config set registry "${NPM_REGISTRY}" \
    && npm install -g "pnpm@${PNPM_VERSION}" \
    && pnpm --version

WORKDIR /app

# Build context is the repository root. Copy sources so the workspace manifests
# and pnpm-lock.yaml always agree; .dockerignore keeps secrets/data out.
COPY . .

# Install production dependencies only, restricted to the API and its workspace
# closure (packages/*). Root devDependencies and apps/web are not installed.
# --frozen-lockfile makes the build fail if pnpm-lock.yaml is out of date.
RUN pnpm install --frozen-lockfile --prod --filter @knowflow/api...

# ---------------------------------------------------------------------------
# Stage 2 — minimal runtime
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_DIR=/data \
    SERVE_WEB=false \
    AUTO_MIGRATE=true

WORKDIR /app

# Copy the installed workspace + TS sources from the build stage. /app stays
# root-owned and read-only for the runtime user; only /data is writable.
COPY --from=prod-deps /app /app

# Self-contained healthcheck: exits 0 only when /api/health reports
# status=ok AND database=ok (HTTP 200). See docker/healthcheck.mjs.
COPY docker/healthcheck.mjs /usr/local/bin/knowflow-healthcheck.mjs

RUN chmod 0755 /usr/local/bin/knowflow-healthcheck.mjs \
    && mkdir -p /data \
    && chown -R node:node /data

# The official Node image ships an unprivileged "node" user (uid 1000).
USER node

EXPOSE 8787
VOLUME ["/data"]

STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD ["node", "/usr/local/bin/knowflow-healthcheck.mjs"]

# Migrations and idempotent seeds (27 knowledge collections, built-in local
# embedding model when available) run automatically on boot unless
# AUTO_MIGRATE=false. `docker compose` waits for Postgres to be healthy first.
CMD ["node", "apps/api/src/server.ts"]
