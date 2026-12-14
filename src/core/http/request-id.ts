import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { REQUEST_ID_PATTERN } from "@nestjs/observe";

export const REQUEST_ID_HEADER = "x-request-id";

// Observe calls this as its traceIdGenerator, so the trace id, X-Request-Id and the problem's requestId are one value.
export const resolveRequestId = (
  req: { headers: Record<string, unknown> },
  mint: () => string = randomUUID,
): string => {
  const incoming = req.headers[REQUEST_ID_HEADER];
  const id = typeof incoming === "string" && REQUEST_ID_PATTERN.test(incoming) ? incoming : mint();
  req.headers[REQUEST_ID_HEADER] = id;
  return id;
};

export const requestIdMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
) => {
  assignRequestId(req, res);
  next();
};

// Assigns one if the middleware didn't run (e.g. an unmatched route).
export const assignRequestId = (req: IncomingMessage, res: ServerResponse): string => {
  const id = resolveRequestId(req);
  if (!res.headersSent) res.setHeader(REQUEST_ID_HEADER, id);
  return id;
};
