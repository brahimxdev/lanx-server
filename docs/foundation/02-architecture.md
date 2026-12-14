# 02 — Architecture

## Style: modular monolith, two processes

Lanx is **one NestJS codebase** built into **one Docker image**, run as **two processes**:

| Process | Entrypoint | Root module | Responsibilities |
|---|---|---|---|
| **api** | `src/main.ts` | `src/app.module.ts` | HTTP API. Writes data and outbox messages, enqueues jobs. Never does slow work inline. Planned: public routes, Bachs webhooks. |
| **worker** | `src/worker.ts` | `src/worker.module.ts` | Outbox relay and event handlers, BullMQ processors and job schedulers. Today: mail, file processing, file, outbox, idempotency and auth maintenance. Planned: PDF, invoicing, payments sync and reconciliation, reminders. |

A third command, `src/core/database/migrate.ts`, applies migrations as a one-off before either process starts.

Both processes scale horizontally. The api is stateless. Worker instances coordinate through the outbox's leases, BullMQ, and BullMQ job schedulers that create one job per tick across all instances ([ADR-0014](../decisions/0014-bullmq-job-schedulers.md)).

Rationale and alternatives: [ADR-0001](../decisions/0001-modular-monolith.md).

### What each process loads

Core modules take a role, `forRoot("api" | "worker")`, and wire only what that process needs:

| Module | api | worker |
|---|---|---|
| `AppConfigModule` (all config namespaces) | ✓ | ✓ |
| `TimeModule` (`Clock`) | ✓ | ✓ |
| `HttpCoreModule` (request ID, validation pipe, dev owner guard) | ✓ | — |
| `ThrottlingModule` (rate limits: `AppThrottlerGuard` + Redis storage), imported after `HttpCoreModule` | ✓ | — |
| `ErrorsModule` (problem+json filter) | ✓ | — |
| `DatabaseModule.forRoot(role)` | ✓ (`application_name` `lanx:api`) | ✓ (`lanx:worker`) |
| `AppCacheModule.forRoot(role)` | ✓ | ✓ |
| `QueueCoreModule.forRoot(role)` | ✓ producers fail fast when Redis is down | ✓ blocking connection, plus `CompletedJobs` |
| `OutboxCoreModule.forRoot(role)` | `DomainEvents` only | relay, handlers, `outbox-maintenance` queue |
| `AppStorageModule.forRoot(role)` | `private` disk only | `private` + `public` disks |
| Mail | `MailModule` (enqueue only) | `MailWorkerModule` (transport + processor) |
| Files | `FilesModule` (controller, service) | `FilesWorkerModule` (adds handlers, processors, scheduler, `FileProcessingService`, `FilesMaintenanceService`, and exports `SystemFilesService`) |

## System context

```mermaid
flowchart LR
  F[Freelancer<br/>web app] -->|bearer JWT + refresh cookie| API
  C[Client<br/>public pages] -.->|public token (planned)| API
  Bachs -.->|webhooks (planned)| API

  subgraph Lanx
    API[api process]
    W[worker process]
  end

  API --> PG[(PostgreSQL)]
  W --> PG
  API --> RC[(Redis: cache)]
  W --> RC
  API --> RJ[(Redis: jobs)]
  W --> RJ
  API -->|presign, stat, delete| R2P[(Private bucket)]
  W --> R2P
  W -->|promote verified images| R2U[(Public bucket + CDN)]
  F -.->|presigned PUT / GET| R2P
  C -.->|avatars, logos| R2U
  W -->|send| Resend
  API -.->|checkout sessions (planned)| Bachs
  W -.->|sync + reconcile (planned)| Bachs
```

