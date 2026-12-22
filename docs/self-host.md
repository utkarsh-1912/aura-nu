# Self-hosting Aura

Status: 2026-12-22. Files: `Dockerfile`, `docker-compose.yml`, `.dockerignore`, `.env.example`.

The image builds the client (`vite build`) and the server bundle (`dist/server.cjs`) and runs `node dist/server.cjs` with
`NODE_ENV=production` as the unprivileged `node` user. In production mode the server serves the built client from `dist/`
(`serveDist` in `server/httpPerf.ts`: hashed assets cached for a year, HTML shell and service worker `no-cache`, SPA
fallback for every non-API path) and attaches the realtime collaboration WebSocket host on the same port.

> The Docker files were written and reviewed but not built in the environment they were authored in. Run the smoke
> test in "First start" before relying on them.

## Requirements

- Docker with Compose v2, or Node 22 and Postgres 14+ if you run it without containers.
- A Firebase project (sign-in is always Firebase Authentication, also when self-hosting).
- A domain with TLS in front of the container (any reverse proxy: Caddy, nginx, Traefik, a cloud load balancer). The
  proxy must pass WebSocket upgrades on `/collab` for live co-editing.

## Firebase project setup

1. Create a project at console.firebase.google.com. Add a **Web app**; copy its config values into the `VITE_FIREBASE_*`
   variables.
2. Authentication > Sign-in method: enable the providers you list in `VITE_AUTH_PROVIDERS` (for example Google, GitHub,
   Email/Password).
3. Authentication > Settings > **Authorized domains**: add your Aura domain.
4. Set `FIREBASE_PROJECT_ID` (server) to the same project id. The server verifies every ID token against that project.
5. Optional SAML/OIDC single sign-on needs Identity Platform (Blaze plan). See `docs/sso.md`.

## First start (Docker Compose)

```sh
cp .env.example .env
# edit .env: VITE_FIREBASE_*, FIREBASE_PROJECT_ID, POSTGRES_PASSWORD, SHARE_LINK_SECRET, COLLAB_ALLOWED_ORIGINS, ...
docker compose up -d --build
docker compose ps                     # app should become "healthy"
curl -fsS http://localhost:3000/api/health
```

Compose starts `postgres:16` with a named volume `pgdata` and the app once Postgres is healthy. It sets
`DATABASE_URL=postgresql://aura:${POSTGRES_PASSWORD}@postgres:5432/aura?sslmode=disable` for the app, overriding any
`DATABASE_URL` in `.env`. The `aura_*` tables are created and migrated automatically on first connect.

`VITE_*` values are compiled into the browser bundle, so they are **build arguments**: change one, then rebuild with
`docker compose up -d --build`. Server variables are read at start; change one and run `docker compose up -d`.

Without Compose:

```sh
docker build -t aura --build-arg VITE_FIREBASE_API_KEY=... --build-arg VITE_FIREBASE_PROJECT_ID=... .
docker run -d -p 3000:3000 --env-file .env -e DATABASE_URL='postgresql://...' aura
```

## Environment variables

From `.env.example`, plus the integration variables in `docs/integrations.md`. "Build" = needed at image build time.

