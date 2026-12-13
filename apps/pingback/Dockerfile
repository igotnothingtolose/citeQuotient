# pingback image for Railway (decision S01-16). Build context: the repository root.
#   docker build -f apps/pingback/Dockerfile -t cq-pingback .
FROM node:24-slim AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    TURBO_TELEMETRY_DISABLED=1
RUN corepack enable pnpm
WORKDIR /repo

# Install what the service needs, bundle it, then copy its production dependencies to /out.
FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile --filter "@cq/pingback..." \
 && pnpm --filter @cq/pingback build \
 && pnpm --filter @cq/pingback deploy --prod /out

# Runtime: the bundle and its third-party dependencies only, run as the unprivileged node user.
FROM node:24-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /repo/apps/pingback/dist ./dist
USER node
CMD ["node", "--enable-source-maps", "dist/main.js"]