| Dependency | Used for | Status |
|---|---|---|
| **PostgreSQL 18** | Source of truth for all business data, plus the outbox tables (`nest_outbox` schema). | Built |
| **Redis: cache** (`REDIS_URL`) | `CacheService` (`core/cache`). Evicts (`allkeys-lru`). **Not** a source of truth. Also holds the rate-limit counters (`RedisThrottlerStorage`). | Built |
| **Redis: jobs** (`JOBS_REDIS_URL`) | BullMQ queues, job schedulers, `CompletedJobs` markers. Runs with `maxmemory-policy noeviction`. | Built |
| **S3-compatible object storage (Cloudflare R2)** | Private bucket (receipts, PDFs, `staging/` quarantine) + public bucket behind a CDN (avatars, logos). The api reaches the private bucket only; the worker reaches both. See [ADR-0013](../decisions/0013-two-buckets-quarantine-pipeline.md). | Built |
| **Resend** | Transactional email (`MAIL_TRANSPORT=resend`). | Built (welcome, account-exists, verify-email, password-reset) |
| **Bachs** | Freelancer onboarding (connected accounts) and client payments: card, bank transfer, mobile money. | Planned — 08 Payments |

## Module map

Each feature is a NestJS module under `src/modules/`. Arrows mean "depends on (calls the exported service of)".

```mermaid
flowchart TD
  auth --> users
  users --> files
  clients --> users
  proposals --> clients
  contracts --> clients
  contracts --> proposals
  contracts --> files
  projects --> clients
  projects --> contracts
  invoices --> clients
  invoices --> projects
  invoices --> files
  payments --> invoices
  expenses --> projects
  expenses --> files
  reports --> payments
  reports --> expenses
  notifications --> users
```

| Module | Status |
|---|---|
| `files` | **Built.** The reference implementation for module shape. |
| `users` | **Built** (02-05): `users`, `business_profiles`, `user_identities`; `UsersService` (`getById`, `getTimezone`, `getSenderProfile`) exported from `UsersModule`, which imports `FilesModule`. Profile and business routes `GET`/`PATCH /me` and `/me/business` with avatar and logo claims (02-13, 02-14). Templates in `templates/` (`WelcomeMail`). |
| `auth` | **Built** (02-06 … 02-12): `@nestjs/authentication` setup with the global guard, `DrizzleAuthenticationStore` and its tables, sign-up/sign-in, refresh and sign-out, email verification, password reset and change, Google and GitHub sign-in (`AuthController`, `OidcController`), the `auth-maintenance` prune job. |
| `clients` | **Built** (03-02): `clients` table, `ClientsRepository` (owner-scoped only), the `active`/`archived` state machine (`domain/client-status.ts`), `toLikePattern` (`domain/search.ts`), `CLIENT_ARCHIVED`. API only, no worker module. Routes and the exported consumer methods arrive in 03-03 … 03-05. |
| All others | Planned (see [roadmap](../roadmap.md)). |

The `projects` module owns both `projects` and `milestones`: a project and its milestone schedule are created and checked together ([ADR-0011](../decisions/0011-fixed-and-milestone-billing.md)). `invoices` links and unlinks milestones through `ProjectsService`; `projects` tells `invoices` about completed milestones through the `milestone.completed` event.

Cross-cutting infrastructure lives in `src/core/`, and configuration in `src/config/`. Every module may use `core`, but `core` never imports from `modules/`. The one deliberate exception is `src/core/database/schema.ts`, which re-exports every module's tables for drizzle-kit and the typed `Database`.

| `src/core/` folder | Status |
|---|---|
| `database`, `errors`, `http`, `cache`, `queues`, `outbox`, `storage`, `mail`, `time`, `idempotency`, `health` | Built |
| `reference` | Built: ISO country and currency lists (with minor units), `GET /reference/*` ([ADR-0016](../decisions/0016-iso-reference-lists-in-code.md)) |
| `observability` | Built: NestJS Observe wiring (`observe.ts`), the process logger (`logger.ts`), `throttled-log.ts`. |
| `money` | Planned — 04 Proposals |
| `public-links` | Planned — 04 Proposals |
| `pdf` | Planned — 05 Contracts |

### Module boundary rules

