import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { REQUEST_ID_PATTERN } from "@nestjs/observe";

export const REQUEST_ID_HEADER = "x-request-id";

/**
 * The request's id: the caller's `X-Request-Id` when well-formed (NestJS Observe's own rule, so
 * the trace adopts exactly the ids this keeps), otherwise `mint()`. Written back to the request
 * headers, so every later reader (the middleware, the problem filter) sees the same id.
 *
 * NestJS Observe calls this first, as its `traceIdGenerator` (`core/observability/observe.ts`),
 * minting a time-ordered id; the trace id, `X-Request-Id` and the problem body's `requestId`
 * are then one value.
 */
export const resolveRequestId = (
  req: { headers: Record<string, unknown> },
  mint: () => string = randomUUID,
): string => {
  const incoming = req.headers[REQUEST_ID_HEADER];
  const id = typeof incoming === "string" && REQUEST_ID_PATTERN.test(incoming) ? incoming : mint();
  req.headers[REQUEST_ID_HEADER] = id;
  return id;
};

/** Gives every request an id and echoes it in the response. */
export const requestIdMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
) => {
  assignRequestId(req, res);
  next();
};

/** The request's id, assigning one if the middleware didn't run (e.g. an unmatched route). */
export const assignRequestId = (req: IncomingMessage, res: ServerResponse): string => {
  const id = resolveRequestId(req);
  if (!res.headersSent) res.setHeader(REQUEST_ID_HEADER, id);
  return id;
};
