# Lanx

**A business operating system for freelancers.** Proposals, contracts, projects and milestones, invoicing and payments in one connected platform, where each step feeds the next.

```
Client ─► Proposal ─accepted─► Contract ─signed─► Project ─► Milestones ─► Invoice ─paid─► Reports
                                                     └──► Expenses ───────────────────────┘
```

Freelancers usually run their business across three or four disconnected tools and re-type data between them. In Lanx, an accepted proposal drafts a contract, a signed contract creates a project, milestones generate invoices, and paid invoices flow into reports. Clients never need an account: they view, accept, sign and pay through secure public links.

This repository is the **backend API and background worker**. The web app is a separate project that consumes this API.

## Status

| Area | State |
|---|---|
| Platform (config, database, errors, HTTP, cache, queues, mail, outbox, storage, health) | ✅ Built |
| Files: presigned uploads, quarantine → processing → promote pipeline | ✅ Built |
| Authentication: email/password, Google and GitHub sign-in, refresh rotation, email verification, password reset | ✅ Built |
| Users: profile and business settings, avatars and logos | ✅ Built |
| Client management: CRUD, search, cursor pagination, archive and restore | ✅ Built |
| Proposals, contracts, projects, invoices, payments, expenses, reports, email automation | 🗓️ Planned, see the [roadmap](docs/roadmap.md) |

## Tech stack

- **[NestJS 12](https://nestjs.com)** (ESM) on the `NodeAdapter`, TypeScript
- **PostgreSQL 18** with **[Drizzle ORM](https://orm.drizzle.team)** and Drizzle Kit migrations
- **Redis** twice over: one instance for caching and rate limiting, one (`noeviction`) for **BullMQ** jobs
- **Transactional outbox** for reliable domain events, processed by a separate worker
- **S3-compatible object storage** (Cloudflare R2), with private and public buckets
- **Resend** for email
- **Zod** for validation, **Swagger/OpenAPI** for API docs
- **Vitest**, Supertest and **Testcontainers** for tests, **oxlint** and Prettier for code quality
- **NestJS Observe** for traces, errors, logs and metrics in production

## Architecture

Lanx is a modular monolith ([ADR-0001](docs/decisions/0001-modular-monolith.md)) that runs as two processes from one codebase:

- **API** (`src/main.ts`): the HTTP server.
- **Worker** (`src/worker.ts`): consumes BullMQ queues and relays the outbox (file processing, emails, maintenance jobs).

```
src/
  main.ts, app.module.ts        API entrypoint
  worker.ts, worker.module.ts   Worker entrypoint
  config/                       Typed, validated configuration
  core/                         Shared infrastructure (database, http, errors, cache,
                                queues, outbox, mail, storage, health, observability…)
  modules/                      Feature modules: auth, users, clients, files
```

The `files` module is the reference implementation that other modules copy. Every business record belongs to one owner, and every owner route is scoped to the signed-in user.

## Getting started

### Prerequisites

- Node.js **24** (see [`.nvmrc`](.nvmrc))
- Docker and Docker Compose
- An S3-compatible bucket pair for file features (see the [storage runbook](docs/runbooks/storage.md))
- A [Resend](https://resend.com) API key, or set `MAIL_TRANSPORT=log` to print emails to the console

### 1. Install and configure

```bash
git clone <your-repo-url> lanx
cd lanx
npm install
cp .env.example .env
```

Fill in `.env`. At minimum: the database credentials (`DB_USERNAME`, `DB_PASSWORD`, `DB_NAME`) and `JWT_SECRET`:

```bash
openssl rand -base64 48
```

Every variable is documented in [`.env.example`](.env.example). Google and GitHub sign-in turn on only when both the provider's client ID and secret are set.

### 2a. Run everything in Docker

```bash
docker compose up
```

This starts Postgres, both Redis instances, a one-shot `migrate` service, then the API and the worker in watch mode. The API is at `http://localhost:3000`.

### 2b. Or run the app on your machine

Start only the infrastructure in Docker, then run the API and worker locally:

```bash
docker compose up -d postgres redis redis-jobs
npm run db:migrate
npm run start:dev      # API
npm run start:worker   # worker, in a second terminal
```

When running on the host, point `DB_URL` at `localhost:5432`, `REDIS_URL` at `localhost:6379` and `JOBS_REDIS_URL` at `localhost:6380`.

## API

| URL | What |
|---|---|
| `http://localhost:3000/api/v1/...` | Versioned API routes |
| `http://localhost:3000/docs` | Swagger UI (OpenAPI) |
| `http://localhost:3000/health/live` | Liveness probe |
| `http://localhost:3000/health/ready` | Readiness probe (database and Redis) |

Owner routes need a bearer access token: sign up or sign in through `/api/v1/auth/*` and send `Authorization: Bearer <token>`. Errors use `application/problem+json`.

A [Bruno](https://www.usebruno.com) collection with a request for every endpoint is in [`lanx-api/`](lanx-api/).

## Scripts

| Command | Does |
|---|---|
| `npm run start:dev` | API in watch mode |
| `npm run start:worker` | Worker in watch mode |
| `npm run build` | Compile to `dist/` |
| `npm run start:prod` / `npm run start:worker:prod` | Run the compiled API / worker |
| `npm run db:generate` | Generate a migration from schema changes |
| `npm run db:migrate` | Apply pending migrations |
| `npm run db:studio` | Open Drizzle Studio |
| `npm run lint` | Lint with oxlint (type-aware) |
| `npm run format` | Format with Prettier |

## Testing

```bash
npm test              # unit tests
npm run test:int      # integration tests (Postgres and Redis via Testcontainers; needs Docker)
npm run test:e2e      # end-to-end tests over HTTP (needs a migrated database, Redis and storage from .env)
npm run test:cov      # coverage
```

Integration and e2e tests run against real Postgres and Redis; the database is never mocked. Before opening a PR, run `npm run lint`, `npm test` and `npm run test:int`.

## Deployment

The production [`Dockerfile`](Dockerfile) builds one image for both processes. [`docker-compose.prod.yml`](docker-compose.prod.yml) runs the `app` and `worker` services from it with `.env.production`. Migrations are not run automatically in production: run `npm run db:migrate:prod` before starting a new release.

```bash
docker build --build-arg GIT_SHA=$(git rev-parse HEAD) -t lanx .
```

Passing `GIT_SHA` tags telemetry with the release, so NestJS Observe can compare releases. See [12 — Infrastructure](docs/foundation/12-infrastructure.md) for the full picture.

## Documentation

The design is written down in [`docs/`](docs/README.md) and kept in sync with the code:

- [Product overview](docs/foundation/01-product-overview.md) and [roadmap](docs/roadmap.md)
- [Foundation](docs/foundation/): architecture, conventions, API design, data model, security, events and jobs, testing, infrastructure
- [Architecture decision records](docs/decisions/)
- [Feature TRDs and tickets](docs/features/)
- [Runbooks](docs/runbooks/)

## Contributing

1. Pick the next feature from the [roadmap](docs/roadmap.md) and write its TRD from the [templates](docs/features/_templates/).
2. Break it into tickets; one ticket is roughly one PR.
3. Change docs and code in the same PR. When they disagree, the code is the truth and the docs get fixed.

## License

Proprietary. All rights reserved.
