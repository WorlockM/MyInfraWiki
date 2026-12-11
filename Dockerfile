# The build stages run on the build machine's own platform, also when building
# for another one (arm64 via QEMU): their output is platform-independent.
# better-sqlite3 ships prebuilt binaries for every platform (glibc and musl,
# x64 and arm64) and picks the right one at runtime, so nothing is compiled.

# Stage 1: Build frontend
FROM --platform=$BUILDPLATFORM node:24-alpine AS frontend-build
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
ARG APP_VERSION=dev
ARG APP_COMMIT=unknown
ENV VITE_APP_VERSION=$APP_VERSION
ENV VITE_APP_COMMIT=$APP_COMMIT
RUN npm run build

# Stage 2: Build backend, then strip dev dependencies
FROM --platform=$BUILDPLATFORM node:24-alpine AS backend-build
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
# --ignore-scripts: better-sqlite3's install script would compile from source,
# which the bundled prebuilt binaries make unnecessary
RUN npm ci --ignore-scripts
COPY backend/ ./
RUN npm run build && npm prune --omit=dev --ignore-scripts

# Stage 3: Production
FROM node:24-alpine
WORKDIR /app

# su-exec lets the entrypoint drop from root to the node user after fixing
# /data ownership on volumes created by older (root-running) images
RUN apk add --no-cache su-exec

COPY --from=backend-build /app/backend/package.json ./
COPY --from=backend-build /app/backend/node_modules ./node_modules
COPY --from=backend-build /app/backend/dist ./dist

# Frontend build output (served by the backend)
COPY --from=frontend-build /app/frontend/dist ./frontend/dist

# Create data directories, owned by the unprivileged node user
RUN mkdir -p /data/uploads && chown -R node:node /data

ENV NODE_ENV=production
ENV DATABASE_PATH=/data/wiki.db
ENV UPLOADS_PATH=/data/uploads
ENV PORT=3000

EXPOSE 3000

# The entrypoint starts as root, ensures /data is owned by the node user
# (also migrating volumes from older root-running images), then drops
# privileges via su-exec before starting the app.
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/health" || exit 1

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "dist/index.js"]
