import { getPgError } from "@/core/database/errors/pg-errors.js";
import { AppException } from "./app-exception.js";

// Not err.message: a Drizzle error's message holds the query parameters, titles included.
export const failureCode = (err: unknown): string => {
  if (err instanceof AppException) return err.code;
  return getPgError(err)?.code ?? (err instanceof Error ? err.name : "unknown");
};
