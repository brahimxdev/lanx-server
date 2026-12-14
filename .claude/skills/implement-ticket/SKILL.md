---
name: implement-ticket
description: Implement one Lanx ticket (docs/features/NN-*/tickets/TT-*.md) end to end, covering code, tests and doc updates, following the foundation docs and the files reference module. Use when asked to build, implement, do or pick up a ticket (e.g. "implement 02-03", "do the next ticket in authentication").
argument-hint: "<ticket path or id, e.g. 02-03 or docs/features/02-authentication/tickets/03-sign-up.md>"
---

# Implement a ticket

Target: **$ARGUMENTS**. If it's an id like `02-03`, the file is `docs/features/02-*/tickets/03-*.md`. If no ticket is given, pick the lowest-numbered `Todo` ticket in the current feature whose dependencies are `Done`, and say which one you picked.

One ticket = one PR. The ticket's **Acceptance criteria** and **Tests required** define done.

## 0. Branch first

Before editing anything, put the work on its own branch (04-code-conventions "Branches, commits and PRs"):

1. `git status`: the tree must be clean. If it holds uncommitted work from something else, stop and ask what to do with it. Don't carry it into the ticket's branch.
2. Switch to `main` and bring it up to date (`git pull --ff-only` when a remote exists).
3. `git switch -c <type>/<scope>/<task>`, e.g. `feat/auth/auth-guard`. The scope is the ticket's module, and the task is a kebab-case name for the ticket's title, with no ticket number. Never work on `main`.

If the ticket's branch already exists, switch to it instead of making a new one.

## 1. Load context, in this order

1. `AGENTS.md`: ESM (`.js` imports, `import.meta.dirname`), Vitest (`vi.fn()`), a newer NestJS than your training data, first-party `@nestjs/*` packages before any other library.
2. The ticket. Check **Depends on**: every listed ticket must be `Done`. If one isn't, stop and say so.
3. The TRD sections the ticket links (and §9 and §10 for the rows it covers).
4. The foundation docs it touches. Always `04-code-conventions` and `11-testing-strategy`. Add `05-api-design` for endpoints, `06-data-model` for tables, `07-domain-workflows` for state, `08-security` for anything with owner or public access, and `09-events-and-jobs` for events and queues.
5. The matching code in `src/modules/files/`, the reference implementation. Before writing each kind of file, open its Files counterpart and copy its shape:

   | Writing | Read first |
   |---|---|
   | table / enum | `files.tables.ts`, `domain/file-status.ts` (`as const` arrays) |
   | repository | `files.repository.ts` (executor first on writes, last on reads; `ForOwner` names; `// system`) |
   | domain / state machine | `domain/file-status.ts` + `__tests__/file-status.spec.ts` |
   | service | `files.service.ts` (transactions, `assertTransition`, conditional update → reload → pick error, `DomainEvents.add(tx, …)`) |
   | controller / schemas / mapper | `files.controller.ts`, `files.schemas.ts`, `files.mapper.ts` |
   | errors / events | `files.errors.ts`, `files.events.ts` |
   | queue / processor / handler / scheduler | `files.queue.ts`, `files.processors.ts`, `files.handlers.ts`, `files.scheduler.ts`, `files-worker.module.ts` |
   | integration test | `__tests__/files.read.int.spec.ts`, `test/factories/`, `test/fakes/` |

6. If the ticket needs something marked **Planned** in the foundation, the ticket builds it first, to the foundation's spec, in `core/`. Never code against it as though it exists.
7. If the ticket creates a new module, run the `new-module` skill first, or follow its checklist.

## 2. Plan briefly

Before editing, write a short plan in chat: the files to create or change, the migration (if any), and the tests that prove each acceptance criterion. Only stop to ask when the ticket, TRD and foundation genuinely don't decide something. Per `docs/README.md`: **don't invent conventions**. If nothing covers it, pick the most Files-like option and flag it for the PR description.

## 3. Build

