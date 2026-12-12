# 03 — Tech Stack

> NestJS in this project is newer than most AI training data. Before adding a library, check whether Nest ships a first-party package for it: `https://docs.nestjs.com/llms.txt`.

## Runtime and language

| Concern | Choice | Notes |
|---|---|---|
| Runtime | **Node.js 24 LTS** | Move to the next LTS when dependencies support it. |
| Language | **TypeScript**, `strict: true` | No `any` without a comment explaining why. |
| Module system | **ESM only** | Relative imports end in `.js`. Use `import.meta.dirname`, not `__dirname`. |
| Framework | **NestJS** | |
| HTTP adapter | **`NodeAdapter`** from `@nestjs/platform-node` | See the HTTP performance page in the Nest docs. |
| Package manager | **npm** | `package-lock.json` committed. |

## Application packages

| Concern | Package | Notes |
|---|---|---|
| Config | `@nestjs/config` | Env validated with a **Zod** schema at boot. The app refuses to start on invalid config. |
| Validation | **Zod** + `StandardSchemaValidationPipe` | `@Body({ schema })`, `@Param('id', { schema })`. No `class-validator`. |
| Database | **PostgreSQL 18** + **Drizzle ORM** via `@nestjs/drizzle` | `drizzle-kit` for migrations. Postgres 18 gives native `uuidv7()`. Drizzle v1 (`drizzle-orm` and `drizzle-kit` pinned to the same exact rc, no `^`, until v1 is GA). |
| Auth | `@nestjs/authentication` | JWT access tokens, opaque rotating refresh tokens, Google/GitHub OIDC presets, email verification, password reset. Passwords hashed with scrypt. |
| Authorization | `@nestjs/authorization` | Single-owner model; see [08 — Security](./08-security.md). |
| Rate limiting | `@nestjs/throttler` | Redis storage so limits hold across instances. |
| Queues | **BullMQ** via `@nestjs/bullmq` + **Redis** | Redis must run with `maxmemory-policy noeviction`. `ioredis` is the Redis client; it is an optional peer of BullMQ 6, so it is a direct dependency. |
| Domain events | `@nestjs/outbox` (`PostgresOutboxStore`, Drizzle executor) | Transactional outbox, at-least-once delivery, per-consumer inbox for de-duplication. Pinned exactly. Its `nest_outbox` schema is created by a drizzle-kit custom migration, with `migrate: false` in every environment. See [09 — Events and jobs](./09-events-and-jobs.md). |
| Scheduled jobs | `@nestjs/schedule` + `@nestjs/locks` | The lock ensures each scheduled job runs on one worker instance. Locks live in Postgres (`PostgresLockStore`, [ADR-0012](../decisions/0012-postgres-lock-store.md)). |
| Idempotency | `@nestjs/idempotency` | `Idempotency-Key` header on money-affecting POSTs. |
| Resilience | `@nestjs/resilience` | Retries, timeouts and circuit breakers around Bachs (reads only; the Bachs SDK must not retry writes), Resend and R2 calls. |
| Webhooks (inbound) | `@nestjs/webhooks` + `@bachs/sdk` `constructEvent` signature check | Raw body required. |
| Email | `@nestjs/mail` with `ResendTransport` | `LogMailTransport` or `FileMailTransport` in dev, `InMemoryMailTransport` in tests. |
| File storage | `@nestjs/storage`, two `S3Disk` disks, `private` (default) and `public` | On any S3-compatible store via `STORAGE_*` env (R2 today). `InMemoryDisk` in tests. See [ADR-0013](../decisions/0013-two-buckets-quarantine-pipeline.md) and the [storage runbook](../runbooks/storage.md). |
| File processing (worker) | `sharp`, `file-type`, `pdf-lib` | `file-type` sniffs the real type from magic bytes. `sharp` (libvips) decodes and re-encodes every uploaded image, applying EXIF orientation and dropping metadata, with a 50-megapixel input cap. `pdf-lib` checks that receipt PDFs parse and aren't encrypted. Loaded only in the worker (`core/storage/processing`). sharp ships prebuilt binaries; the `node:24-alpine` image needs the musl ones (`@img/sharp-linuxmusl-*`, kept in `package-lock.json`). See the Files TRD §7. |
| Payments | **Bachs** via `@bachs/sdk` (Node 22+), **Bachs Connect** direct charges | See [ADR-0010](../decisions/0010-bachs-connect-direct-charges.md) and [10 — Integrations](./10-integrations.md#bachs-connect-payments). |
| PDF | HTML templates → headless **Chromium** (Playwright) in the worker | See [ADR-0009](../decisions/0009-pdf-generation.md). |
| API docs | `@nestjs/swagger` | OpenAPI at `/docs` in non-production environments. |
| Health | `@nestjs/terminus` | `/health/live`, `/health/ready`. |
| Observability | **NestJS Observe** (`@nestjs/observe`) | Traces, errors, logs, metrics. Set up via `npx @nestjs/observe link`. |
| IDs | **UUIDv7** | Time-ordered, generated in Postgres by default. |

## Tooling

| Concern | Choice |
|---|---|
| Tests | **Vitest** (`vi.fn()`, not `jest.fn()`) + **Testcontainers** for Postgres and Redis |
| Lint and format | oxlint (type-aware) + Prettier |
| Containers | Docker, Docker Compose for local dev |
| CI | GitHub Actions (`.github/workflows/ci.yml`: lint → typecheck → env check → unit + coverage → integration + e2e → build image → `npm audit`) |

## Adding a dependency

A new runtime dependency needs, in the PR description:

1. Why a Nest first-party package or the existing stack doesn't cover it.
2. Maintenance status (last release, weekly downloads, open security issues).
3. An ADR if it changes how a cross-cutting concern works (auth, data access, queues, money, files).
