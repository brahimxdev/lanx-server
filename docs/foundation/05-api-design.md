# 05 — API Design

REST over JSON. Every feature TRD defines its endpoints using these rules.

## Base

- Base path: **`/api/v1`**: the global prefix `api/<API_VERSION>` set in `src/main.ts`, with `API_VERSION` defaulting to `v1`. The global prefix versions every route at once. Per-route versioning (Nest URI versioning) isn't enabled.
- Content type: `application/json`. Errors are `application/problem+json`.
- Authenticated routes: **Built (02-07):** `Authorization: Bearer <access JWT>` on every route unless it is `@Public()`. A missing token → `401 UNAUTHORIZED`, an expired one → `401 EXPIRED_TOKEN`, any other bad token → `401 INVALID_TOKEN`, all with `WWW-Authenticate: Bearer …` ([08](./08-security.md#owner-identity)).
- Public-link routes (planned): `/api/v1/public/<kind>/:token/...`, with no auth header.
- Webhooks (planned): `/api/v1/webhooks/<provider>`.
- Health checks: **Built (00 remainder):** version-neutral, outside the prefix (`/health/live`, `/health/ready`), public and never rate limited. A failed health check answers `503` with Terminus' body, not problem+json, because probes and load balancers read that format ([12](./12-infrastructure.md#health-checks-nestjsterminus)).
- Every response carries `X-Request-Id`. An incoming `X-Request-Id` that matches `^[A-Za-z0-9._:-]{1,128}$` (NestJS Observe's rule) is reused, so a load balancer or the web app can correlate its own logs. Any other value is replaced with a new time-ordered UUID (v7) minted by NestJS Observe. The same id is the problem body's `requestId` and the request's Observe trace id (`core/http/request-id.ts`), so a `requestId` from a user finds its trace.

## Resources and actions

| Operation | Method and path | Success |
|---|---|---|
| List | `GET /api/v1/invoices` | `200` `{ data: [...], nextCursor }` |
| Get | `GET /api/v1/invoices/:id` | `200` resource |
| Create | `POST /api/v1/invoices` | `201` resource |
| Update (partial) | `PATCH /api/v1/invoices/:id` | `200` resource |
| Delete / archive | `DELETE /api/v1/invoices/:id` | `204` |
| **State transition** | `POST /api/v1/invoices/:id/send` | `200` resource |

**State changes are explicit actions, never `PATCH { status }`.** For example `POST /proposals/:id/send`, `POST /contracts/:id/sign`, `POST /milestones/:id/complete`, `POST /invoices/:id/void`. Each action checks the state machine in [07 — Domain workflows](./07-domain-workflows.md).

Nested routes only for strict ownership: `GET /api/v1/projects/:id/milestones`.

Actions that create something other than the resource itself (a signed URL, a completion) are `POST` with `@HttpCode(HttpStatus.OK)`: `POST /api/v1/files/:id/complete`, `POST /api/v1/files/:id/download-url`. The built endpoints are listed in the [Files TRD §6](../features/01-files/trd.md#6-api) and the [Authentication TRD §6](../features/02-authentication/trd.md#6-api) (`POST /api/v1/auth/sign-up` and `POST /api/v1/auth/sign-in` are built, 02-08).

**Milestone schedules are written whole.** Because milestones must add up exactly to `totalAmount`, a schedule is sent as one document (`{ billingType, totalAmount, milestones: [...] }`) on the parent's create or `PATCH` (proposal, contract draft, manual project), never one milestone at a time. See [ADR-0011](../decisions/0011-fixed-and-milestone-billing.md).

## Request and response shape

- Field names are camelCase.
- IDs are UUIDv7 strings.
- Timestamps are ISO 8601 UTC: `"2026-11-25T08:15:00.000Z"`.
- Date-only fields are `"YYYY-MM-DD"`, interpreted in the owner's timezone.
- **Money** is an integer in minor units, with `currency` (ISO 4217) on the parent document:

  ```json
  { "currency": "USD", "subtotal": 120000, "tax": 9000, "total": 129000 }
  ```
- Single resources are returned **unwrapped**. Lists use `{ "data": [...], "nextCursor": "..." | null }`.
- Responses are built by mappers. Never return a raw database row (it would leak internal columns like `public_token_hash`).

## Validation

- Every body, query and param is validated with a **Zod** schema through the global `StandardSchemaValidationPipe` (`core/http/validation.ts`): `@Body({ schema: createUploadRequestSchema })`, `@Param("id", { schema: uuid })`.
- Body schemas are strict: unknown fields are rejected (`z.strictObject` / `.strict()`).
- Request and response types are inferred from the schemas in `<module>.schemas.ts` (`z.infer` / `z.input`).
- Shared primitives live in `core/http/schemas.ts`. Today: `uuid`, `professionCode` (our profession list), `countryCode` (assigned ISO 3166-1 alpha-2, uppercase) and `currencyCode` (active ISO 4217, uppercase), both closed lists from `core/reference` ([ADR-0016](../decisions/0016-iso-reference-lists-in-code.md)). Planned with the features that need them: `minorAmount` (non-negative safe integer), `isoDate`.
- Clients get the accepted values from `GET /reference/countries` (`{ code, name, defaultCurrency }`) and `GET /reference/currencies` (`{ code, name, symbol, narrowSymbol, minorUnits }`): public, `Cache-Control: public, max-age=86400`. `GET /reference/professions` (`{ code, label, category }`, by category then label, `other` last) serves the `professionCode` list the same way. Names, labels and symbols are English; `defaultCurrency` is only a pre-fill hint.
- Shared list schemas live in `core/http/pagination.ts`:
  - `paginationQuery`: `z.strictObject({ limit, cursor })`. `limit` is `z.coerce.number().int().min(1).max(100).default(25)`; `cursor` is a string of 1–512 characters. A list endpoint spreads `paginationQuery.shape` into its own `z.strictObject` query schema.
  - `listResponseSchema(item)`: `{ data: item[], nextCursor: string | null }`, for the endpoint's `standardSchema` response.
- Query strings arrive as strings, so numeric query params use `z.coerce.number()`. It still documents as `integer` in `/docs-json`.

## Pagination, filtering, sorting

**Built — 03 Client Management** (`core/http/pagination.ts`, `core/database/keyset.ts`, [03-01](../features/03-client-management/tickets/01-cursor-pagination.md)). First used by `GET /api/v1/clients` ([03-04](../features/03-client-management/tickets/04-list-and-search.md)), the reference list endpoint: `clients.schemas.ts` (`listClientsQuerySchema`), `ClientsRepository.listForOwner`, `ClientsService.list`.

- Cursor-based: `?limit=25&cursor=<opaque>`. Default 25, max 100.
- Query schemas are strict (`z.strictObject({ ...paginationQuery.shape, ... })`), so an unknown parameter (`?stauts=`) is `422 VALIDATION_FAILED`. Numbers are `z.coerce`d. An over-long cursor is `422`; one that is the right length but invalid is `400 INVALID_CURSOR`.
- The cursor encodes `(sortKey, id)`. Clients treat it as opaque.
- **Cursor format** (`core/http/pagination.ts`): base64url of `{"v":1,"s":"<sort>","k":<sort value>,"id":"<uuid>"}`, made by `encodeCursor(sort, { key, id })`. `k` is left out when the sort is `id` alone (the `createdAt` sorts, which use the time-ordered UUIDv7 `id`). The cursor binds the sort, but not the filters: changing a filter with an old cursor gives a valid but arbitrary page, so clients start over without a cursor. It is not signed: the owner filter always applies, so a forged cursor only moves within the caller's own rows.
- **Decoding:** `decodeCursor(raw, sort, keySchema)` parses the payload with one Zod schema. Bad base64url or JSON, `v` ≠ 1, `s` ≠ the request's `sort`, an `id` that isn't a uuid, or a `k` that fails `keySchema` (or is present when the sort has no key) → `400 INVALID_CURSOR`. A cursor over 512 characters fails the query schema first → `422 VALIDATION_FAILED`.
- **Querying** (`core/database/keyset.ts`, imported by path): the repository adds `afterKey({ key, id }, direction, cursor)` to its `WHERE` (`(key, id) > ($k, $id)`, `<` when descending, or `id > $id` with no key) and orders by `...keysetOrder({ key, id }, direction)`. `key` may be SQL such as `lower(display_name)`. It fetches `limit + 1` rows, and `toPage(rows, limit, cursorOf)` drops the extra row and encodes `nextCursor` from the last row kept, or returns `null` when there was no extra row.
- **Sort keys computed in SQL:** when the key is an expression such as `lower(display_name)`, the repository selects it as an extra column (`sortKey`) and the cursor carries that value. Never recompute it in JS: `toLowerCase()` and Postgres `lower()` can disagree on some unicode, and the cursor must match the index exactly. Keep the `ORDER BY` the same expression as the index (`clients_owner_display_name_idx` on `(owner_id, lower(display_name), id)`) so an index scan serves the page.
- **`createdAt` sorts use `id`:** UUIDv7 ids are time-ordered, so `?sort=-createdAt` orders by `id` alone. A `created_at` key would lose its microseconds in a JS `Date` and skip or repeat rows.
- **Search** (`?q=`): `ILIKE … ESCAPE '\'` on each searched column, combined with `OR`, with a pattern from a `toLikePattern` that escapes `\`, `%` and `_` (`modules/clients/domain/search.ts`). Write `ESCAPE` explicitly with `sql`, because Drizzle's `ilike()` leaves it out. It is one more `AND` predicate, so search results page the same way.
- Filters are explicit query params defined per endpoint: `?status=open&clientId=...`. Query strings are parsed with `qs`, so nested params work.
- Sorting: `?sort=-createdAt`, limited to fields each endpoint allows.

## Errors (RFC 9457)

```json
{
  "success": false,
  "type": "https://docs.lanx.app/errors/malformed-request",
  "errorCode": "MALFORMED_REQUEST",
  "title": "Malformed request",
  "statusCode": 400,
  "detail": "The request body is not valid JSON.",
  "instance": "/api/v1/invoices",
  "requestId": "a9f8eea7-eeec-4c42-9830-354656cae71e"
}
```

`type`, `title`, `detail` and `instance` are the standard RFC 9457 members. `success`, `errorCode`, `statusCode` and `requestId` are deliberate extensions: `statusCode` stands in for the standard `status`, and `errorCode` is the stable value clients switch on. Extensions given at the throw site can't override these members.

Validation errors (`422 VALIDATION_FAILED`) add `errors`, one entry per invalid field:

```json
{
  "errorCode": "VALIDATION_FAILED",
  "statusCode": 422,
  "errors": [
    { "path": "lineItems.0.quantity", "message": "Too small: expected number to be >0" },
    { "path": "currency", "message": "Invalid input" }
  ]
}
```

| Status | When |
|---|---|
| 400 | Malformed request (bad JSON, bad cursor) |
| 401 | Missing or invalid identity |
| 403 | Authenticated but not allowed (e.g. email not verified, payments not set up) |
| 404 | Not found **or not owned by the caller**. Never reveal that another user's record exists. |
| 409 | State conflict (wrong status for this action, duplicate) |
| 410 | Gone: an expired upload window (`FILE_UPLOAD_EXPIRED`); later, a revoked or expired public link |
| 413 | Request body larger than the adapter limit, 1 MB (`PAYLOAD_TOO_LARGE`) |
| 422 | Validation failed, or a business rule rejected the input (`FILE_TOO_LARGE`) |
| 429 | Too many requests (`FILE_TOO_MANY_PENDING`; the throttler later) |
| 503 | A dependency is unavailable (Postgres, storage, jobs Redis). Sent with `Retry-After: 5`. |
| 5xx | Unexpected. Logged with stack trace; client sees `500 INTERNAL_ERROR` and a generic message. |

`type` is always `https://docs.lanx.app/errors/<code in kebab-case>` (`errorTypeUri`), and the response is `Content-Type: application/problem+json`.

**Where codes come from** (`core/errors`):

| Source | Codes |
|---|---|
| `platform-errors.ts` (no prefix) | Request: `BAD_REQUEST`, `MALFORMED_REQUEST`, `INVALID_CURSOR`, `METHOD_NOT_ALLOWED`, `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE`, `VALIDATION_FAILED`, `TOO_MANY_REQUESTS`, `INTERNAL_ERROR`, `SERVICE_UNAVAILABLE`. Auth: `UNAUTHORIZED`, `INVALID_CREDENTIALS`, `INVALID_TOKEN`, `EXPIRED_TOKEN`, `EMAIL_NOT_VERIFIED`, `FORBIDDEN`. Idempotency: `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_INVALID`, `IDEMPOTENCY_KEY_IN_USE`, `IDEMPOTENCY_KEY_REUSED`. Resources: `NOT_FOUND`, `ALREADY_EXISTS`, `CONFLICT`. |
| `<module>.errors.ts` | Module codes with the module prefix (`FILE_*`; see [Files TRD §6](../features/01-files/trd.md#errors)). See [04 — Errors](./04-code-conventions.md#errors). |
| `mappers/database.ts` | Postgres unavailable or query timeout → `503 SERVICE_UNAVAILABLE`; unique violation → `409 ALREADY_EXISTS`; foreign key violation → `409 CONFLICT`. |
| `mappers/storage.ts` | `@nestjs/storage` service error → `503`; file not found → `404`; invalid key or body length → `400`; key conflict → `409`; signed URL error → `403`. |
| `mappers/queue.ts` | `QueueUnavailableError` (jobs Redis down) → `503`. |
| Nest `HttpException` with no code | Mapped by status (`errorForStatus`): 400, 401, 403, 404, 405, 409, 413, 415, 422, 429 and 503 each have a platform code; any other 4xx → `BAD_REQUEST`, anything else → `INTERNAL_ERROR`. Messages are kept only below 500. An unknown route is `404 NOT_FOUND`. |
| Body parser | Invalid JSON → `MALFORMED_REQUEST`; too large → `PAYLOAD_TOO_LARGE`. |

## Idempotency

**Built — 02 Authentication** (`core/idempotency/`, [02-03](../features/02-authentication/tickets/03-idempotency.md)). `@nestjs/idempotency` is global in the api; a route opts in with `@Idempotent()` (optional key) or `@Idempotent({ required: true })`.

- **Store:** `DrizzleIdempotencyStore` on Postgres (`idempotency_keys`, [06](./06-data-model.md)). Expired rows are pruned hourly by the `idempotency-prune` scheduler.
- **Scope:** `req.user.id`, so a key from user A never replays for user B. Public routes pass their own `scope` (e.g. `(req) => req.params.token`).
- **Replay:** a retry with the same key and body gets the stored response with `Idempotent-Replayed: true` (exposed by CORS). Records live 24 h (package default).
- **Only 2xx responses are stored** (`storeIf: status < 400`). A 4xx `AppException` rolled back, so the key is released and a retry runs again and returns its own code. The package would otherwise store it as a generic `HttpException` and the replay would lose its code.
- **Errors** (platform codes, mapped in `core/errors/mappers/idempotency.ts`): `400 IDEMPOTENCY_KEY_REQUIRED`, `400 IDEMPOTENCY_KEY_INVALID` (keys are 1–255 printable ASCII characters), `409 IDEMPOTENCY_KEY_IN_USE` + `Retry-After` (the first request is still running), `422 IDEMPOTENCY_KEY_REUSED` (same key, different body). A store timeout answers `503 SERVICE_UNAVAILABLE`.

Requests that create or move money, or send something to a client, **require** an `Idempotency-Key` header:

- `POST /api/v1/invoices` (including creating a milestone's invoice with `milestoneId`), `POST /api/v1/invoices/:id/send`
- `POST /api/v1/milestones/:id/complete` (triggers the milestone's invoice)
- `POST /api/v1/proposals/:id/send`, `POST /api/v1/contracts/:id/send`
- `POST /api/v1/public/invoices/:token/checkout`
- `POST /api/v1/files/uploads` (optional; built in 02-03)

Feature TRDs may add to this list. Until then, endpoints are made safe to repeat by design: `POST /files/:id/complete` returns the current file when it's already `processing` or `ready`.

## Public endpoints

**Planned — 04 Proposals.**

- Return a **minimal public DTO**: what the client needs to see, never internal IDs of other records, owner email settings, notes or token hashes.
- Rate-limited more strictly than authenticated routes.
- First view sets `viewedAt` on the document (once) and records an activity entry.
- Revoked or expired tokens return `410` with code `PUBLIC_LINK_INACTIVE`.

## OpenAPI

**Built — 02 Authentication** (`core/http/openapi.ts`, [02-04](../features/02-authentication/tickets/04-openapi.md)).

- `setupOpenApi(app, config)`, called from `configureHttp`, mounts `@nestjs/swagger` at `/docs` (UI) and `/docs-json` (the document), outside the `/api/<version>` prefix (`useGlobalPrefix: false`). In production (`APP_ENV=production`) neither route exists, so both return `404`.
- The document's server is the `API_DOMAIN` origin. Paths carry the global prefix (`/api/v1/files/uploads`), so the server URL must not repeat it.
- One bearer security scheme (`bearer`). Owner controllers take `@ApiBearerAuth()` at class level. Public routes (`@Public()`) don't.
- **Zod feeds OpenAPI natively, with no converter.** `@nestjs/swagger` reads Zod 4's `~standard.jsonSchema` (target `openapi-3.0`):
  - request bodies and parameters come from the `schema` passed to `@Body({ schema })` and `@Param(..., { schema })`, with nothing to add
  - responses come from `standardSchema` on `@ApiOkResponse` / `@ApiCreatedResponse` (and the other `@Api*Response` decorators): `@ApiOkResponse({ standardSchema: fileResponseSchema })`. Every route documents its success response this way. `204` routes use `@ApiNoContentResponse()`.
- Prefer schemas that convert. `.transform()` and `.refine()` have no JSON Schema, and an unconvertible schema makes document generation throw. If one is unavoidable, pass `standardSchemaConverter` (e.g. `zod-openapi`) to `SwaggerModule.createDocument` for that case only.
- Each auth ticket annotates its own routes.
