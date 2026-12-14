# 04 — Code Conventions

## Repository layout

As built (planned folders are marked):

```
lanx/
├── AGENTS.md
├── docs/
├── Dockerfile                     # production image (builder → runner)
├── Dockerfile.dev                 # Compose development image
├── docker/                        # postgres/init.sql, redis/redis.conf, redis/redis-jobs.conf
├── docker-compose.yml             # local development
├── docker-compose.prod.yml        # app + worker from the production image
├── drizzle.config.ts
├── nest-cli.json                  # copies migrations into dist/
├── vitest.config.ts               # unit (+ vitest.config.int.ts, vitest.config.e2e.ts)
├── package.json
├── scripts/
│   └── smoke/presigned-put.ts     # npm run smoke:storage
├── src/
│   ├── main.ts                    # api entrypoint
│   ├── worker.ts                  # worker entrypoint
│   ├── app.module.ts              # api root module
│   ├── worker.module.ts           # worker root module
│   ├── config/                    # one <name>.config.ts per namespace (registerAs + Zod), parse-env.ts,
│   │                              #   duration.ts, config.module.ts, index.ts barrel
│   ├── core/                      # cross-cutting infrastructure, no business rules
│   │   ├── database/              # DatabaseModule, Database/Transaction/DbExecutor types, pg error helpers,
│   │   │   │                      #   keyset.ts (keyset pagination SQL), migrate.ts, migrations/
│   │   │   ├── schema.ts          # re-exports every module's tables (for drizzle-kit)
│   │   │   └── relations.ts       # defineRelations() over schema.ts (Drizzle relational queries)
│   │   ├── errors/                # AppException, defineErrors/defineModuleErrors, PlatformErrors,
│   │   │                          #   problem+json filter, infrastructure error mappers
│   │   ├── http/                  # configureHttp (CORS, headers, CSRF), request ID, validation pipe, @CurrentOwner,
│   │   │                      #   shared Zod schemas, pagination.ts (list query/response, cursor codec)
│   │   ├── cache/                 # Redis-backed CacheService, never a source of truth
│   │   ├── time/                  # Clock abstraction (SystemClock), TimeModule
│   │   ├── storage/               # @nestjs/storage disks, purpose registry, storage keys, processing/ (worker)
│   │   ├── mail/                  # @nestjs/mail setup, mail queue, processor (templates come from modules)
│   │   ├── queues/                # BullMQ connection, defineQueue, QueueProducer/QueueProcessor, CompletedJobs
│   │   ├── outbox/                # OutboxCoreModule, DomainEvents, defineTopic, outbox maintenance
│   │   ├── idempotency/           # IdempotencyCoreModule, DrizzleIdempotencyStore, idempotency_keys table, prune job
│   │   ├── observability/         # NestJS Observe wiring, process logger, throttled-log.ts
│   │   ├── money/                 # planned — 04 Proposals
│   │   ├── public-links/          # planned — 04 Proposals
│   │   ├── pdf/                   # planned — 05 Contracts
│   │   └── health/                # built: /health/live, /health/ready (api only)
│   └── modules/
│       ├── files/                 # built: the reference module
│       ├── users/                 # built: tables, repository, service, /me controller, templates/ (02)
│       ├── auth/                  # built: auth and OIDC controllers, service, DrizzleAuthenticationStore,
│       │                          #   handlers, domain/, templates/, prune queue and worker module (02)
│       ├── clients/               # built: table, repository, domain/ (state machine, search), controller, schemas, mapper (03)
│       └── …                      # proposals, contracts, projects, invoices, payments,
│                                  #   expenses, reports, notifications (planned)
└── test/
    ├── setup/                     # postgres.global.ts (Testcontainers), database.ts, migrations.ts
    ├── factories/                 # insert/build helpers per entity (users, files, clients)
    ├── fakes/                     # FakeClock, FakeQueueProducer, TEST_STORAGE_CONFIG, auth config, OIDC providers
    ├── helpers/                   # auth.ts (issueAccessToken, authHeader), auth-app.ts (auth integration app),
    │                              #   ownership.ts (expectOwnerIsolation, OwnedRoute)
    ├── fixtures/                  # binary fixtures (images, PDFs) and their generator
    ├── e2e/                       # full-app HTTP tests, one file per feature flow
    ├── app.e2e-spec.ts            # platform behaviour over HTTP (validation, errors)
    └── error-catalog.spec.ts      # every module error code is well-formed and unique
```

