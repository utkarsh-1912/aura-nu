# syntax=docker/dockerfile:1
#
# Aura self-host image. See docs/self-host.md.
#   docker build -t aura --build-arg VITE_FIREBASE_API_KEY=... (other VITE_* args) .
# VITE_* values are compiled into the browser bundle at build time, so they are build args, not runtime env.
# Server secrets (DATABASE_URL, keys) are runtime env only and never enter the image.

ARG NODE_IMAGE=node:22-bookworm-slim

# ── 1. Build: client (vite build) + server bundle (dist/server.cjs) ─────────
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ARG VITE_FIREBASE_API_KEY=""
ARG VITE_FIREBASE_AUTH_DOMAIN=""
ARG VITE_FIREBASE_PROJECT_ID=""
ARG VITE_FIREBASE_STORAGE_BUCKET=""
ARG VITE_FIREBASE_MESSAGING_SENDER_ID=""
ARG VITE_FIREBASE_APP_ID=""
ARG VITE_AUTH_PROVIDERS="google"
ARG VITE_CONTACT_EMAIL=""
ARG VITE_SENTRY_DSN=""
ARG VITE_PRICING_TEAM=""
ARG VITE_PRICING_ENTERPRISE=""
ARG VITE_PRICING_UNIT=""
ENV VITE_FIREBASE_API_KEY=$VITE_FIREBASE_API_KEY \
    VITE_FIREBASE_AUTH_DOMAIN=$VITE_FIREBASE_AUTH_DOMAIN \
    VITE_FIREBASE_PROJECT_ID=$VITE_FIREBASE_PROJECT_ID \
    VITE_FIREBASE_STORAGE_BUCKET=$VITE_FIREBASE_STORAGE_BUCKET \
    VITE_FIREBASE_MESSAGING_SENDER_ID=$VITE_FIREBASE_MESSAGING_SENDER_ID \
    VITE_FIREBASE_APP_ID=$VITE_FIREBASE_APP_ID \
    VITE_AUTH_PROVIDERS=$VITE_AUTH_PROVIDERS \
    VITE_CONTACT_EMAIL=$VITE_CONTACT_EMAIL \
    VITE_SENTRY_DSN=$VITE_SENTRY_DSN \
    VITE_PRICING_TEAM=$VITE_PRICING_TEAM \
    VITE_PRICING_ENTERPRISE=$VITE_PRICING_ENTERPRISE \
    VITE_PRICING_UNIT=$VITE_PRICING_UNIT
RUN npm run build

# ── 2. Production dependencies only (dist/server.cjs keeps packages external) ─
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# ── 3. Runtime ──────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    AURA_DATA_DIR=/app/.aura-data \
    COLLAB_DATA_DIR=/app/.collab-data
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
RUN mkdir -p /app/.aura-data /app/.collab-data && chown node:node /app/.aura-data /app/.collab-data
# Non-root: the official image ships an unprivileged "node" user (uid 1000).
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/server.cjs"]
