# PDF service image for Railway (decisions S01-16, S01-18). Build context: the repository root.
#   docker build -f apps/renderer/Dockerfile -t cq-renderer .
FROM node:24-slim AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    TURBO_TELEMETRY_DISABLED=1
RUN corepack enable pnpm
WORKDIR /repo

# Install what the service needs, bundle it, then copy its production dependencies to /out.
FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile --filter "@cq/renderer..." \
 && pnpm --filter @cq/renderer build \
 && pnpm --filter @cq/renderer deploy --prod /out

# Runtime: the bundle, its third-party dependencies and headless Chromium, run as the unprivileged node user.
FROM node:24-slim AS runtime
ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
WORKDIR /app
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /out/node_modules ./node_modules
# The Chromium build that belongs to the Playwright above, the libraries it needs, and fonts for what a
# report's own fonts do not draw (emoji and other scripts in an answer).
RUN node node_modules/playwright-core/cli.js install --with-deps --only-shell chromium \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=node:node /repo/apps/renderer/dist ./dist
USER node
CMD ["node", "--enable-source-maps", "dist/main.js"]
