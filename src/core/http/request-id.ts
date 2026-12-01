import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export const REQUEST_ID_HEADER = "x-request-id";

// An incoming id lands in logs and response headers: accept only safe values.
const VALID_REQUEST_ID = /^[\w.-]{1,128}$/;

/**
 * Gives every request an id: the caller's `X-Request-Id` when well-formed,
 * a new UUID otherwise. Stored on the request headers and echoed in the response.
 */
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
  const incoming = req.headers[REQUEST_ID_HEADER];
  const id =
    typeof incoming === "string" && VALID_REQUEST_ID.test(incoming) ? incoming : randomUUID();

  req.headers[REQUEST_ID_HEADER] = id;
  if (!res.headersSent) res.setHeader(REQUEST_ID_HEADER, id);
  return id;
};
