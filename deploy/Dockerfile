# Builds three images: app (API and worker), migrate and web. The build context is the root of the repository.

FROM node:24.24.0-trixie-slim AS packages
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
COPY packages/shared/package.json packages/shared/
COPY packages/sdk/package.json packages/sdk/
COPY examples/demo-app/package.json examples/demo-app/
COPY e2e/package.json e2e/

FROM packages AS build
RUN npm ci --ignore-scripts
COPY backend backend
COPY frontend frontend
COPY packages packages
RUN npm run build -w packages/shared \
  && npm run db:generate -w backend \
  && npm run build -w backend -w frontend

# The optional packages are left out too, because the Prisma command line would come with them.
FROM packages AS app-packages
RUN npm ci --omit=dev --omit=optional --ignore-scripts -w backend

FROM node:24.24.0-trixie-slim AS app
ENV NODE_ENV=production
# A process cannot end during a name lookup, which could otherwise take 10 seconds for a server that is gone.
ENV RES_OPTIONS="timeout:1 attempts:2"
WORKDIR /app
COPY --from=app-packages /app ./
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/backend/dist backend/dist
WORKDIR /app/backend
USER node
EXPOSE 3000
# The worker runs from the same image with the command: node dist/worker.js
CMD ["node", "dist/server.js"]

FROM packages AS migrate
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
# Prisma is an optional package of its client, so it is still there without the development packages.
# Its install script downloads the migration engine, which must not wait until the container runs.
RUN npm ci --omit=dev --ignore-scripts -w backend && npm rebuild @prisma/engines
COPY backend/prisma.config.ts backend/
COPY backend/prisma backend/prisma
WORKDIR /app/backend
USER node
CMD ["../node_modules/.bin/prisma", "migrate", "deploy"]

FROM caddy:2.11.9-alpine AS web
# Ports below 1024 are not used, and a file with this capability cannot start in a container without it.
RUN setcap -r /usr/bin/caddy \
  && adduser -D -H -u 1000 caddy \
  && chown -R caddy /data /config
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/frontend/dist /srv
USER caddy
EXPOSE 8080 8443
