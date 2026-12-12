# 02 — Architecture

## Style: modular monolith, two processes

Lanx is **one NestJS codebase** built into **one Docker image**, run as **two processes**:

| Process | Entrypoint | Responsibilities |
|---|---|---|
| **api** | `src/main.ts` | HTTP API (authenticated + public routes), Bachs webhooks. Writes data and outbox messages. Never does slow work inline. |
| **worker** | `src/worker.ts` | Outbox relay and event handlers, BullMQ processors (email, PDF, milestone invoices, payments sync), payment reconciliation, scheduled jobs (reminders, expiry, milestone due dates). |

Both scale horizontally. The api is stateless. Worker instances coordinate through the outbox's leases, BullMQ and `@nestjs/locks`.

Rationale and alternatives: [ADR-0001](../decisions/0001-modular-monolith.md).

## System context

```mermaid
flowchart LR
  F[Freelancer<br/>web app] -->|JWT| API
  C[Client<br/>public pages] -->|public token| API
  Bachs -->|webhooks| API

  subgraph Lanx
    API[api process]
    W[worker process]
  end

  API --> PG[(PostgreSQL)]
  W --> PG
  API --> R[(Redis)]
  W --> R
  API -->|presigned URLs| R2P[(Private bucket)]
  W --> R2P
  W -->|promote verified images| R2U[(Public bucket + CDN)]
  F -.->|presigned PUT / GET| R2P
  C -.->|avatars, logos| R2U
  W -->|send| Resend
  API -->|checkout sessions| Bachs
  W -->|sync + reconcile| Bachs
```

| Dependency | Used for |
|---|---|
| **PostgreSQL** | Source of truth for all business data, plus outbox tables and distributed locks ([ADR-0012](../decisions/0012-postgres-lock-store.md)). |
| **Redis** | BullMQ queues, rate-limit counters, short-lived caches. **Not** a source of truth. |
| **S3-compatible object storage (Cloudflare R2)** | Private bucket (receipts, PDFs, `staging/` quarantine) + public bucket behind a CDN (avatars, logos). The api reaches the private bucket only; the worker reaches both. See [ADR-0013](../decisions/0013-two-buckets-quarantine-pipeline.md). |
| **Resend** | Transactional email. |
| **Bachs** | Freelancer onboarding (connected accounts) and client payments: card, bank transfer, mobile money. |

## Module map

Each feature is a NestJS module under `src/modules/`. Arrows mean "depends on (calls the exported service of)".

```mermaid
flowchart TD
  auth --> users
  clients --> users
  proposals --> clients
  contracts --> clients
  contracts --> proposals
  projects --> clients
  projects --> contracts
  invoices --> clients
  invoices --> projects
  payments --> invoices
  expenses --> projects
  expenses --> files
  reports --> payments
  reports --> expenses
  notifications --> users
```

The `projects` module owns both `projects` and `milestones`: a project and its milestone schedule are created and checked together ([ADR-0011](../decisions/0011-fixed-and-milestone-billing.md)). `invoices` links and unlinks milestones through `ProjectsService`; `projects` tells `invoices` about completed milestones through the `milestone.completed` event.

Cross-cutting infrastructure lives in `src/core/` (database, errors, http, cache, money, time, public links, storage, mail, queues, observability, outbox, PDF). Configuration lives in `src/config/`. Every module may use `core`, but `core` never imports from `modules/`.

### Module boundary rules

1. **A module owns its tables.** Only that module's repository reads or writes them.
2. **Synchronous dependencies** go through the other module's **exported service**. Never import another module's repository or Drizzle table for writes.
3. **Reactions to something that happened** ("when a contract is signed, create a project") go through **domain events** via the outbox, not direct calls. This keeps the chain `proposal → contract → project → milestone → invoice → payment` loosely coupled and retryable. See [09 — Events and jobs](./09-events-and-jobs.md).
4. **Read-only reporting queries** may join across tables, but only inside the `reports` module and only via SQL views or query functions it owns. This is the single exception to rule 1.
5. **No circular module imports.** If two modules need each other, one of them should react to an event instead.
6. **Files belong to the record that points at them.** A module that stores a `*_file_id` links the file with `files.claim()` in the transaction that writes the column. Replacing the file, or deleting the record, calls `files.release()` on the old file **in the same transaction**, so no file stays attached to a record that's gone. See the [Files TRD §14](../Trd/files-system/features/NN-files/trd.md#14-consumer-guide-for-other-modules).

## Request lifecycle (api)

```
HTTP request
 → NodeAdapter (@nestjs/platform-node)
 → request ID, security headers (helmet defaults), CORS, 1 MB body limit
 → throttler guard (Redis-backed)
 → authentication guard (global; public routes opt out explicitly)
 → validation pipe (Zod schemas via StandardSchemaValidationPipe)
 → controller → service → repository (Drizzle) → PostgreSQL
                         ↘ events.add(tx, topic, event)  (same transaction)
 → response serialisation (DTO, never raw rows)
 → exception filter → RFC 9457 problem+json on error
```

## Write path with side effects

Any write that should trigger side effects (email, PDF, another module's work) follows this pattern:

```ts
await db.transaction(async (tx) => {
  const contract = await contractsRepo.markSigned(tx, ...);
  await events.add(tx, contractSigned, { key: contract.id, payload: {...} });
});
// Return to the client. The worker handles everything else.
```

The business change and the event commit together or not at all. Handlers in the worker run **at least once** and must be idempotent. Topics, handlers, retries and retention are described in [09 — Events and jobs](./09-events-and-jobs.md).

## Public links

Clients reach documents through `WEB_APP_URL/p/<kind>/<token>`. The web app calls `/v1/public/<kind>/<token>/...` on the API. Tokens are random, stored hashed for lookup and encrypted for re-display, scoped to one document, and revocable. See [08 — Security](./08-security.md) and [ADR-0005](../decisions/0005-public-link-tokens.md).

## Time and money

- All timestamps are stored in UTC (`timestamptz`). Each user has an IANA `timezone` used for "today", due dates and report year boundaries.
- All money is stored as integer **minor units** with an ISO 4217 currency code. No floats, ever. See [ADR-0004](../decisions/0004-money-minor-units.md).