## Inside a module

Every module has the same shape. Leave out files the module doesn't need, but don't invent new kinds of file. `src/modules/files/` is the reference: when in doubt, copy what it does.

```
src/modules/files/
├── files.module.ts                # api module: controller + api-side providers, exports the service
├── files-worker.module.ts         # worker-only module: imports FilesModule and QueueModule.register(...),
│                                  #   adds handlers, processors, schedulers and worker-only services
├── files.controller.ts            # authenticated routes
├── files.public.controller.ts     # public-link routes (none yet in files)
├── files.service.ts               # use cases; owns transactions; exported to other modules
├── file-processing.service.ts     # worker only: the processing pipeline (needs the public disk, sharp)
├── files-maintenance.service.ts   # worker only: the scheduled maintenance jobs
├── system-files.service.ts        # worker only: generated files and reads; exported to other workers
├── files.repository.ts            # all Drizzle queries for this module's tables
├── files.tables.ts                # Drizzle table + pg enum definitions, row types
├── files.schemas.ts               # Zod request/response schemas + inferred types
├── files.mapper.ts                # row → response DTO
├── files.errors.ts                # module error codes (defineModuleErrors("FILE", ...))
├── files.events.ts                # outbox topics this module emits (defineTopic)
├── files.handlers.ts              # @OnOutboxMessage handlers this module consumes (worker only)
├── files.queue.ts                 # queue definitions (defineQueue) and their types
├── files.processors.ts            # QueueProcessor subclasses, one per queue (worker only)
├── files.scheduler.ts             # BullMQ job schedulers, upserted at worker boot
├── domain/                        # pure logic: no DI, no DB, no I/O
│   ├── file-status.ts             # state machine: statuses, transitions, assertTransition()
│   ├── upload-completion.ts       # rules with their constants (UPLOAD_GRACE_MS)
│   └── …                          # quota.ts, type-check.ts, file-names.ts, maintenance.ts, ...
├── templates/                     # email / PDF templates for this module (when it has any)
└── __tests__/
    ├── file-status.spec.ts        # unit, one per domain file
    └── files.complete.int.spec.ts # integration, one per use case (files.<use-case>.int.spec.ts)
```

### Layer responsibilities

| Layer | Does | Must not |
|---|---|---|
| **Controller** | Routing, validation (`@Body({ schema })`, `@Param("id", { schema: uuid })`), `@CurrentOwner()`, calling one service method, mapping to a DTO with the mapper. Sets `@HttpCode` for non-201 POSTs and 204 deletes. | Contain business logic, touch the DB, start transactions. |
| **Service** | Use cases. Opens transactions (`this.db.transaction`), enforces ownership and state transitions (domain functions), emits outbox events, enqueues jobs, calls disks. Throws `AppException`s. | Build SQL, know about HTTP (`Request`, status codes). |
| **Repository** | Drizzle queries. Owner-scoped methods take `ownerId` and say so in the name (`findByIdForOwner`, `claimForOwner`). System methods used only by the worker or maintenance (`findById`, `findStuckProcessing`) are marked `// system`. Every method accepts a `DbExecutor`. Returns rows or `null`, never throws business errors. | Contain business rules or call other modules. |
| **Domain** | Pure functions and state machines: transitions, limits, calculations, with the constants they use. May throw the module's `AppException`s (`assertTransition` throws `FILE_INVALID_STATE`). | Use Nest DI, Drizzle, or anything with I/O. |
| **Mapper** | Row → response DTO (`toFileResponse`). Dates as ISO strings. Builds derived fields (public URL). | Return a row or leak internal columns (`staging_key`, `storage_key`). |
| **Handlers / Processors** | React to events and jobs. Idempotent. Delegate to a service. | Assume they run exactly once. |

