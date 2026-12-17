# Lanx

**A business operating system for freelancers.** Lanx brings proposals, contracts, projects and milestones, invoices, payments, expenses and reports together in one platform. Each step feeds the next.

```
Client ─► Proposal ─accepted─► Contract ─signed─► Project ─► Milestones ─► Invoice ─paid─► Reports
                                                     └──► Expenses ───────────────────────┘
```

Freelancers usually run their business across several disconnected tools and re-type the same data between them. In Lanx, an accepted proposal drafts a contract, a signed contract creates a project, milestones generate invoices, and paid invoices flow into reports. Clients never need an account: they view, accept, sign and pay through secure public links.

This repository is the **backend API and background worker**. The web app is a separate project that uses this API.

## Status

| Area | State |
|---|---|
| Platform: config, database, HTTP, errors, cache, queues, mail, outbox, storage, health, money, numbering, activity timeline, public links, PDF rendering | Built |
| Files: presigned uploads, quarantine → processing → promotion pipeline | Built |
| Authentication: email/password, Google and GitHub sign-in, refresh-token rotation, email verification and password reset with confirmation codes | Built |
| Users: profile and business settings, avatars and logos | Built |
| Clients: CRUD, search, cursor pagination, archive and restore | Built |
| Proposals: drafts, line items, milestone schedules, send and revise, public view, accept and decline, expiry, emails | Built |
| Contracts: drafts, auto-draft from an accepted proposal, list and search, send, revise and void | In progress (signing and the signed PDF are next) |
| Projects and milestones, invoices, payments, expenses, reports, email automation | Planned |

The [roadmap](docs/roadmap.md) is the source of truth for scope and order.

## Explore

