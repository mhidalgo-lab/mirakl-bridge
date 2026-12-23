# SPDX-License-Identifier: Apache-2.0
# The team server (`mirakl-bridge serve`) as a container image. Build from the repository root:
#   docker build -f docker/Dockerfile -t mirakl-bridge .
#
# Stage 1 builds the CLI and keeps only what runs: dist/ and its production dependencies (`pnpm deploy --prod`).
# Stage 2 is distroless (no shell, no package manager), non-root, and runs with a read-only root filesystem: the only
# writable path is the /data volume (the SQLite database and its -wal/-shm files).

# node:24-trixie-slim (Debian 13, the same release as the runtime stage). Runs on the builder's own platform for every
# target: what it hands over is JavaScript only.
FROM --platform=$BUILDPLATFORM node:24-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7 AS build
# pnpm from its own lockfile: every package is checked against its hash. docker/pnpm/package.json names the same version
# as "packageManager" in package.json (scripts/test/docker.test.ts).
COPY docker/pnpm /opt/pnpm
RUN npm ci --prefix /opt/pnpm --ignore-scripts --no-audit --no-fund
ENV PATH=/opt/pnpm/node_modules/.bin:$PATH
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm build \
 && pnpm --filter mirakl-bridge deploy --prod /out \
 && mkdir -p /data-skel

# gcr.io/distroless/nodejs24-debian13:nonroot (uid/gid 65532). Debian 13: the debian12 image carried fixable CRITICAL
# OpenSSL findings that the publish gate refuses.
FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:5fdb66b60fd1637afb585b529db7d4a3c58df77d6deecae93e6fb918844497fe

LABEL org.opencontainers.image.title="mirakl-bridge" \
      org.opencontainers.image.description="Unofficial, read-only MCP server for Mirakl marketplaces: the team server (HTTP)" \
      org.opencontainers.image.source="https://github.com/mhidalgo-lab/mirakl-bridge" \
      org.opencontainers.image.url="https://github.com/mhidalgo-lab/mirakl-bridge" \
      org.opencontainers.image.documentation="https://github.com/mhidalgo-lab/mirakl-bridge/blob/main/docs/guide/self-hosting.md" \
      org.opencontainers.image.licenses="Apache-2.0"

# Only COPY below: the image is built for other platforms without emulation, so a RUN here would fail.
WORKDIR /app
COPY --from=build /out/package.json /app/package.json
COPY --from=build /out/dist /app/dist
COPY --from=build /out/node_modules /app/node_modules
# An empty, nonroot-owned /data: a new named volume copies this ownership.
COPY --from=build --chown=65532:65532 /data-skel /data

# Inside the container the server listens on every interface; publish the port only where you mean to
# (docker run -p 127.0.0.1:8787:8787 ...). Outside Docker the default stays 127.0.0.1:8787.
ENV NODE_ENV=production \
    MB_LISTEN=0.0.0.0:8787 \
    MB_DATABASE=/data/mirakl-bridge.db
# Required at run time, never baked in: MB_MASTER_KEY, MB_PUBLIC_URL.

USER 65532:65532
VOLUME /data
EXPOSE 8787

# No curl in distroless: node asks /healthz itself (exempt from the Host check) on the configured port.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/nodejs/bin/node", "-e", "const p=(process.env.MB_LISTEN||'0.0.0.0:8787').split(':').pop();fetch('http://127.0.0.1:'+p+'/healthz',{signal:AbortSignal.timeout(4000)}).then(async r=>process.exit(r.status===200&&(await r.text())==='ok'?0:1),()=>process.exit(1))"]

# `docker run IMAGE admin ...` runs the admin CLI instead: the arguments replace CMD.
ENTRYPOINT ["/nodejs/bin/node", "/app/dist/index.mjs"]
CMD ["serve"]