| Variable | When | Purpose |
|---|---|---|
| `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID` | Build, required | Firebase web app config (public values, not secrets) |
| `VITE_AUTH_PROVIDERS` | Build | Comma-separated providers on the sign-in page, e.g. `google,github`; add `sso` for SAML/OIDC |
| `VITE_CONTACT_EMAIL` | Build | Address shown on contact, sales and security pages |
| `VITE_SENTRY_DSN` | Build, optional | Browser error reporting |
| `VITE_PRICING_TEAM`, `VITE_PRICING_ENTERPRISE`, `VITE_PRICING_UNIT` | Build, optional | Price strings for the pricing page; unset shows "Contact sales" |
| `DATABASE_URL` | Required | Postgres URL. Compose sets it. TLS is used unless the URL is localhost or has `sslmode=disable` |
| `PG_POOL_SIZE` | Optional | Connections per instance (default 5) |
| `FIREBASE_PROJECT_ID` | Required | Project whose ID tokens the server accepts |
| `SENTRY_DSN` | Optional | Server error reporting |
| `AURA_LOG_LEVEL` | Optional | `debug`, `info`, `warn`, `error`, `silent` |
| `PORT` | Optional | Listen port (image default 3000) |
| `GEMINI_API_KEY` | Optional | Google Gemini for AI features |
| `AURA_LLM_BASE_URL`, `AURA_LLM_API_KEY`, `AURA_LLM_MODEL`, `AURA_EMBED_MODEL` | Optional | Any OpenAI-compatible server (vLLM, Ollama, LM Studio, llama.cpp), including one you host |
| `AURA_AI_POLICY` | Optional | Default AI policy: `cloud-allowed`, `self-host-only`, `local-only` |
| `SHARE_LINK_SECRET` | Recommended | HMAC secret for share links, 16+ chars; unset disables link endpoints |
| `COLLAB_ALLOWED_ORIGINS` | Recommended | Comma-separated exact origins allowed to open collaboration sockets, e.g. `https://notes.example.com` |
| `COLLAB_DATA_DIR`, `AURA_DATA_DIR` | Development only | File storage roots; Postgres is used in production |
| `SCIM_BASE_URL` | Optional | Public SCIM base for `meta.location` |
| `AURA_RATE_LIMIT_DISABLED` | Development only | Ignored in production |
| `INTEGRATIONS_ENCRYPTION_KEY` (+ `_PREVIOUS`) | Optional | 32-byte key sealing integration credentials; required for connectors that store secrets |
| `AURA_PUBLIC_URL` | Optional | Public https origin; needed for OAuth integrations and billing return URLs |
| `GOOGLE_OAUTH_*`, `SLACK_CLIENT_*`, `MICROSOFT_OAUTH_*` | Optional | OAuth integrations (see `docs/integrations.md`) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_TEAM`, `STRIPE_PRICE_ENTERPRISE` | Optional | Online billing (see `docs/handoff/billing.md`); most self-hosters leave these unset |
| `STRIPE_API_VERSION`, `STRIPE_WEBHOOK_TOLERANCE_SEC`, `STRIPE_AUTOMATIC_TAX` | Optional | Billing tuning |
| `POSTGRES_PASSWORD` | Compose | Password for the bundled Postgres |
| `AURA_HTTP_PORT` | Compose | Host port mapped to the app (default 3000) |

Generate secrets with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.

## Region choice and data residency

All application data is in the Postgres database, so the region of your data is where that database runs:

- **Bundled Postgres:** the host or cluster you run Compose on. Put the volume on storage in the region you need.
- **Managed Postgres** (Neon, a cloud provider's Postgres): create the database in your region and point `DATABASE_URL`
  at it (remove the Compose override or drop the `postgres` service). For Neon, use the pooled URL with `sslmode=require`.
- Firebase Authentication holds account identity (email, sign-in providers) under the Firebase project's settings.
- AI providers and integrations you enable process data in their own regions. Set `AURA_AI_POLICY=self-host-only` or
  `local-only` and use a self-hosted `AURA_LLM_BASE_URL` to keep note text inside your network.

## Backups

The `pgdata` volume holds everything stored server-side. Back it up with `pg_dump`:

```sh
docker compose exec -T postgres pg_dump -U aura -d aura -Fc > aura-$(date +%F).dump
```

Restore into an empty database:

```sh
docker compose exec -T postgres pg_restore -U aura -d aura --clean --if-exists < aura-YYYY-MM-DD.dump
```

Run backups on a schedule, keep copies off the host, and test a restore. Browsers also keep an offline copy of each
user's notes, but do not treat that as a backup.

## Upgrades

```sh
docker compose exec -T postgres pg_dump -U aura -d aura -Fc > pre-upgrade.dump   # always back up first
git pull
docker compose up -d --build
docker compose logs -f app
```

Schema migrations run automatically when the server connects to Postgres. To roll back, check out the previous version,
rebuild, and restore `pre-upgrade.dump` if the new version changed the schema. Upgrading Postgres major versions
(for example 16 to 17) needs a dump and restore; do not just change the image tag.

## Operations notes

- Health: `GET /api/health` (used by the image `HEALTHCHECK`). It reports `database: "postgres"` when connected.
- Logs are JSON lines on stdout: `docker compose logs app`.
- Without `DATABASE_URL` the production server exits at start. If the database is unreachable at start, the server keeps
  running but answers 503 on the API (it does not reconnect later): fix the database, then `docker compose restart app`.
  Compose avoids this at boot by waiting for the Postgres healthcheck.
- Rate-limit counters are per process; one container means one counter set.
