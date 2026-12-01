# 05 — API Design

REST over JSON. Every feature TRD defines its endpoints using these rules.

## Base

- Base path: `/v1`. Breaking changes mean `/v2` for the affected routes (Nest URI versioning).
- Content type: `application/json`. Errors are `application/problem+json`.
- Authenticated routes: `Authorization: Bearer <access JWT>`.
- Public-link routes: `/v1/public/<kind>/:token/...`, with no auth header.
- Webhooks: `/v1/webhooks/<provider>`.
- Version-neutral routes (health checks only) have no `/v1` prefix. A failed health check answers `503` with Terminus' body (`status`, `info`, `error`, `details`), not problem+json, because probes and load balancers read that format.
- Every response carries `X-Request-Id` (a UUIDv7, also exposed to the web app through CORS). A well-formed UUID sent in `X-Request-Id` is reused, so a load balancer or the web app can correlate its own logs. Any other value is ignored and a new ID is generated.

## Resources and actions

| Operation | Method and path | Success |
|---|---|---|
| List | `GET /v1/invoices` | `200` `{ data: [...], nextCursor }` |
| Get | `GET /v1/invoices/:id` | `200` resource |
| Create | `POST /v1/invoices` | `201` resource |
| Update (partial) | `PATCH /v1/invoices/:id` | `200` resource |
| Delete / archive | `DELETE /v1/invoices/:id` | `204` |
| **State transition** | `POST /v1/invoices/:id/send` | `200` resource |

**State changes are explicit actions, never `PATCH { status }`.** For example `POST /proposals/:id/send`, `POST /contracts/:id/sign`, `POST /milestones/:id/complete`, `POST /invoices/:id/void`. Each action checks the state machine in [07 — Domain workflows](./07-domain-workflows.md).

Nested routes only for strict ownership: `GET /v1/projects/:id/milestones`.

**Milestone schedules are written whole.** Because milestones must add up exactly to `totalAmount`, a schedule is sent as one document (`{ billingType, totalAmount, milestones: [...] }`) on the parent's create or `PATCH` (proposal, contract draft, manual project), never one milestone at a time. See [07 — Domain workflows](./07-domain-workflows.md#milestone-schedule-rules).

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

- Every body, query and param is validated with a **Zod** schema via `StandardSchemaValidationPipe`.
- Schemas are strict: unknown fields are rejected (`.strict()`).
- Shared primitives live in `core/http/schemas.ts`: `uuid`, `currencyCode`, `minorAmount` (non-negative safe integer), `isoDate`, `pagination`.

## Pagination, filtering, sorting

- Cursor-based: `?limit=25&cursor=<opaque>`. Default 25, max 100.
- The cursor encodes `(sortKey, id)`. Clients treat it as opaque.
- Filters are explicit query params defined per endpoint: `?status=open&clientId=...`.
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
  "instance": "/v1/invoices",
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
| 401 | Missing or invalid token |
| 403 | Authenticated but not allowed (e.g. email not verified, payments not set up) |
| 404 | Not found **or not owned by the caller**. Never reveal that another user's record exists. |
| 409 | State conflict (wrong status for this action, duplicate) |
| 410 | Public link revoked or expired |
| 413 | Request body larger than 1 MB (`PAYLOAD_TOO_LARGE`) |
| 422 | Validation failed |
| 429 | Rate limited |
| 5xx | Unexpected. Logged with stack trace; client sees `500 INTERNAL_ERROR` and a generic message. |

`type` is always `https://docs.lanx.app/errors/<code in kebab-case>`, and the response is `Content-Type: application/problem+json`. The platform codes (no module prefix) are listed in [TRD 00 §6](../features/00-platform-setup/trd.md#error-codes) and defined in `core/errors/platform-errors.ts`. Module codes carry the module prefix and live in each module's `<module>.errors.ts` (see [04 — Code conventions](./04-code-conventions.md#errors)). A client error Nest raises that has no code of its own (405, 414, 415) keeps its status and gets a code from the status text (`URI_TOO_LONG`).

## Idempotency

Requests that create or move money, or send something to a client, **require** an `Idempotency-Key` header (handled by `@nestjs/idempotency`):

- `POST /v1/invoices` (including creating a milestone's invoice with `milestoneId`), `POST /v1/invoices/:id/send`
- `POST /v1/milestones/:id/complete` (triggers the milestone's invoice)
- `POST /v1/proposals/:id/send`, `POST /v1/contracts/:id/send`
- `POST /v1/public/invoices/:token/checkout`

Feature TRDs may add to this list.

## Public endpoints

- Return a **minimal public DTO**: what the client needs to see, never internal IDs of other records, owner email settings, notes or token hashes.
- Rate-limited more strictly than authenticated routes.
- First view sets `viewedAt` on the document (once) and records an activity entry.
- Revoked or expired tokens return `410` with code `PUBLIC_LINK_INACTIVE`.

## OpenAPI

- Generated with `@nestjs/swagger` and served at `/docs` outside production.
- The Auth feature ticket that sets up validation must confirm how Zod schemas feed into OpenAPI with the current Nest version, then record the approach here.