| Resource | What |
|---|---|
| [API reference](https://brahimxdev.github.io/lanx-server/) | Published OpenAPI reference, rebuilt on every push to `main` |
| `http://localhost:3000/docs` | Swagger UI while running locally (disabled in production) |
| [`lanx-api/`](lanx-api/) | [Bruno](https://www.usebruno.com) collection with a request for every endpoint |

## Architecture

Lanx is a modular monolith feature modules share one codebase and one set of infrastructure. It runs as two processes built from the same image:

- **API** (`src/main.ts`) serves HTTP. It writes application state and outbox records in the same transaction.
- **Worker** (`src/worker.ts`) relays the outbox and runs BullMQ jobs: file processing, email delivery, PDF rendering, expiry and maintenance. It needs no public ingress.

```mermaid
flowchart TB
    Consumer["Web app / API client"] --> API["Lanx API<br/>NestJS 12"]
    Client["Client via public link"] --> API

    subgraph Runtime["Lanx application (one image)"]
        API
        Worker["Worker<br/>outbox relay, BullMQ, PDF (Chromium)"]
    end

    API <--> DB[("PostgreSQL 18<br/>Drizzle ORM")]
    API <--> Cache[("Redis: cache<br/>cache + rate limits")]
    API --> R2["Cloudflare R2<br/>private + public buckets"]

    DB --> Outbox["Transactional outbox"]
    Outbox --> Worker
    Worker <--> Jobs[("Redis: jobs<br/>BullMQ, noeviction")]
    Worker <--> DB
    Worker --> R2
    Worker --> Mail["Resend<br/>transactional email"]

    API -.-> Observe["NestJS Observe"]
    Worker -.-> Observe
```

**Why a transactional outbox.** If a request updates the database and publishes a queue message as two separate operations, one can succeed while the other fails. Writing the follow-up intent to an outbox table in the same transaction, then relaying it from the worker, removes that dual write. Requests never wait for slow work, and the two processes can be deployed, restarted and scaled independently.

**Why two Redis instances.** The cache uses an eviction policy, so old entries can go when memory is tight. BullMQ data must never be evicted, so jobs live in a separate instance configured with `noeviction`.

**Why two buckets.** Uploads land in a private bucket and go through quarantine → processing → promotion before anything becomes public.

### Source layout

```
src/
├── main.ts, app.module.ts        API entry point and root module
├── worker.ts, worker.module.ts   Worker entry point and root module
├── config/                       Typed, Zod-validated configuration
├── core/                         Shared infrastructure: database, http, errors, cache, queues,
│                                 outbox, mail, storage, health, money, numbering, activity,
│                                 public-links, pdf, observability…
└── modules/                      Features: auth, users, clients, files, proposals, contracts

test/                             E2E specs, Testcontainers setup, factories and fakes
lanx-api/                         Bruno collection
docs/                             Foundation docs, feature TRDs, ADRs, runbooks
docs-site/                        Page that serves the published API reference
```

## Tech stack

| Technology | Role |
|---|---|
| Node.js 24, TypeScript, ESM | Runtime and language |
| NestJS 12 on the `NodeAdapter` | Application framework |
| PostgreSQL 18, Drizzle ORM and Drizzle Kit | Database, typed queries, versioned migrations |
| Redis (two instances), BullMQ | Cache and rate limits; background jobs |
| Cloudflare R2 (S3-compatible) | Private and public object storage |
| Resend | Transactional email |
| Chromium | Server-side PDF rendering in the worker |
| Zod, Swagger / OpenAPI | Validation at the boundaries; API contract and reference |
| Vitest, Supertest, Testcontainers | Unit, integration and HTTP tests against real Postgres and Redis |
| Oxlint, Prettier | Linting and formatting |
| NestJS Observe | Traces, errors, logs and metrics in production |
| Docker, Railway | One production image; hosting |

## Getting started

### Prerequisites

- Node.js 24 (see [`.nvmrc`](.nvmrc))
- Docker with Docker Compose
- An S3-compatible bucket pair to exercise uploads (see the [storage runbook](docs/runbooks/storage.md))
- A [Resend](https://resend.com) API key, or `MAIL_TRANSPORT=log` to print emails to the logs

### 1. Clone and configure

```bash
git clone https://github.com/brahimxdev/lanx-server.git
cd lanx-server
npm install
cp .env.example .env
```

Every variable is documented in [`.env.example`](.env.example). The app does not start until these are set:

```bash
DB_USERNAME=lanx
DB_PASSWORD=change-me
DB_NAME=lanx
JWT_SECRET=                    # openssl rand -base64 48
AUTH_CODE_ENCRYPTION_KEY=      # openssl rand -base64 32
PUBLIC_LINK_ENCRYPTION_KEY=    # openssl rand -base64 32
STORAGE_ACCESS_KEY_ID=         # any non-empty value boots the app; real credentials are needed for uploads
STORAGE_SECRET_ACCESS_KEY=
MAIL_TRANSPORT=log             # or resend, with RESEND_API_KEY
```

Google and GitHub sign-in turn on only when both the provider's client ID and secret are set. Never commit `.env`.

### 2a. Run everything in Docker

```bash
docker compose up          # add -d to run in the background
```

This starts Postgres and both Redis instances, then a one-shot `migrate` service that applies migrations and seeds a dev user (`DEV_USER_EMAIL` / `DEV_USER_PASSWORD`, by default `dev@lanx.test` / `DevPassword123!`), then the API and the worker in watch mode. The API is at `http://localhost:3000`.

```bash
docker compose logs -f app worker   # follow logs
docker compose down                 # stop
docker compose down -v              # stop and delete local database and Redis data
```

### 2b. Or run the API and worker on your machine

```bash
docker compose up -d postgres redis redis-jobs
npm run db:migrate
npm run db:seed:dev
npm run start:dev       # API
npm run start:worker    # worker, in a second terminal
```

On the host, point the connection variables at the published ports (Compose sets container addresses itself):

| Variable | Value |
|---|---|
| `DB_URL` | `postgres://<DB_USERNAME>:<DB_PASSWORD>@localhost:5432/<DB_NAME>` |
| `REDIS_URL` | `redis://localhost:6379` |
| `JOBS_REDIS_URL` | `redis://localhost:6380` |

## Using the API

| URL | What |
|---|---|
| `/api/v1/...` | Versioned owner routes |
| `/api/v1/public/...` | Token-based public routes for clients (view, accept, decline), with their own rate limit |
| `/docs` | Swagger UI, outside production only |
| `/health/live` | Liveness probe |
| `/health/ready` | Readiness probe: fails only when Postgres is down; a Redis outage reports degraded (the cache and throttler fail open, the outbox holds events) |

Sign up or sign in through `/api/v1/auth/*`, then send the access token as `Authorization: Bearer <token>`. Errors use `application/problem+json`.

To use the [Bruno collection](lanx-api/), open `lanx-api/` in Bruno and pick an environment. Keep tokens and secrets in an untracked local environment, not in committed files.

## Scripts

| Command | Does |
|---|---|
| `npm run start:dev` / `npm run start:worker` | API / worker in watch mode |
| `npm run start:debug` / `npm run start:worker:debug` | Same, with the debugger attached |
| `npm run build` | Compile to `dist/` |
| `npm run start:prod` / `npm run start:worker:prod` | Run the compiled API / worker |
| `npm run db:generate` | Generate a migration from schema changes |
| `npm run db:migrate` | Apply pending migrations (development) |
| `npm run db:migrate:prod` | Apply migrations from the compiled output (production) |
| `npm run db:seed:dev` | Seed the dev user |
| `npm run db:check` | Check migration consistency |
| `npm run db:studio` | Open Drizzle Studio |
| `npm run openapi:export -- <file>` | Build and write the OpenAPI document to `<file>` (needs Redis and the required env) |
| `npm run smoke:storage` | Smoke-test presigned uploads against the configured bucket |
| `npm run lint` | Lint with Oxlint |
| `npm run typecheck` | Type-check without emitting |
| `npm run format` | Format with Prettier |

## Testing

```bash
npm test              # unit tests
npm run test:watch    # unit tests in watch mode
npm run test:int      # integration tests: Postgres and Redis through Testcontainers (needs Docker)
npm run test:e2e      # HTTP tests against the full app (needs a migrated database, Redis and storage config from .env)
npm run test:cov      # coverage
```

Integration and e2e tests run against real Postgres and Redis. The database and queues are never mocked.

Before opening a pull request:

```bash
npm run lint && npm run typecheck && npm test && npm run test:int && npm run build
```

## Deployment

The production [`Dockerfile`](Dockerfile) is a multi-stage Node.js 24 build. It produces one non-root image that includes Chromium for PDF rendering and is used by both processes:

- API: `node dist/main.js`
- Worker: `node dist/worker.js`

Migrations are a release step and never run automatically. Run `npm run db:migrate:prod` (`node dist/core/database/migrate.js`) before starting a new version, and keep them compatible with rolling deploys, because rolling back code does not roll back the schema.

Pass the commit so telemetry in NestJS Observe is tagged with the release:

```bash
docker build --build-arg GIT_SHA="$(git rev-parse HEAD)" -t lanx-server .
```

For a self-managed setup, [`docker-compose.prod.yml`](docker-compose.prod.yml) runs `app` and `worker` from that image with `.env.production`, against external Postgres, Redis, storage and email. Production runs on Railway as separate API and worker services with Postgres and two Redis instances. See the [Railway runbook](docs/runbooks/deploy-railway.md) and [12 — Infrastructure](docs/foundation/12-infrastructure.md).

## Security and operations

- Never commit `.env`, production credentials, signing keys or tokens.
- Keep the worker private; it needs no public HTTP ingress.
- Keep the jobs Redis separate from the cache Redis, with `noeviction`.
- Keep files that aren't meant to be public in the private bucket.
- Rotate the public link key by moving the old value to `PUBLIC_LINK_ENCRYPTION_KEY_PREVIOUS`, so links already sent keep working.
- `/health/ready` checks dependencies. It is not a substitute for monitoring: production errors, traces and regressions are in NestJS Observe.

## License

Proprietary. All rights reserved.
