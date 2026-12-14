import { describe, expect, it } from "vitest";
import { REQUEST_ID_HEADER, resolveRequestId } from "./request-id.js";

const requestWith = (id?: unknown) => ({
  headers: id === undefined ? {} : ({ [REQUEST_ID_HEADER]: id } as Record<string, unknown>),
});

describe("resolveRequestId", () => {
  it.each(["abc-123", "0193f3c2-7b1e-7c4a-9a1d-2f5e6b7c8d9e", "lb:req.42_x"])(
    "keeps a well-formed incoming id (%s)",
    (id) => {
      const req = requestWith(id);
      expect(resolveRequestId(req, () => "minted")).toBe(id);
      expect(req.headers[REQUEST_ID_HEADER]).toBe(id);
    },
  );

  it.each([["bad id!"], ["x".repeat(129)], [["a", "b"]], [""]])(
    "replaces a malformed incoming id (%j) with a minted one",
    (id) => {
      const req = requestWith(id);
      expect(resolveRequestId(req, () => "minted")).toBe("minted");
      expect(req.headers[REQUEST_ID_HEADER]).toBe("minted");
    },
  );

  it("returns the same id on every later call, so Observe and the middleware agree", () => {
    const req = requestWith();
    const first = resolveRequestId(req, () => "first");
    expect(resolveRequestId(req, () => "second")).toBe(first);
  });

  it("mints a UUID by default", () => {
    expect(resolveRequestId(requestWith())).toMatch(/^[0-9a-f-]{36}$/);
  });
});
