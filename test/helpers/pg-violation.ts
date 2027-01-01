import { expect } from "vitest";
import { getPgError, PgErrorCode } from "@/core/database/errors/pg-errors.js";

const expectViolation = async (promise: Promise<unknown>, code: string, constraint: string) => {
  const err = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(err, `expected ${constraint} to reject the write`).toBeDefined();
  expect(getPgError(err)).toMatchObject({ code, constraint });
};

export const expectCheckViolation = (promise: Promise<unknown>, constraint: string) =>
  expectViolation(promise, PgErrorCode.CheckViolation, constraint);

export const expectUniqueViolation = (promise: Promise<unknown>, constraint: string) =>
  expectViolation(promise, PgErrorCode.UniqueViolation, constraint);

export const expectForeignKeyViolation = (promise: Promise<unknown>, constraint: string) =>
  expectViolation(promise, PgErrorCode.ForeignKeyViolation, constraint);
