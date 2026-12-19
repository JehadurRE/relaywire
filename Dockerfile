FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY scripts ./scripts
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @relaywire/dashboard build
RUN pnpm --filter @relaywire/core build
RUN pnpm --filter @relaywire/server build
RUN pnpm --filter relaywire build

FROM node:22-bookworm-slim
WORKDIR /app
RUN corepack enable
ENV NODE_ENV=production
COPY --from=build /app /app
EXPOSE 8787
VOLUME ["/data"]
CMD ["node", "packages/cli/dist/index.js", "dev"]
