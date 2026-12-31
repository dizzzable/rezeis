FROM postgres:18-alpine AS db
COPY --chmod=0644 init-db.sh /docker-entrypoint-initdb.d/10-sidecar.sh

FROM node:26-alpine AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:26-alpine AS api
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY main.mjs database.mjs service.mjs ./
USER node
EXPOSE 8080
CMD ["node", "--max-old-space-size=96", "--permission", "--allow-fs-read=/app", "--allow-fs-read=/run/secrets", "--allow-net", "main.mjs"]
