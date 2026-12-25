FROM node:26-bookworm-slim AS base
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/

FROM base AS runtime
ENV NODE_ENV=production
RUN npm ci --omit=dev --workspace @aegis/core --workspace @aegis/api --workspace @aegis/worker --no-audit --no-fund
COPY tsconfig.json ./
COPY db db
COPY samples samples
COPY scripts scripts
COPY packages packages
COPY apps/api apps/api
COPY apps/worker apps/worker

FROM runtime AS api
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s CMD ["node", "-e", "fetch('http://127.0.0.1:4000/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/api/src/main.ts"]

FROM docker:28-cli AS docker-cli

FROM runtime AS worker
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
CMD ["node", "apps/worker/src/main.ts"]

FROM base AS web-build
RUN npm ci --workspace @aegis/web --include-workspace-root --no-audit --no-fund
COPY apps/web apps/web
# Rewrites are fixed at build time; the API is always reachable under this name inside Compose.
ENV BUILD_STANDALONE=1 API_URL=http://api:4000 NEXT_TELEMETRY_DISABLED=1
RUN npm run build -w @aegis/web

FROM node:26-bookworm-slim AS web
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=web-build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=web-build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s CMD ["node", "-e", "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]
