# syntax=docker/dockerfile:1

FROM node:24-slim AS build

WORKDIR /app

COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci

COPY tsconfig.base.json eslint.config.ts ./
COPY drizzle.config.ts ./
COPY shared/ shared/
COPY server/ server/
COPY client/ client/
RUN npm run build --workspace shared \
    && npm run build --workspace server \
    && npm run build --workspace client

RUN npm prune --omit=dev

FROM node:24-slim

ENV NODE_ENV=production

WORKDIR /app

COPY --from=build /app/node_modules ./node_modules
# Workspace symlinks need package.json exports alongside compiled output.
COPY --from=build /app/shared/package.json ./shared/package.json
COPY --from=build /app/shared/dist ./shared/dist
COPY --from=build /app/server/package.json ./server/package.json
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/client/dist ./client/dist
# Preserve the migrator's relative server/dist/db -> server/drizzle-postgresql path.
COPY --from=build /app/server/drizzle-postgresql ./server/drizzle-postgresql
COPY --from=build /app/server/installation ./server/installation
COPY --chmod=755 docker/entrypoint.sh /entrypoint.sh

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/entrypoint.sh"]
