# 04 — Code Conventions

## Repository layout

```
lanx/
├── AGENTS.md
├── docs/
├── Dockerfile                     # production image
├── Dockerfile.dev                 # Compose development image
├── docker/                        # Postgres and Redis config for Compose
├── docker-compose.yml
├── drizzle.config.ts
├── vitest.config.ts               # unit (+ vitest.config.int.ts, vitest.config.e2e.ts)
├── package.json
├── src/
│   ├── main.ts                    # api entrypoint
│   ├── worker.ts                  # worker entrypoint
│   ├── app.module.ts              # api root module
│   ├── worker.module.ts           # worker root module
│   ├── config/                    # one *.config.ts per concern, Zod-validated env
│   │   └── config.module.ts
│   ├── core/                      # cross-cutting infrastructure, no business rules
│   │   ├── database/              # Drizzle provider, pg error helpers, migrate script
│   │   │   ├── schema.ts          # re-exports every module's tables (for drizzle-kit)
│   │   │   └── relations.ts       # defineRelations() over schema.ts (Drizzle relational queries)
│   │   ├── errors/                # AppException, defineErrors/defineModuleErrors, PlatformErrors,
│   │   │                          #   problem+json filter, infrastructure error mappers
│   │   ├── http/                  # request ID, validation pipe, pagination, common Zod schemas
│   │   ├── cache/                 # Redis-backed cache, never a source of truth
│   │   ├── money/                 # minor-unit arithmetic, currency table
│   │   ├── time/                  # clock abstraction, timezone helpers
│   │   ├── public-links/          # token generation, hashing, encryption, guard
│   │   ├── storage/               # @nestjs/storage setup, disks
│   │   ├── mail/                  # @nestjs/mail setup, mail queue, processor, layouts
│   │   ├── queues/                # BullMQ connection, typed queue definitions, producer/processor bases
│   │   ├── observability/         # Observe module per process, AppLogger, throttled logging
│   │   ├── outbox/                # outbox module setup, topic registry
│   │   └── pdf/                   # Chromium renderer
│   └── modules/
│       ├── auth/
│       ├── users/
│       ├── clients/
│       ├── proposals/
│       ├── contracts/
│       ├── projects/              # projects + milestones
│       ├── invoices/
│       ├── payments/
│       ├── expenses/
│       ├── files/
│       ├── reports/
│       └── notifications/
└── test/
    ├── setup/                     # global setup: containers, migrations
    ├── factories/                 # test data builders per entity
    ├── fakes/                     # payments gateway fake, clock fake
    └── e2e/                       # full-app HTTP tests, one file per feature flow
```

## Inside a module

Every module has the same shape. Leave out files the module doesn't need, but don't invent new kinds of file.

```
src/modules/invoices/
├── invoices.module.ts
├── invoices.controller.ts         # authenticated routes
├── invoices.public.controller.ts  # public-link routes (if any)
├── invoices.service.ts            # use cases; owns transactions
├── invoices.repository.ts         # all Drizzle queries for this module's tables
├── invoices.tables.ts             # Drizzle table definitions
├── invoices.schemas.ts            # Zod request/response schemas + inferred types
├── invoices.mapper.ts             # row → response DTO
├── invoices.events.ts             # outbox topics and payload types this module emits
├── invoices.handlers.ts           # @OnOutboxMessage handlers this module consumes
├── invoices.processors.ts         # BullMQ processors (worker only)
├── invoices.queue.ts              # queue definitions (defineQueue) and their types
├── invoices.scheduler.ts          # BullMQ job schedulers, upserted at boot (worker only)
├── invoices-worker.module.ts      # worker-only module: imports InvoicesModule, adds handlers,
│                                  #   processors, schedulers and worker-only services
├── invoice-pdf.service.ts         # worker-only service, when it needs what the api can't load
├── invoices.errors.ts             # module error codes (defineModuleErrors("INVOICE", ...))
├── domain/                        # pure logic: no Nest, no DB, no I/O
│   ├── invoice-status.ts          # state machine
│   └── invoice-totals.ts          # calculations
├── templates/                     # email / PDF templates for this module
└── __tests__/
    ├── invoice-totals.spec.ts     # unit
    └── invoices.service.int.spec.ts  # integration
```

### Layer responsibilities

| Layer | Does | Must not |
|---|---|---|
| **Controller** | Routing, validation (Zod), auth decorators, calling one service method, mapping to DTO. | Contain business logic, touch the DB, start transactions. |
| **Service** | Use cases. Opens transactions, enforces ownership and state transitions, emits outbox events. | Build SQL, know about HTTP (`Request`, status codes). |
| **Repository** | Drizzle queries. **Every method takes `ownerId`** for owned tables. Accepts an optional `tx`. | Contain business rules or call other modules. |
| **Domain** | Pure functions and state machines: totals, rounding, allowed transitions. | Import Nest, Drizzle or anything with I/O. |
| **Handlers / Processors** | React to events and jobs. Idempotent. Delegate to the service. | Assume they run exactly once. |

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
| Queues | kebab-case nouns | `email`, `pdf`, `payments-sync` |
| Error codes | `SCREAMING_SNAKE`, module-prefixed | `INVOICE_NOT_EDITABLE` |
| Money fields | suffix-free integer in minor units + document `currency` | `total`, `amountDue` |
| Date-only fields | suffix `On` | `dueOn`, `incurredOn` |
| Timestamps | suffix `At` | `sentAt`, `paidAt` |

## TypeScript rules

- `strict: true`, `noUncheckedIndexedAccess: true`.
- Types for requests and responses are **inferred from Zod schemas** (`z.infer`), not written twice.
- Row types are **inferred from Drizzle tables** (`typeof invoices.$inferSelect`).
- No default exports.
- Relative imports end in `.js` (ESM).
- Import across top-level folders of `src/` with the `@/` alias (`@/core/errors/index.js`), keeping the `.js` extension. Use relative paths within the same folder or module.
- Use the injected `Clock` (`core/time`) rather than `new Date()` in services, so tests can control time.
- Never use `number` arithmetic on money directly. Use `core/money`.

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

- Use Nest's `Logger`. Logs are structured, and NestJS Observe collects them.
- Every log line carries `requestId`, plus `ownerId` when authenticated. `AppLogger` (`core/observability`), the logger of both processes, adds `requestId` from the request context to each line's params, so a plain `new Logger(Name)` is enough.
- **Never log** passwords, tokens (JWT, refresh, public link), Bachs API keys and webhook secrets, full card data (we never see it anyway), or email bodies.

## Commits and PRs

- Conventional Commits: `feat(invoices): create invoice from completed milestone`.
- One ticket per PR. The PR description links the ticket file.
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
