FROM registry.access.redhat.com/hi/nodejs:latest AS base

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN npm install -g corepack@latest && corepack enable

# ---- deps ----
FROM base AS deps
USER root
WORKDIR /app

RUN npm install -g pnpm@${PNPM_VERSION}

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# ---- builder ----
FROM base AS builder
USER root
WORKDIR /app

RUN npm install -g pnpm@${PNPM_VERSION}

COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
ENV DOCKER_BUILD=1
RUN pnpm build

# ---- runner ----
FROM base AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

# Copy the standalone server and static assets produced by output: "standalone".
# The Hummingbird base has no adduser/addgroup — use its built-in non-root
# uid 65532 ("container user") instead of creating one.
COPY --from=builder /app/.next/standalone ./
COPY --from=builder --chown=65532:0 /app/.next/static ./.next/static
COPY --from=builder --chown=65532:0 /app/public ./public

USER 65532

EXPOSE 3000

CMD ["node", "server.js"]
