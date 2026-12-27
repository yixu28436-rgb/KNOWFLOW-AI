# syntax=docker/dockerfile:1.7
#
# KnowFlow AI — Web image (static PWA served by nginx, /api reverse-proxied)
#
# Build stage: Node 24 + pnpm 11, installs the workspace and runs the Vite 8
# (Rolldown/Oxc) production build. No tsx/esbuild. No CDN and no runtime Node
# process: the final image is nginx serving apps/web/dist and proxying /api to
# the `api` service.
#
# Build from the repository root:
#   docker build -f docker/web.Dockerfile -t knowflow-web .
# Normally built through docker-compose.yml:
#   docker compose build web
#
# Build args:
#   NODE_IMAGE  build-stage base image (default node:24-bookworm-slim)
#   NGINX_IMAGE runtime base image (default nginxinc/nginx-unprivileged:1.28-alpine;
#               runs as the non-root "nginx" user and listens on 8080)
#   PNPM_VERSION pnpm version (default 11.28.5)
#   NPM_REGISTRY npm registry (default https://registry.npmjs.org)

ARG NODE_IMAGE=node:24-bookworm-slim
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:1.28-alpine

# ---------------------------------------------------------------------------
# Stage 1 — build the Vite PWA
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build

ARG PNPM_VERSION=11.28.5
ARG NPM_REGISTRY=https://registry.npmjs.org

ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}

RUN npm config set registry "${NPM_REGISTRY}" \
    && npm install -g "pnpm@${PNPM_VERSION}" \
    && pnpm --version

WORKDIR /app

# Full workspace install (devDependencies are needed for tsc + Vite + the PWA
# plugin). The lockfile is enforced.
COPY . .
RUN pnpm install --frozen-lockfile

# `build` = tsc --noEmit && vite build  ->  apps/web/dist
RUN pnpm --filter @knowflow/web build \
    && test -f apps/web/dist/index.html

# ---------------------------------------------------------------------------
# Stage 2 — nginx (non-root) serving the static build
# ---------------------------------------------------------------------------
FROM ${NGINX_IMAGE} AS runtime

# Server block (listen 8080, SPA fallback, gzip, security headers, /api proxy).
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
# Security headers snippet included by the static locations in nginx.conf.
COPY docker/nginx-security-headers.conf /etc/nginx/snippets/knowflow-security-headers.conf

# Static PWA build (index.html + assets/ + icons/ + manifest + service worker).
COPY --from=build /app/apps/web/dist/ /usr/share/nginx/html/

# nginx-unprivileged already runs as non-root (uid 101) and patches its pid and
# temp paths to /tmp. EXPOSE documents the internal port; compose maps
# 127.0.0.1:8080 -> 8080 on the host.
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]