Hard rules (from 04, 05, 09 and 11):
- Controllers route, validate (`@Body({ schema })`, `@Param("id", { schema: uuid })`), take `@CurrentOwner()`, call **one** service method and map with the mapper. No logic, DB access or transactions.
- Services own transactions and enforce ownership and transitions. They throw `AppException` with module or platform codes, and never raw `Error`s for expected failures.
- Repositories hold all Drizzle code and return rows or `null`. Owner-scoped methods take `ownerId`.
- Domain code is pure, with no DI or I/O, and keeps its constants next to it.
- Use the injected `Clock`, never `new Date()` in services.
- Outbox events are written inside the same transaction as the state change. Handlers and processors are idempotent.
- Jobs are enqueued with an idempotency key (`QueueProducer`).
- Config goes through `src/config/<name>.config.ts` (Zod + `registerAs`), never `process.env` elsewhere. New env vars go in `.env.example`.
- Money is integer minor units through `core/money`.
- No default exports. Use the `@/` alias across top-level folders and relative `.js` paths within a module.
- Never log tokens, signed URLs, passwords, secrets or file contents.

Migrations (when tables change):
1. Edit `<module>.tables.ts` and make sure `src/core/database/schema.ts` re-exports it.
2. Run `npm run db:generate`, then rename the generated folder to a descriptive `create_<x>` / `add_<y>_to_<x>` name if needed, and read the SQL.
3. Run `npm run db:check`, then `npm run db:migrate` against the local database (Docker Compose must be up).
4. Note in the PR whether the migration is reversible and safe to run before deploy.

## 4. Test

Write the tests listed in the ticket, plus the standing ones from 11 that apply:
- **Unit** (`__tests__/<domain-file>.spec.ts`): every domain file, and every allowed **and** disallowed transition.
- **Integration** (`__tests__/<module>.<use-case>.int.spec.ts`, real Postgres via `connectTestDatabase` / `testDatabaseModule` / `truncateAllTables`, with `FakeClock`, `FakeQueueProducer`, `InMemoryDisk`):
  - the happy path plus each documented error code
  - ownership isolation: user B gets 404 on user A's records, for every read, update and action
  - the event is emitted on commit and not on rollback
  - handlers are idempotent under redelivery
  - one test per §9 row the ticket covers
- **E2E** only when the ticket says so.

Run, and fix until green:

```bash
npm run lint
npx tsc --noEmit
npm test
npm run test:int     # needs Docker for Testcontainers
npm run test:e2e     # only if the ticket has e2e tests; needs .env
```

If a command can't run here (no Docker, no `.env`), say so plainly. Don't claim it passed.

## 5. Update docs in the same change

- Tick the ticket's acceptance-criteria boxes and set **Status** to `Done` (or `In review`).
- If the implementation proved the TRD wrong, fix the TRD. The code is the truth.
- If the ticket built something cross-cutting, change the foundation marker from **Planned** to **Built** and name the file (`core/money/money.ts`). Add an ADR if a decision changed.
- When the last ticket of a feature lands, update the TRD **Status**, `docs/roadmap.md` and the "Current state" table in `docs/README.md`.
- Deferred items go in a `## Deferred` section of the ticket, saying what they wait on (see `01-files/tickets/03-upload-intent.md`).

## 6. Commit only when asked

Don't commit unless the user asks. The work stays on the ticket's branch, uncommitted, for them to review.

When asked to commit:
- Commit on the ticket's branch, never on `main`.
- Stage only this ticket's changes, and never secrets (`.env`, credentials).
- One Conventional Commit: `<type>(<scope>): <subject>`, with the same type and scope as the branch (`feat/auth/sign-up` gives `feat(auth): implement sign-up`). The subject is imperative and lowercase, at most 72 characters, with no trailing period. The body names the ticket, any flagged conventions, and the migration's reversibility and deploy safety.
- If a check is still failing, say so before committing.

Don't push or open a PR unless asked. If asked, push the branch and write a PR description that links the ticket file and lists any flagged conventions.

## 7. Hand back

Report:
- what changed, with file links
- each acceptance criterion and the test that proves it
- the commands you ran and their results
- anything deferred or flagged
- the branch the work is on, and the commit if you were asked to make one
