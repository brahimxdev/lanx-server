import { DrizzleQueryError } from "drizzle-orm";

/** SQLSTATE codes this app reacts to. https://www.postgresql.org/docs/current/errcodes-appendix.html */
export const PgErrorCode = {
  UniqueViolation: "23505",
  ForeignKeyViolation: "23503",
  NotNullViolation: "23502",
  CheckViolation: "23514",
  InvalidTextRepresentation: "22P02",
  QueryCanceled: "57014",
  AdminShutdown: "57P01",
  CannotConnectNow: "57P03",
  TooManyConnections: "53300",
} as const;

export interface PgError extends Error {
  code: string;
  constraint?: string;
  detail?: string;
  table?: string;
}

const driverError = (err: unknown): unknown => (err instanceof DrizzleQueryError ? err.cause : err);

export const getPgError = (err: unknown): PgError | undefined => {
  const candidate = driverError(err);
  if (
    candidate instanceof Error &&
    typeof (candidate as PgError).code === "string" &&
    /^[0-9A-Z]{5}$/.test((candidate as PgError).code)
  ) {
    return candidate as PgError;
  }
  return undefined;
};

export const isUniqueViolation = (err: unknown, constraint?: string): boolean => {
  const pg = getPgError(err);
  return (
    pg?.code === PgErrorCode.UniqueViolation &&
    (constraint === undefined || pg.constraint === constraint)
  );
};

export const isForeignKeyViolation = (err: unknown, constraint?: string): boolean => {
  const pg = getPgError(err);
  return (
    pg?.code === PgErrorCode.ForeignKeyViolation &&
    (constraint === undefined || pg.constraint === constraint)
  );
};

export const isCheckViolation = (err: unknown, constraint?: string): boolean => {
  const pg = getPgError(err);
  return (
    pg?.code === PgErrorCode.CheckViolation &&
    (constraint === undefined || pg.constraint === constraint)
  );
};

export const isQueryTimeout = (err: unknown): boolean =>
  getPgError(err)?.code === PgErrorCode.QueryCanceled;

const UNAVAILABLE_NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EAI_AGAIN",
]);
const UNAVAILABLE_PG_CODES = new Set<string>([
  PgErrorCode.AdminShutdown,
  PgErrorCode.CannotConnectNow,
  PgErrorCode.TooManyConnections,
]);

export const isDatabaseUnavailable = (err: unknown): boolean => {
  const cause = driverError(err);
  if (!(cause instanceof Error)) return false;

  const code = (cause as NodeJS.ErrnoException).code;
  if (code && (UNAVAILABLE_NETWORK_CODES.has(code) || UNAVAILABLE_PG_CODES.has(code))) {
    return true;
  }

  return /timeout exceeded when trying to connect|Connection terminated/i.test(cause.message);
};