1. **A module owns its tables.** Only that module's repository reads or writes them.
2. **Synchronous dependencies** go through the other module's **exported service**. Never import another module's repository or Drizzle table for writes.
3. **Reactions to something that happened** ("when a contract is signed, create a project") go through **domain events** via the outbox, not direct calls. This keeps the chain `proposal → contract → project → milestone → invoice → payment` loosely coupled and retryable. See [09 — Events and jobs](./09-events-and-jobs.md).
4. **Read-only reporting queries** may join across tables, but only inside the `reports` module and only via SQL views or query functions it owns. This is the single exception to rule 1.
5. **No circular module imports.** If two modules need each other, one of them should react to an event instead.
6. **Files belong to the record that points at them.** A module that stores a `*_file_id` links the file with `files.claim()` in the transaction that writes the column. Replacing the file, or deleting the record, calls `files.release()` on the old file **in the same transaction**, so no file stays attached to a record that's gone. See the [Files TRD §14](../features/01-files/trd.md#14-consumer-guide-for-other-modules).
7. **Worker-only code lives in a worker module.** A module that has handlers, processors, schedulers, or services that need what the api can't load (the public disk, sharp) adds a `<module>-worker.module.ts` that imports the api module and adds them. Only `worker.module.ts` imports it.

## Request lifecycle (api)

As built:

```
HTTP request
 → NodeAdapter (@nestjs/platform-node), query strings parsed with qs; default body limit;
   X-Forwarded-* trusted from private-network proxies only (req.ip = client)
 → security headers (app.useSecurityHeaders(), helmet defaults) and CSRF protection
   (app.enableCsrfProtection(): cross-origin writes → 403 FORBIDDEN), before any middleware
 → CORS (FRONTEND_DOMAIN only, credentials; other origins get no CORS headers)
 → global prefix /api/v1
 → NestJS Observe opens the trace: X-Request-Id reused if well-formed, else a new UUIDv7, written back
   to the request (the trace id); requestIdMiddleware echoes it in the response
 → AuthenticationGuard (@nestjs/authentication, global; AuthModule): Bearer JWT → LanxJwtProvider
   loads the user → request.user; @Public() routes skip it; no/bad token → 401 + WWW-Authenticate
 → AppThrottlerGuard (APP_GUARD, after the authentication guard): sets default / account / user counted
   in the cache Redis; over a limit → 429 TOO_MANY_REQUESTS + Retry-After; Redis down → pass
 → StandardSchemaValidationPipe (APP_PIPE): Zod schemas from @Body({ schema }) / @Param(..., { schema })
 → controller (@CurrentOwner() → ownerId) → service → repository (Drizzle) → PostgreSQL
                                           ↘ events.add(tx, topic, …)  (same transaction)
 → mapper → response DTO (never raw rows)
 → AppExceptionFilter (APP_FILTER) → RFC 9457 problem+json on error
```


## Write path with side effects

Any write that should trigger side effects (email, file processing, another module's work) follows this pattern. Built example: `FilesService.completeUpload`.

```ts
await this.db.transaction(async (tx) => {
  const row = await this.fileRepository.updateStatus(tx, file.id, allowedFrom("complete"), {
    status: "processing",
    completedAt: this.clock.now(),
  });
  // Only emit when this request made the change, so two racing requests emit one event.
  if (row) await this.events.add(tx, fileUploaded, { key: row.id, payload: { fileId: row.id, ownerId } });
});
// Return to the client. The worker handles everything else.
```

The business change and the event commit together or not at all. Handlers in the worker run **at least once** and must be idempotent. Topics, handlers, retries and retention are described in [09 — Events and jobs](./09-events-and-jobs.md).

A job that needs no transactional guarantee (a welcome email) may be enqueued directly with `QueueProducer.enqueue` and a deterministic `idempotencyKey` (`MailService.sendWelcome`).

## Public links

**Planned — 04 Proposals.** Clients reach documents through `FRONTEND_DOMAIN/p/<kind>/<token>`. The web app calls `/api/v1/public/<kind>/<token>/...` on the API. Tokens are random, stored hashed for lookup and encrypted for re-display, scoped to one document, and revocable. See [08 — Security](./08-security.md) and [ADR-0005](../decisions/0005-public-link-tokens.md).

## Time and money

- All timestamps are stored in UTC (`timestamptz`). Services read the time from the injected `Clock` (`core/time`), never `new Date()`, so tests control it. Each user has an IANA `timezone` (column exists on `users`) used for "today", due dates and report year boundaries.
- All money is stored as integer **minor units** with an ISO 4217 currency code. No floats, ever. See [ADR-0004](../decisions/0004-money-minor-units.md). `core/money` is planned for 04 Proposals; it takes currency codes and minor units from `core/reference` ([ADR-0016](../decisions/0016-iso-reference-lists-in-code.md)).
