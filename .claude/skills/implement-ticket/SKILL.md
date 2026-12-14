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

## 1. Load context: lean, in this order

`AGENTS.md` is already in context, so don't re-read it.

1. The ticket. Check **Depends on**: every listed ticket must be `Done`. If one isn't, stop and say so.
2. `docs/foundation/00-rules-digest.md`: the hard rules from 04–11 on one page. It replaces reading 04 and 11 in full.
3. The TRD: **only the sections the ticket links**, plus the §9 and §10 rows it covers. Run `grep -n '^##' trd.md`, then Read with `offset`/`limit`. Never read a whole TRD. For a Done feature you depend on, read its `summary.md`, not its TRD.
4. Foundation docs: only a specific section the digest points to or the ticket links (`05` endpoints, `06` tables, `07` state, `08` access, `09` events and jobs). Same grep-then-range approach.
5. Code shape: the skeleton for each file kind is in `.claude/skills/new-module/templates/*.tmpl` (table, repository, service with transaction + `assertTransition` + `DomainEvents`, controller, schemas, mapper, errors, events, domain status, int spec). Read only the templates for the files you're writing. For something the templates don't cover, `grep -n` the reference and read just that function:
   - CRUD, list, search, cursor pagination, archive/restore, ownership suite: `src/modules/clients/`
   - queue, processor, handler, scheduler, worker module, presigned URLs: `src/modules/files/`
   - test helpers: `ls test/factories test/fakes`, and open only the one you need.
6. If the ticket needs something marked **Planned** in the foundation, the ticket builds it first, to the foundation's spec, in `core/`. Never code against it as though it exists.
7. If the ticket creates a new module, run the `new-module` skill first, or follow its checklist.

**Reading discipline** (context is the budget):
- Use the Read tool, not `cat`/`sed`/`for f in …; do cat` dumps. Never concatenate several files into one output.
- Cap searches: `grep -rn … | head -30`, `find … | head`. Exclude `node_modules`, `dist`, `*.tsbuildinfo` and lockfiles.
- Don't re-read a file you just wrote or edited, or one already read this session.
- Read `node_modules/@nestjs/*` type definitions with `grep -n` for the symbol, never whole `.d.ts`/`.js` files.

## 2. Plan briefly

Before editing, write a short plan in chat: the files to create or change, the migration (if any), and the tests that prove each acceptance criterion. Only stop to ask when the ticket, TRD and foundation genuinely don't decide something. Per `docs/README.md`: **don't invent conventions**. If nothing covers it, pick the most Files-like option and flag it for the PR description.

## 3. Build

Follow the hard rules in `00-rules-digest.md` (layers, ESM, config, errors, logging, money, outbox, jobs).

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

While iterating, run **only the spec you're working on** (`npx vitest run --config ./vitest.config.int.ts src/modules/x/__tests__/x.create.int.spec.ts --reporter=dot`). Run the full suites once at the end, with quiet output:

```bash
npm run lint 2>&1 | tail -20
npx tsc --noEmit --pretty false 2>&1 | head -40
npm test -- --reporter=dot 2>&1 | tail -40
npm run test:int -- --reporter=dot 2>&1 | tail -40   # needs Docker for Testcontainers
npm run test:e2e -- --reporter=dot 2>&1 | tail -40   # only if the ticket has e2e tests; needs .env
```

On a failure, rerun just the failing file for the full error, not the whole suite.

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

First, check the comments you added: `git diff -U0 | grep -E '^\+\s*(//|/\*|\*)'`. Delete every one that restates the code (00-rules-digest, Code). Keep only a non-obvious *why*.

Report:
- what changed, with file links
- each acceptance criterion and the test that proves it
- the commands you ran and their results
- anything deferred or flagged
- the branch the work is on, and the commit if you were asked to make one
