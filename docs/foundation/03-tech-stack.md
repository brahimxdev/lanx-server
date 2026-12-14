# 03 — Tech Stack

> NestJS in this project is newer than most AI training data. Before adding a library, check whether Nest ships a first-party package for it: `https://docs.nestjs.com/llms.txt`.

## Runtime and language

| Concern | Choice | Notes |
|---|---|---|
| Runtime | **Node.js 24 LTS** | `.nvmrc` pins `v24.15.0`. Docker images use `node:24-alpine`. |
| Language | **TypeScript 6**, `strict: true` | No `any` without a comment explaining why. |
| Module system | **ESM only** (`"type": "module"`) | Relative imports end in `.js`. Use `import.meta.dirname`, not `__dirname`. |
| Framework | **NestJS 12** | |
| HTTP adapter | **`NodeAdapter`** from `@nestjs/platform-node` | Query strings parsed with `qs`. See the HTTP performance page in the Nest docs. |
| Build | `nest build` (tsc) | Copies migrations into `dist/` (`nest-cli.json` assets). |
| Package manager | **npm** | `package-lock.json` committed. |

## Application packages

**Built** = installed and used. **Planned** = decided, not installed yet; the named feature adds it.

| Concern | Package | Status | Notes |
|---|---|---|---|
| Config | `@nestjs/config` | Built | One `registerAs` namespace per concern, each with its own Zod schema, validated at boot by `parseEnv`. The process exits on invalid config. See [04](./04-code-conventions.md#configuration). |
| Validation | **Zod 4** + `StandardSchemaValidationPipe` | Built | `@Body({ schema })`, `@Param('id', { schema })`. No `class-validator`. |
| Database | **PostgreSQL 18** + **Drizzle ORM v1** via `@nestjs/drizzle` | Built | `node-postgres` driver (`pg`). `drizzle-kit` for migrations. Postgres 18 gives native `uuidv7()`. `drizzle-orm` and `drizzle-kit` are `^1.0.0-rc.6`: keep them on the same version. |
| Domain events | `@nestjs/outbox` `1.0.0` (exact pin) | Built | `PostgresOutboxStore` with the Drizzle executor, `migrate: false`. Its `nest_outbox` schema is a committed custom migration. See [09](./09-events-and-jobs.md). |
| Queues | **BullMQ 6** via `@nestjs/bullmq` + `ioredis` | Built | A dedicated jobs Redis (`JOBS_REDIS_URL`) with `maxmemory-policy noeviction`. `ioredis` is an optional peer of BullMQ 6, so it is a direct dependency. Typed wrappers in `core/queues`. |
| Scheduled jobs | BullMQ job schedulers | Built | `QueueProducer.schedule()`, upserted when the worker boots. One job per tick across instances, so no lock library ([ADR-0014](../decisions/0014-bullmq-job-schedulers.md)). |
| Cache | `@nestjs/cache-manager` + `cache-manager` 7 + `@keyv/redis` | Built | `CacheService` (`core/cache`) adds Zod-validated reads, timeouts and a circuit breaker. |
| Email | `@nestjs/mail` | Built | `ResendTransport` or `LogMailTransport`, chosen by `MAIL_TRANSPORT`. Templates are `Mailable` classes. Sent only from the worker's `mail` queue. |
| File storage | `@nestjs/storage`, two `S3Disk` disks, `private` (default) and `public` | Built | On any S3-compatible store via `STORAGE_*` env (R2 today). See [ADR-0013](../decisions/0013-two-buckets-quarantine-pipeline.md) and the [storage runbook](../runbooks/storage.md). |
| File processing (worker) | `sharp`, `file-type`, `pdf-lib` | Built | `file-type` sniffs the real type from magic bytes. `sharp` (libvips) decodes and re-encodes every uploaded image, applying EXIF orientation and dropping metadata, with a 50-megapixel input cap. `pdf-lib` checks that receipt PDFs parse and aren't encrypted. Loaded only in the worker (`core/storage/processing`). The `node:24-alpine` image needs sharp's musl binaries (`@img/sharp-linuxmusl-*`, kept in `package-lock.json`). See the [Files TRD §7](../features/01-files/trd.md#7-events-and-jobs). |
| IDs | **UUIDv7** | Built | Generated in Postgres (`default uuidv7()`). When the id is needed before the insert (to build a storage key), the repository asks Postgres for one (`FilesRepository.newId`). |
| Auth | `@nestjs/authentication` | Built — 02 | JWT access tokens, opaque rotating refresh tokens, Google/GitHub OIDC presets, email verification, password reset. Passwords use the package default, scrypt; see [08](./08-security.md#authentication). |
| Authorization | `@nestjs/authorization` | Planned — 03 onwards, when a policy first exists | Single-owner model: ownership is enforced in services today; see [08 — Security](./08-security.md). |
| Rate limiting | `@nestjs/throttler` 6 | Built | `ThrottlingModule` in `core/http`: a global guard and `RedisThrottlerStorage` on the cache Redis (`REDIS_URL`), so limits hold across instances. Fails open when Redis is down. Sets in `core/http/throttling.ts`. |
| Idempotency | `@nestjs/idempotency` 1 | Built | `IdempotencyCoreModule` in `core/idempotency`: `DrizzleIdempotencyStore` on Postgres (`idempotency_keys`), scoped to `req.user.id`, pruned hourly. `Idempotency-Key` on money-affecting and sending POSTs; see [05 — Idempotency](./05-api-design.md#idempotency). |
| Resilience | `@nestjs/resilience` | Planned — 08 | Retries, timeouts and circuit breakers around Bachs reads. Today, timeouts are set per client (storage 30 s, queue producer 2 s, cache 150 ms) and retries are BullMQ's. |
| Webhooks (inbound) | `@nestjs/webhooks` + `@bachs/sdk` `constructEvent` | Planned — 08 | Raw body required. |
| Payments | **Bachs** via `@bachs/sdk`, **Bachs Connect** direct charges | Planned — 08 | See [ADR-0010](../decisions/0010-bachs-connect-direct-charges.md) and [10 — Integrations](./10-integrations.md#bachs-connect-payments). |
| PDF | HTML templates → headless **Chromium** (Playwright) in the worker | Planned — 05 | See [ADR-0009](../decisions/0009-pdf-generation.md). |
| API docs | `@nestjs/swagger` 12 | Built | `setupOpenApi` in `core/http/openapi.ts`: `/docs` and `/docs-json` outside production, Zod schemas converted natively (no converter). See [05 — OpenAPI](./05-api-design.md#openapi). |
| Health | `@nestjs/terminus` 12 | Built | `/health/live`, `/health/ready` on the api (`core/health`); readiness gated on Postgres only. See [12 — Health checks](./12-infrastructure.md#health-checks-nestjsterminus). |
| Observability | **NestJS Observe** (`@nestjs/observe`) 0.3 | Built | Traces, errors, jobs, metrics in both processes; trace id = `X-Request-Id`. JSON logs outside development. See [12 — Observability](./12-infrastructure.md#observability). |

## Tooling

| Concern | Choice | Status |
|---|---|---|
| Tests | **Vitest 4** (`vi.fn()`, not `jest.fn()`) + **Testcontainers** (`@testcontainers/postgresql`) | Built. Three configs: unit, integration, e2e ([11](./11-testing-strategy.md)). |
| Lint | oxlint, type-aware (`npm run lint`) | Built |
| Format | Prettier (`npm run format`) | Built |
| Scripts | `tsx` for TypeScript scripts (`db:migrate`, `smoke:storage`) | Built |
| Containers | Docker, Docker Compose for local development | Built |
| CI | GitHub Actions: lint → typecheck → unit + coverage → integration + e2e → build image → `npm audit` | Planned — 00 remainder (no `.github/` yet) |

## Adding a dependency

A new runtime dependency needs, in the PR description:

1. Why a Nest first-party package or the existing stack doesn't cover it.
2. Maintenance status (last release, weekly downloads, open security issues).
3. An ADR if it changes how a cross-cutting concern works (auth, data access, queues, money, files).
