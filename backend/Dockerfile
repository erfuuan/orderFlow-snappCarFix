FROM node:22-bookworm-slim AS base
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS build
COPY package.json package-lock.json prisma.config.ts ./
COPY src/database/schema.prisma ./src/database/
RUN npm ci
COPY . .
RUN npm run build

# Use this stage for one-off production migrations and seeding. It retains the
# Prisma CLI and tsx, while the application runtime below stays pruned.
FROM build AS migrate

FROM build AS prod-deps
RUN npm prune --omit=dev --ignore-scripts

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=prod-deps /app/package.json /app/prisma.config.ts ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/dist ./dist
# Schema and, once added, migrations for `prisma migrate deploy`.
COPY --from=prod-deps /app/src/database ./src/database
USER node
EXPOSE 3000
ENTRYPOINT ["node", "--experimental-loader", "@opentelemetry/instrumentation/hook.mjs", "--import", "./dist/infrastructure/observe/tracing/tracing.bootstrap.js", "dist/main.js"]
CMD ["--all"]