### Repository signatures

```ts
// write: the executor comes first and is required, so a write never escapes the caller's transaction by accident
async insertPending(tx: DbExecutor, data: NewPendingFile): Promise<FileRow>
async updateStatus(tx: DbExecutor, id: string, from: readonly FileStatus[], patch: FileStatusPatch): Promise<FileRow | null>

// read: the executor comes last and defaults to the injected database
async findByIdForOwner(ownerId: string, id: string, tx: DbExecutor = this.db): Promise<FileRow | null>
```

Conditional updates take the allowed `from` statuses (`allowedFrom("complete")`) and return `null` when nothing matched. The service then reloads the row to pick the right error. This makes races safe without explicit row locks. When a check-then-insert must be serialised per owner (quota), take a transaction-scoped advisory lock first (`lockOwnerUploads`, `pg_advisory_xact_lock`).

### Core module pattern

Infrastructure modules in `core/` that both processes use expose `forRoot(role: "api" | "worker")` and register only what that process needs (see [02 — What each process loads](./02-architecture.md#what-each-process-loads)). They are global, so feature modules don't import them. Feature modules import only `QueueModule.register(...queues)` for the queues they produce to or process.

### Configuration

- Each concern has one file, `src/config/<name>.config.ts`, containing a Zod schema over `process.env` and a `registerAs("<name>", ...)` factory that calls `parseEnv(schema, "<name>")` and returns a camelCase, `as const` object. Derived values (seconds from durations, `isDev`, bucket objects) are computed there.
- Export the type: `export type StorageConfig = ConfigType<typeof storageConfig>`. Add the namespace to `load` in `config.module.ts` and to the `index.ts` barrel.
- Inject it with `@Inject(storageConfig.KEY) private readonly storageConfig: StorageConfig`, or with `inject: [storageConfig.KEY]` in factories. Don't read `process.env` outside `src/config/` (the migrate script and the test setup are the exceptions).
- Durations are env strings parsed with `duration("15m")` (`config/duration.ts`, the `ms` format).
- Constants that aren't environment-specific stay next to the code that uses them (`UPLOAD_GRACE_MS` in `domain/upload-completion.ts`, `MAX_IMAGE_PIXELS` in `core/storage`). A fixed limit that services read with the config may live in the config file as a constant (`MAX_PENDING_UPLOADS` in `files.config.ts`), not in env.
- Every variable goes in `.env.example`.

## Naming

| Thing | Convention | Example |
|---|---|---|
| Files | kebab-case, suffix by role | `milestone-schedule.ts`, `invoices.repository.ts` |
| Classes | PascalCase | `InvoicesService` |
| DB tables | snake_case, plural | `invoice_line_items` |
| DB columns | snake_case | `owner_id`, `amount_due` |
| TS properties | camelCase (Drizzle maps them) | `ownerId`, `amountDue` |
| JSON fields | camelCase | `"amountDue": 125000` |
| Enums (DB) | Postgres enums, snake_case values | `invoice_status: 'draft' \| 'open' \| 'paid' \| 'void'` |
| Outbox topics | `<entity>.<past-tense-verb>` | `contract.signed`, `invoice.sent` |
| Queues | kebab-case nouns | `mail`, `files`, `files-maintenance` |
| Jobs | kebab-case verb phrases | `send-welcome`, `process-file`, `expire-pending` |
| Outbox consumers | `<module>.<what-it-does>` | `files.enqueue-processing` |
| Job schedulers | `<queue-or-module>-<job>` | `files-purge-deleted`, `outbox-prune` |
| Error codes | `SCREAMING_SNAKE`, module-prefixed | `INVOICE_NOT_EDITABLE` |
| Money fields | suffix-free integer in minor units + document `currency` | `total`, `amountDue` |
| Date-only fields | suffix `On` | `dueOn`, `incurredOn` |
| Timestamps | suffix `At` | `sentAt`, `paidAt` |

## TypeScript rules

- `strict: true`, `noUncheckedIndexedAccess: true`, `noUncheckedSideEffectImports: true`.
- Types for requests and responses are **inferred from Zod schemas** (`z.infer`), not written twice.
- Row types are **inferred from Drizzle tables** (`typeof invoices.$inferSelect`).
- No default exports.
- Relative imports end in `.js` (ESM).
- Import across top-level folders of `src/` with the `@/` alias (`@/core/errors/index.js`), keeping the `.js` extension. Use relative paths within the same folder or module.
- Use the injected `Clock` (`core/time`) rather than `new Date()` in services, so tests can control time.
- Never use `number` arithmetic on money directly. Use `core/money` (planned with 04 Proposals; until it exists, no module stores money).
- Enumerations are `as const` arrays in `domain/` (`FILE_STATUSES`), with the type derived from them. The Drizzle `pgEnum` is built from the same array.
- Barrels: each `core/` folder exposes an `index.ts`. Import from it (`@/core/queues/index.js`), not from its inner files. Worker-only code (`core/storage/processing`) is deliberately left out of the barrel.

## Errors

Expected failures are `AppException`s built from an **error definition** (`code`, `status`, `title`, default `detail`). The global filter maps them to RFC 9457 responses (see [05 — API design](./05-api-design.md)). Never throw raw `Error` for expected business failures, and never leak database errors to clients.

**Each module owns its codes** in `<module>.errors.ts`. `defineModuleErrors` requires every code to start with the module prefix, enforced by the type checker, so codes from different modules never collide:

```ts
// modules/invoices/invoices.errors.ts
export const InvoicesErrors = defineModuleErrors("INVOICE", {
  INVOICE_NOT_EDITABLE: { status: 409, title: "Invoice not editable", detail: "Only draft invoices can be edited." },
});

// invoices.service.ts
throw new AppException(InvoicesErrors.INVOICE_NOT_EDITABLE);
throw new AppException(PlatformErrors.NOT_FOUND, { detail: "Invoice not found." });
```

- **Platform codes** (no prefix: `NOT_FOUND`, `CONFLICT`, `VALIDATION_FAILED`, …) live in `core/errors/platform-errors.ts`. Use them for generic failures, and add a module code only when the client needs to tell the case apart.
- **Infrastructure errors** (Postgres, storage, queue) are mapped to platform codes in `core/errors/mappers/`. Services don't catch them just to rethrow.
- `core` never imports a module's errors. `test/error-catalog.spec.ts` checks that every code across all `*.errors.ts` files is unique.

## Logging

- Use Nest's `Logger` (`private readonly logger = new Logger(FilesService.name)`). Log ids (`fileId`, `ownerId`, job id) and state changes, not payloads.
- For errors that can repeat many times a second (a Redis outage seen by every job), use `core/observability/throttled-log.ts` so one line per interval is logged.
- Outside development every line is JSON with the `traceId` of the request or job that wrote it (NestJS Observe). Log with `new Logger(Class.name)` and structured params (`this.logger.log("Captured", { invoiceId })`), never a secret in the message string.
- Errors that escape a controller or a job are reported to Observe on their own. When you catch an error and carry on (a fallback, a best-effort side effect) and someone should still know, inject `TracerService` from `@nestjs/observe` and `await this.tracer.captureError(err, { … })`. Not on fail-open paths that already log through `throttledWarn`.
- An outbox handler that enqueues a job passes `traceId: traceIdOf(message)` ([09](./09-events-and-jobs.md#tracing-through-events)).
- **Never log** passwords, tokens (JWT, refresh, public link), signed URLs, API keys and webhook secrets, full card data (we never see it anyway), file contents, or email bodies.

## Branches, commits and PRs

### Types and scopes

Branches and commits share one vocabulary:

- **Type:** `feat` (new behaviour), `fix` (a bug), `refactor` (no behaviour change), `test` (tests only), `docs` (docs only), `chore` (tooling, dependencies, collections), `perf` (faster, same behaviour).
- **Scope:** the module (`src/modules/<name>`: `auth`, `users`, `files`, `clients`, `projects`, `invoices`, `payments`, …) or an area (`core`, `outbox`, `deps`, `readme`, `bruno`, `docker`). Use the module the change is mostly about. If it is spread evenly across several, use the area they share, such as `core`.

### Branches

- One branch per ticket, or per piece of work when there is no ticket, cut from an up-to-date `main`.
- Name it `<type>/<scope>/<task>`, where `<task>` names the specific job in kebab-case. No ticket numbers:

  ```
  feat/auth/sign-up
  feat/auth/sign-in
  feat/auth/refresh-tokens
  feat/files/private-upload
  feat/files/generate-download-url
  fix/auth/refresh-token-expiration
  refactor/projects/project-service
  test/invoices/invoice-service
  ```

- The branch's type and scope match its commit's: `feat/auth/sign-up` gives `feat(auth): implement sign-up`.
- Every branch has all three parts. Git can't hold `feat/auth` next to `feat/auth/sign-up` (a ref can't be both a file and a folder), so a branch named only `<type>/<scope>` blocks every other branch under it.
- Keep branches short-lived: rebase on `main` while you work (no merge commits from `main`), and merge within a day or two.
- When a ticket depends on another one, wait for that one to merge and branch from `main` afterwards. Branching off an unmerged ticket branch (stacking) is only for when you're blocked, and it is rebased onto `main` as soon as its parent merges.
- Never commit straight to `main`.

### Commits

Conventional Commits: `<type>(<scope>): <subject>`.

- The subject is imperative and lowercase ("add", "implement", "handle", not "added" or "adds"), at most 72 characters, with no trailing period.
- The body, when there is one, says why, and names the ticket the commit belongs to.

```
feat(auth): implement email verification
feat(files): add private file upload support
feat(invoices): implement invoice generation
feat(payments): integrate payment processing
fix(files): handle failed presigned uploads
fix(outbox): prevent duplicate event processing
refactor(projects): extract project validation logic
test(auth): add refresh token integration tests
docs(readme): document local development setup
chore(deps): update nestjs dependencies
```

### Pull requests

- One ticket per PR. Branch names carry no ticket number, so the PR description is where the ticket is linked: it links the ticket file.
- The PR title follows the commit format. Squash-merge, so each ticket becomes one Conventional Commit on `main`, and delete the branch afterwards.
- Docs that the change makes outdated are updated **in the same PR**.

## TypeScript & Code Style

- Prefer arrow functions for callbacks, inline functions, and standalone function expressions.
- Use standard method declarations for NestJS controller handlers, service methods, lifecycle hooks, guards, interceptors, pipes, filters, and other framework-integrated class methods.
- Prioritize readability, consistency, maintainability, and simplicity over clever or overly abstract implementations.
- Keep functions and methods focused on a single responsibility.
- Use semantic, descriptive names for variables, functions, methods, classes, interfaces, types, and files.
- Avoid vague names, unnecessary abbreviations, deeply nested logic, and overly complex functions.
- Follow established NestJS and TypeScript conventions.
- Avoid unnecessary abstractions, premature optimization, and duplicated logic.
- Prefer explicit types and strong type safety. Avoid `any` unless absolutely necessary and justified.
- Use async/await for asynchronous operations and handle errors appropriately.
- Maintain consistency with the existing project architecture and patterns.

## Comments & Documentation

- Write self-explanatory code through meaningful naming and straightforward implementation.
- Avoid redundant comments that merely restate what the code already communicates.
- Add comments only when necessary to explain intent, non-obvious decisions, complex logic, workarounds, or important constraints.
- When adding comments, explain why something is done rather than simply describing what the code does.
- Keep comments concise, relevant, and up to date.
- Do not use comments as a substitute for refactoring unclear or overly complicated code.
- Add documentation for public APIs, complex business rules, and non-obvious architectural decisions where appropriate.
