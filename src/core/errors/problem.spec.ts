import {
  HttpException,
  ImATeapotException,
  InternalServerErrorException,
  NotFoundException,
} from "@nestjs/common";
import { DrizzleQueryError } from "drizzle-orm";
import { StorageFileNotFoundError, StorageServiceError } from "@nestjs/storage";
import { describe, expect, it } from "vitest";
import { QueueUnavailableError } from "@/core/queues/queue-unavailable-error.js";
import { AppException } from "./app-exception.js";
import { defineModuleErrors } from "./error-definition.js";
import { PlatformErrors } from "./platform-errors.js";
import { toProblem } from "./problem.js";

const bodyParserError = (status: number, type: string) =>
  Object.assign(new Error("raw parser message"), { status, type });

describe("toProblem", () => {
  it("maps a module's own error with its code, title and status", () => {
    const InvoicesErrors = defineModuleErrors("INVOICE", {
      INVOICE_NOT_EDITABLE: {
        status: 409,
        title: "Invoice not editable",
        detail: "Only draft invoices can be edited.",
      },
    });
    const { problem, log } = toProblem(new AppException(InvoicesErrors.INVOICE_NOT_EDITABLE));
    expect(problem).toEqual({
      success: false,
      type: "https://docs.lanx.app/errors/invoice-not-editable",
      errorCode: "INVOICE_NOT_EDITABLE",
      title: "Invoice not editable",
      statusCode: 409,
      detail: "Only draft invoices can be edited.",
    });
    expect(log).toBe(false);
  });

  it("passes an AppException's headers on, and has none otherwise", () => {
    const headers = { "Retry-After": "5" };
    expect(toProblem(new AppException(PlatformErrors.CONFLICT, { headers })).headers).toEqual(
      headers,
    );
    expect(toProblem(new AppException(PlatformErrors.CONFLICT)).headers).toBeUndefined();
  });

  it("maps a platform AppException to its definition", () => {
    const { problem, log } = toProblem(new AppException(PlatformErrors.INVALID_TOKEN));
    expect(problem).toEqual({
      success: false,
      type: "https://docs.lanx.app/errors/invalid-token",
      errorCode: "INVALID_TOKEN",
      title: "Invalid token",
      statusCode: 401,
      detail: "The access token is invalid.",
    });
    expect(log).toBe(false);
  });

  it("maps PUBLIC_LINK_INACTIVE to 410", () => {
    const { problem, log } = toProblem(new AppException(PlatformErrors.PUBLIC_LINK_INACTIVE));
    expect(problem).toEqual({
      success: false,
      type: "https://docs.lanx.app/errors/public-link-inactive",
      errorCode: "PUBLIC_LINK_INACTIVE",
      title: "Link no longer active",
      statusCode: 410,
      detail: "This link has been revoked or has expired.",
    });
    expect(log).toBe(false);
  });

  it("uses the detail and extensions given at the throw site", () => {
    const { problem } = toProblem(
      new AppException(PlatformErrors.NOT_FOUND, {
        detail: "Invoice 1 not found.",
        extensions: { invoiceId: "1" },
      }),
    );
    expect(problem).toMatchObject({
      detail: "Invoice 1 not found.",
      invoiceId: "1",
      statusCode: 404,
    });
  });

  it("doesn't let extensions override reserved members", () => {
    const { problem } = toProblem(
      new AppException(PlatformErrors.FORBIDDEN, {
        extensions: { statusCode: 200, errorCode: "NOPE" },
      }),
    );
    expect(problem).toMatchObject({ statusCode: 403, errorCode: "FORBIDDEN" });
  });

  it("keeps the message passed to a Nest exception", () => {
    const { problem } = toProblem(new NotFoundException("Cannot GET /nope"));
    expect(problem).toMatchObject({
      errorCode: "NOT_FOUND",
      statusCode: 404,
      detail: "Cannot GET /nope",
    });
  });

  it("uses the registry detail for a bare Nest exception", () => {
    const { problem } = toProblem(new NotFoundException());
    expect(problem.detail).toBe("The requested resource does not exist.");
  });

  it("keeps the status of an unmapped 4xx", () => {
    const { problem } = toProblem(new ImATeapotException());
    expect(problem).toMatchObject({ errorCode: "BAD_REQUEST", statusCode: 418 });
  });

  it("hides the message of a 5xx Nest exception", () => {
    const { problem, log } = toProblem(new InternalServerErrorException("db password wrong"));
    expect(problem.detail).toBe("Quote the requestId if you contact support.");
    expect(log).toBe(true);
  });

  it("maps a 503 HttpException to SERVICE_UNAVAILABLE", () => {
    const { problem } = toProblem(new HttpException("down", 503));
    expect(problem).toMatchObject({ errorCode: "SERVICE_UNAVAILABLE", statusCode: 503 });
  });

  it("maps body-parser errors without echoing their message", () => {
    expect(toProblem(bodyParserError(400, "entity.parse.failed")).problem).toMatchObject({
      errorCode: "MALFORMED_REQUEST",
      statusCode: 400,
      detail: "The request body is not valid JSON.",
    });
    expect(toProblem(bodyParserError(413, "entity.too.large")).problem).toMatchObject({
      errorCode: "PAYLOAD_TOO_LARGE",
      statusCode: 413,
    });
    expect(toProblem(bodyParserError(415, "charset.unsupported")).problem.errorCode).toBe(
      "UNSUPPORTED_MEDIA_TYPE",
    );
  });

  it("unwraps body-parser errors the NodeAdapter wrapped in an HttpException", () => {
    const wrapped = new HttpException("Unexpected token n", 400, {
      cause: bodyParserError(400, "entity.parse.failed"),
    });
    expect(toProblem(wrapped).problem).toMatchObject({
      errorCode: "MALFORMED_REQUEST",
      detail: "The request body is not valid JSON.",
    });
  });

  describe("database errors", () => {
    const pgError = (code: string, extra: Record<string, unknown> = {}) =>
      Object.assign(new Error("pg says no"), { code, ...extra });
    const query = (cause: Error) => new DrizzleQueryError("insert into users ...", [], cause);

    it("maps a unique violation to ALREADY_EXISTS without leaking pg's detail", () => {
      const { problem, log, headers } = toProblem(
        query(pgError("23505", { constraint: "users_email_key", detail: "Key (email)=(a@b.c)" })),
      );
      expect(problem).toMatchObject({ errorCode: "ALREADY_EXISTS", statusCode: 409 });
      expect(JSON.stringify(problem)).not.toContain("a@b.c");
      expect(log).toBe(false);
      expect(headers).toBeUndefined();
    });

    it("maps a foreign key violation to CONFLICT", () => {
      expect(toProblem(query(pgError("23503"))).problem).toMatchObject({
        errorCode: "CONFLICT",
        statusCode: 409,
      });
    });

    it.each([
      [
        "a refused connection",
        query(Object.assign(new Error("connect"), { code: "ECONNREFUSED" })),
      ],
      ["a pool timeout", query(new Error("timeout exceeded when trying to connect"))],
      ["too many connections", query(pgError("53300"))],
      ["a statement timeout", query(pgError("57014"))],
      // db.transaction() connects outside any query, so this one arrives unwrapped.
      ["an unwrapped connection error", Object.assign(new Error("c"), { code: "ECONNREFUSED" })],
    ])("maps %s to a logged SERVICE_UNAVAILABLE with Retry-After", (_, error) => {
      const { problem, log, headers } = toProblem(error);
      expect(problem).toMatchObject({ errorCode: "SERVICE_UNAVAILABLE", statusCode: 503 });
      expect(headers).toEqual({ "Retry-After": "5" });
      expect(log).toBe(true);
    });

    it("keeps other database errors a logged INTERNAL_ERROR", () => {
      const { problem, log } = toProblem(query(pgError("23502")));
      expect(problem).toMatchObject({ errorCode: "INTERNAL_ERROR", statusCode: 500 });
      expect(problem.detail).not.toContain("insert");
      expect(log).toBe(true);
    });

    it("lets a service's AppException win over the generic mapping", () => {
      const cause = query(pgError("23505"));
      const { problem } = toProblem(
        new AppException(PlatformErrors.ALREADY_EXISTS, {
          detail: "Email already registered.",
          cause,
        }),
      );
      expect(problem.detail).toBe("Email already registered.");
    });
  });

  it("maps an unavailable queue to a logged SERVICE_UNAVAILABLE with Retry-After", () => {
    const { problem, log, headers } = toProblem(new QueueUnavailableError("mail"));
    expect(problem.errorCode).toBe("SERVICE_UNAVAILABLE");
    expect(problem.statusCode).toBe(503);
    expect(headers).toEqual({ "Retry-After": "5" });
    expect(log).toBe(true);
  });

  describe("storage errors", () => {
    it("maps an unreachable store to a logged SERVICE_UNAVAILABLE with Retry-After", () => {
      const { problem, log, headers } = toProblem(
        new StorageServiceError({ operation: "PutObject", code: "NetworkError" }),
      );
      expect(problem).toMatchObject({ errorCode: "SERVICE_UNAVAILABLE", statusCode: 503 });
      expect(headers).toEqual({ "Retry-After": "5" });
      expect(log).toBe(true);
    });

    it("maps a missing file to NOT_FOUND without leaking its key", () => {
      const { problem } = toProblem(new StorageFileNotFoundError("private/secret.pdf"));
      expect(problem).toMatchObject({ errorCode: "NOT_FOUND", statusCode: 404 });
      expect(problem.detail).not.toContain("secret");
    });
  });

  it("maps unknown errors to a logged INTERNAL_ERROR", () => {
    const { problem, log } = toProblem(new TypeError("x is undefined"));
    expect(problem).toMatchObject({ errorCode: "INTERNAL_ERROR", statusCode: 500 });
    expect(problem.detail).not.toContain("undefined");
    expect(log).toBe(true);
    expect(toProblem("a thrown string").problem.errorCode).toBe("INTERNAL_ERROR");
  });
});
