---
name: new-module
description: Scaffold a new Lanx feature module under src/modules/<name>/ in the shape of the files reference module, and wire it into the api and worker roots, the schema barrel and the tests. Use when a ticket or the user needs a new module (e.g. "create the clients module", "scaffold invoices").
argument-hint: "<module name, plural kebab-case, e.g. clients or invoices>"
---

# Scaffold a new module

Module: **$ARGUMENTS** (plural kebab-case, like `clients` or `invoices`). The scaffold gives a ticket a correct skeleton. It doesn't implement use cases: those come from the ticket and TRD (`implement-ticket`).

## 0. Check first

- Read the feature TRD §4 (tables), §5 (state machine), §6 (API) and §7 (events and jobs). Only those sections: `grep -n '^## ' trd.md`, then Read the ranges. Create only the files those sections need. Per 04: leave out files the module doesn't need, and never invent new kinds of file.
- If `src/modules/$ARGUMENTS/` already exists, stop: extend it instead.
- `src/modules/files/` is the source of truth. The files in `templates/` are a starting point. If a template and Files disagree, follow Files and fix the template.

## 1. Names

Work these out once and use them consistently:

| Placeholder | Example (`invoices`) | Used for |
|---|---|---|
| `__module__` | `invoices` | folder, file prefix, route path, queue names |
| `__Module__` | `Invoices` | class prefix: `InvoicesService`, `InvoicesErrors` |
| `__entity__` | `invoice` | singular: `invoice-status.ts`, topics `invoice.sent` |
| `__Entity__` | `Invoice` | types: `InvoiceRow`, `InvoiceResponse` |
| `__ENTITY__` | `INVOICE` | error prefix: `INVOICE_NOT_EDITABLE` |
| `__table__` | `invoices` | Postgres table (snake_case plural) |

## 2. Create the files

Copy from `templates/` (in this skill's folder), replace the placeholders, and drop the `.tmpl` suffix:

| Template | Target | Create when |
|---|---|---|
| `module.ts.tmpl` | `__module__.module.ts` | always |
| `tables.ts.tmpl` | `__module__.tables.ts` | the module owns tables |
| `repository.ts.tmpl` | `__module__.repository.ts` | it owns tables |
| `errors.ts.tmpl` | `__module__.errors.ts` | it has module error codes |
| `domain-status.ts.tmpl` | `domain/__entity__-status.ts` | it has a state machine (TRD §5) |
| `schemas.ts.tmpl` | `__module__.schemas.ts` | it has endpoints |
| `mapper.ts.tmpl` | `__module__.mapper.ts` | it has endpoints |
| `service.ts.tmpl` | `__module__.service.ts` | always |
| `controller.ts.tmpl` | `__module__.controller.ts` | it has authenticated endpoints |
| `events.ts.tmpl` | `__module__.events.ts` | it emits outbox topics |
| `worker-module.ts.tmpl` | `__module__-worker.module.ts` | it has handlers, queues, processors or schedulers |
| `status.spec.ts.tmpl` | `__tests__/__entity__-status.spec.ts` | it has a state machine |
| `int.spec.ts.tmpl` | `__tests__/__module__.<use-case>.int.spec.ts` | one per use case, as tickets add them |

The templates fit together as given: the service emits `__entity__.created` from `events.ts` inside its insert transaction, and the controller's `archive` uses the state machine. Delete what the TRD doesn't call for (no events → drop `events.ts`, the `DomainEvents` injection and the `events.add` call).

The templates were checked by rendering them as a `widgets` module and running `tsc --noEmit` and the status spec.

For queues, processors, handlers and schedulers, copy `files.queue.ts`, `files.processors.ts`, `files.handlers.ts` and `files.scheduler.ts` directly. They're too specific to template. Public-link routes go in `__module__.public.controller.ts` (planned, 04 Proposals).

## 3. Wire it in

- `src/core/database/schema.ts`: `export * from "@/modules/__module__/__module__.tables.js";`
- `src/core/database/relations.ts`: add relations if the TRD uses relational queries.
- `src/app.module.ts`: import `__Module__Module`.
- `src/worker.module.ts`: import `__Module__WorkerModule` if it exists. If it doesn't but handlers in other modules call this service, import `__Module__Module`.
- Another module that needs this one imports `__Module__Module` and uses only the exported service, never the repository or tables (02 "Module map").
- `test/factories/__module__.ts`: `insert__Entity__()` / `build__Entity__()`, in the style of `test/factories/files.ts`.
- New config namespace (only if the TRD defines env vars): `src/config/__module__.config.ts`, then add it to `config.module.ts` `load`, the `index.ts` barrel and `.env.example`.

## 4. Migration

If tables were added: run `npm run db:generate`, rename the generated folder to `<timestamp>_create___table__`, read the SQL (enums, `uuidv7()` default, FKs, indexes, `CHECK`s), then run `npm run db:check` and `npm run db:migrate`.

## 5. Verify

```bash
npm run lint && npx tsc --noEmit && npm test
npm run test:int   # error-catalog and migrations must still pass
```

Then delete every added comment that restates the code (`git diff -U0 | grep -E '^\+\s*(//|/\*|\*)'`, and the new untracked files). Keep only a non-obvious *why*.

`test/error-catalog.spec.ts` must pick up the new `*.errors.ts` (unique, prefixed codes).

## 6. Docs

- `docs/foundation/02-architecture.md`: if the module's status in the module map / "What each process loads" table changes, update it.
- `docs/foundation/04-code-conventions.md` repository layout: change `modules/__module__` from planned to built.
- Don't write a TRD here. That's `write-feature-trd`.

Report the files created, the wiring changed and the verification results.
