import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AppException } from "@/core/errors/app-exception.js";
import {
  decodeCursor,
  encodeCursor,
  listResponseSchema,
  paginationQuery,
  toPage,
} from "./pagination.js";

const ID = "0193b1e2-7c4a-7d10-9b1e-3f0c2a1d4e5f";
const raw = (payload: unknown) => Buffer.from(JSON.stringify(payload)).toString("base64url");

const expectInvalidCursor = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(AppException);
    expect(err).toMatchObject({ code: "INVALID_CURSOR", status: 400 });
    return;
  }
  expect.fail("expected INVALID_CURSOR");
};

describe("cursor codec", () => {
  it.each([
    ["a string key", "name", "acme ltd"],
    ["a unicode key", "name", "zoë & 北京 🚀"],
    ["an empty string key", "name", ""],
  ])("round-trips %s", (_label, sort, key) => {
    expect(decodeCursor(encodeCursor(sort, { key, id: ID }), sort, z.string())).toEqual({
      key,
      id: ID,
    });
  });

  it("round-trips a number key", () => {
    const cursor = encodeCursor("amount", { key: 12_345, id: ID });
    expect(decodeCursor(cursor, "amount", z.number().int())).toEqual({ key: 12_345, id: ID });
  });

  it("round-trips a key-less cursor", () => {
    const cursor = encodeCursor("createdAt", { id: ID });
    expect(decodeCursor(cursor, "createdAt", null)).toEqual({ key: undefined, id: ID });
  });

  it("produces an opaque base64url payload", () => {
    const cursor = encodeCursor("name", { key: "a/b+c?", id: ID });
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(JSON.parse(Buffer.from(cursor, "base64url").toString())).toEqual({
      v: 1,
      s: "name",
      k: "a/b+c?",
      id: ID,
    });
  });

  describe("refuses with INVALID_CURSOR", () => {
    it.each([
      ["non-base64url characters", "not a cursor!"],
      ["base64 padding", `${raw({ v: 1, s: "name", k: "a", id: ID })}==`],
      ["base64url that isn't JSON", Buffer.from("{nope").toString("base64url")],
      ["a truncated cursor", raw({ v: 1, s: "name", k: "a", id: ID }).slice(0, 20)],
      ["JSON that isn't an object", raw("hello")],
      ["an old version", raw({ v: 0, s: "name", k: "a", id: ID })],
      ["a newer version", raw({ v: 2, s: "name", k: "a", id: ID })],
      ["a missing version", raw({ s: "name", k: "a", id: ID })],
      ["another sort", raw({ v: 1, s: "-name", k: "a", id: ID })],
      ["an id that isn't a uuid", raw({ v: 1, s: "name", k: "a", id: "123" })],
      ["a missing id", raw({ v: 1, s: "name", k: "a" })],
      ["a key of the wrong type", raw({ v: 1, s: "name", k: 42, id: ID })],
      ["a missing key", raw({ v: 1, s: "name", id: ID })],
      ["a null key", raw({ v: 1, s: "name", k: null, id: ID })],
      ["an unknown field", raw({ v: 1, s: "name", k: "a", id: ID, owner: ID })],
    ])("%s", (_label, cursor) => {
      expectInvalidCursor(() => decodeCursor(cursor, "name", z.string()));
    });

    it("a key when the sort has none", () => {
      const cursor = encodeCursor("createdAt", { key: "a", id: ID });
      expectInvalidCursor(() => decodeCursor(cursor, "createdAt", null));
    });

    it("a key that fails a narrower schema", () => {
      const cursor = encodeCursor("amount", { key: 1.5, id: ID });
      expectInvalidCursor(() => decodeCursor(cursor, "amount", z.number().int()));
    });
  });
});

describe("paginationQuery", () => {
  it("defaults limit to 25 and leaves cursor out", () => {
    expect(paginationQuery.parse({})).toEqual({ limit: 25 });
  });

  it("coerces a string limit", () => {
    expect(paginationQuery.parse({ limit: "30" })).toEqual({ limit: 30 });
  });

  it("accepts the bounds", () => {
    expect(paginationQuery.parse({ limit: "1" }).limit).toBe(1);
    expect(paginationQuery.parse({ limit: "100" }).limit).toBe(100);
    expect(paginationQuery.parse({ cursor: "x".repeat(512) }).cursor).toHaveLength(512);
  });

  it.each([
    ["limit 0", { limit: "0" }],
    ["limit 101", { limit: "101" }],
    ["limit abc", { limit: "abc" }],
    ["a fractional limit", { limit: "2.5" }],
    ["an empty cursor", { cursor: "" }],
    ["a 513-character cursor", { cursor: "x".repeat(513) }],
    ["an unknown parameter", { stauts: "active" }],
  ])("refuses %s", (_label, query) => {
    expect(paginationQuery.safeParse(query).success).toBe(false);
  });

  it("can be spread into an endpoint's strict query schema", () => {
    const schema = z.strictObject({
      ...paginationQuery.shape,
      sort: z.enum(["name"]).default("name"),
    });
    expect(schema.parse({ limit: "10" })).toEqual({ limit: 10, sort: "name" });
  });
});

describe("listResponseSchema", () => {
  const schema = listResponseSchema(z.object({ id: z.uuid() }));

  it("accepts a page with and without a next cursor", () => {
    expect(schema.safeParse({ data: [{ id: ID }], nextCursor: "abc" }).success).toBe(true);
    expect(schema.safeParse({ data: [], nextCursor: null }).success).toBe(true);
  });

  it("requires nextCursor", () => {
    expect(schema.safeParse({ data: [] }).success).toBe(false);
  });
});

describe("toPage", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `row-${i}` }));
  const cursorOf = (row: { id: string }) => `after:${row.id}`;

  it("returns every row and no cursor when there are fewer than limit", () => {
    expect(toPage(rows(2), 3, cursorOf)).toEqual({ data: rows(2), nextCursor: null });
  });

  it("returns every row and no cursor when there are exactly limit", () => {
    expect(toPage(rows(3), 3, cursorOf)).toEqual({ data: rows(3), nextCursor: null });
  });

  it("drops the extra row and builds the cursor from the last kept row at limit + 1", () => {
    expect(toPage(rows(4), 3, cursorOf)).toEqual({ data: rows(3), nextCursor: "after:row-2" });
  });

  it("handles an empty result", () => {
    expect(toPage([], 25, cursorOf)).toEqual({ data: [], nextCursor: null });
  });
});
