FROM node:26-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/ui/package.json packages/ui/

FROM dependencies AS build
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run typecheck && npm run lint && \
    ./node_modules/.bin/tsc -p services/alerts && npm --prefix services/alerts run check && \
    npm run build

FROM dependencies AS runtime-deps
RUN npm ci --workspace=apps/api --omit=dev --ignore-scripts --no-audit --no-fund
COPY services/alerts/package*.json services/alerts/
RUN npm --prefix services/alerts ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:26-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=runtime-deps /app/ ./
COPY --from=build /app/apps/api/dist/server.mjs apps/api/dist/
COPY --from=build /app/apps/web/dist apps/web/dist/
COPY LICENSE ./
COPY db/migrations db/migrations/
COPY services/alerts/src services/alerts/src/
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=6s --start-period=45s --retries=3 \
  CMD ["node","-e","fetch('http://127.0.0.1:8080/healthz',{signal:AbortSignal.timeout(4500)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","apps/api/dist/server.mjs"]
