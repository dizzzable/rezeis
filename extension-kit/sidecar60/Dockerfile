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
HEALTHCHECK --interval=10s --start-period=10s --start-interval=1s --timeout=2s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1))"]
CMD ["node", "--max-old-space-size=96", "--permission", "--allow-fs-read=/app", "--allow-net", "main.mjs"]
