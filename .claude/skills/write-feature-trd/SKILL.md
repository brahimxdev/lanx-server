---
name: write-feature-trd
description: Write the TRD and ticket files for the next Lanx feature (docs/features/NN-<feature>/), following the roadmap, the foundation docs and the templates. Use when asked to plan, design, spec or write the TRD for a feature (e.g. "write the TRD for 02 Authentication", "plan client management"), or to break a feature into tickets.
argument-hint: "<NN or feature name, e.g. 02 or authentication>"
---

# Write a feature TRD

You are writing `docs/features/NN-<feature>/trd.md` and its `tickets/` for **$ARGUMENTS**. The TRD is written just before the feature is built and must let an agent build each ticket without guessing. Write docs only: no code in this skill.

## 1. Gather context (read closely, but only what's relevant)

Context budget: find sections with `grep -n '^##' <file>` and Read the ranges you need. Never read a whole 30–70 KB TRD or dump several files with `cat`. For Done features, read `docs/features/NN-*/summary.md` (status, deferred items, consumer guide) instead of their TRD.

1. `docs/README.md`: rules, "Built vs planned", workflow.
2. `docs/roadmap.md`: find the feature's row. Note **Depends on**, **Delivers** and **Notes**, and the "Cross-cutting work" table (things this feature must build in `core/`).
3. Check every dependency is actually built: its roadmap status is Done and the module exists under `src/modules/`. If one isn't, stop and tell the user.
4. `docs/features/00-platform-setup/trd.md` §4 "Not yet built": platform gaps assigned to this feature become part of its scope.
5. Other TRDs for items **deferred to this feature** (`grep -rn "<NN>\|<Feature name>" docs/features/`). Files deferred the rate limit, `Idempotency-Key` and the auth guard to 02, for example.
6. `docs/foundation/00-rules-digest.md`, then the foundation sections that mention this feature: `grep -n -i '<feature or entity>' docs/foundation/*.md | head -40`, and read those sections closely. They often already fix tables, transitions, events and open questions. Open other foundation sections only when the TRD has to cite them.
7. `docs/decisions/`: ADR titles first (`ls`), then only the ADRs that constrain the feature.
8. The bar for detail and tone: the latest TRD's headings (`grep -n '^#' docs/features/03-*/trd.md`), one of its sections, and one of its tickets. Not the whole document.
9. The code the feature builds on (`src/core/**`, existing tables), so the TRD cites what really exists. List exports with `grep -n '^export'` rather than reading whole files. When docs and code disagree, the code is right: note the doc fix in §14.
10. Before choosing any library, check the first-party `@nestjs/*` packages in `AGENTS.md` (already in context) and `https://docs.nestjs.com/llms.txt`.

## 2. Settle decisions before writing

List the open questions you found (from 08 Security, the roadmap notes, gaps in the foundation). For each, either:
- the foundation already answers it: cite it, or
- it's a real choice: use **AskUserQuestion** with a recommended option. Don't invent a convention silently.

A decision that changes the foundation needs an ADR. Draft it in `docs/decisions/NNNN-<slug>.md` (next free number, same format as the existing ones) and add it to `docs/decisions/README.md`.

## 3. Write the TRD

Copy `docs/features/_templates/feature-trd.md` to `docs/features/NN-<feature>/trd.md`, then fill in every section.

- **Keep every section.** If one doesn't apply, write `N/A — <why>`.
- **Refer to the foundation, don't restate it.** Link sections (`[08 — Security](../../foundation/08-security.md#...)`) instead of copying rules. Never contradict it. If the feature must break a rule, the foundation and an ADR change first (§14).
- **Built vs Planned:** anything the feature relies on that isn't built yet is either built by one of its tickets or listed under prerequisites (like Files §2a).
- **§4 Data model:** full columns with types, constraints, indexes and `CHECK`s. `owner_id` on every owner-scoped table. Say whether each unique constraint is per owner or global, and why. Money is integer minor units with a `currency` (ADR-0004). Use snake_case and plural table names.
- **§5 State machine:** every transition with its guard and side effects. Write it so it maps onto `domain/<entity>-status.ts` (the `TRANSITIONS` record / `assertTransition` / `allowedFrom` pattern from `src/modules/files/domain/file-status.ts`).
- **§6 API:** method, path under `/api/v1`, auth, Idempotency-Key, purpose. For non-trivial endpoints add the Zod request schema, a JSON response example and the error codes. Error codes are `SCREAMING_SNAKE` with the module prefix, plus platform codes where they fit.
- **§7 Events and jobs:** topics `<entity>.<past-tense-verb>` with payloads. Consumers named `<module>.<what-it-does>` with their idempotency strategy. Queues, jobs and schedulers with jobId rules (09, ADR-0014).
- **§9 Failure modes:** at least every row of the template, plus feature-specific rows. Each row names the mechanism that enforces it (conditional UPDATE, unique index, jobId, guard → 409, …).
- **§12 Testing:** only the feature-specific cases. The generic requirements already live in 11.
- **§14:** list each foundation doc and ADR the feature will update, and which **Planned** markers it changes to **Built**.
- **§15 Consumer guide:** fill it in if other modules will call this module's service.
- Use plain, direct sentences with no filler. Match the Files TRD's density.

## 4. Break it into tickets

Fill in TRD §13, then write one file per ticket at `docs/features/NN-<feature>/tickets/TT-<slug>.md` from `docs/features/_templates/ticket.md`.

- One ticket ≈ one PR ≈ one focused agent session. Split anything **L**.
- Usual order: core prerequisites → tables + migration + repository → domain logic → one ticket per use case or endpoint group → handlers and jobs → e2e flow.
- Every ticket links the TRD sections it implements (`TRD §6 POST /api/v1/...`, `§9 rows 2–3`).
- **Do / Don't:** name the neighbouring ticket that owns each excluded item.
- **Implementation notes:** exact file paths following the module layout in 04, key signatures, the §9 rows covered, and migration notes (reversible? safe before deploy? backfill?).
- **Acceptance criteria** and **Tests required** are concrete and checkable, and name the spec files (`<module>.<use-case>.int.spec.ts`). Keep the template's standing checkboxes (ownership isolation, event on commit, idempotent handler) where they apply.
- **Status:** `Todo`.

## 5. Update the index docs

- `docs/roadmap.md`: link the TRD in the feature's row and set the status to `In progress` once the TRD is accepted (leave `Planned` while it's a draft).
- `docs/README.md` "Current state" table, if the row changes.

## 6. Hand back

Tell the user:
- the TRD path and the ticket list (one line each)
- the decisions made, and any ADRs drafted
- the open questions left in §14
- the foundation edits this feature will need

Don't commit unless asked. When you do, use `docs(<feature>): add TRD and tickets`.
