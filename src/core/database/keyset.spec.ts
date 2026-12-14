import { type SQL, sql } from "drizzle-orm";
import { PgDialect, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { afterKey, keysetOrder } from "./keyset.js";

const things = pgTable("things", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
});

const dialect = new PgDialect();
const render = (query: SQL) => dialect.sqlToQuery(query);
const orderBy = (parts: SQL[]) => render(sql.join(parts, sql`, `)).sql;

const ID = "0193b1e2-7c4a-7d10-9b1e-3f0c2a1d4e5f";
const byName = { key: sql`lower(${things.name})`, id: things.id };
const byId = { id: things.id };

describe("afterKey", () => {
  it("compares (key, id) ascending", () => {
    expect(render(afterKey(byName, "asc", { key: "acme", id: ID }))).toEqual({
      sql: '(lower("things"."name"), "things"."id") > ($1, $2)',
      params: ["acme", ID],
    });
  });

  it("compares (key, id) descending", () => {
    expect(render(afterKey(byName, "desc", { key: "acme", id: ID }))).toEqual({
      sql: '(lower("things"."name"), "things"."id") < ($1, $2)',
      params: ["acme", ID],
    });
  });

  it("takes a plain column as the key", () => {
    expect(
      render(afterKey({ key: things.name, id: things.id }, "asc", { key: "a", id: ID })).sql,
    ).toBe('("things"."name", "things"."id") > ($1, $2)');
  });

  it("compares id alone ascending when there is no key", () => {
    expect(render(afterKey(byId, "asc", { id: ID }))).toEqual({
      sql: '"things"."id" > $1',
      params: [ID],
    });
  });

  it("compares id alone descending when there is no key", () => {
    expect(render(afterKey(byId, "desc", { id: ID }))).toEqual({
      sql: '"things"."id" < $1',
      params: [ID],
    });
  });

  it("binds the cursor values as parameters, never inline", () => {
    const hostile = "x') OR 1=1 --";
    const { sql: text, params } = render(afterKey(byName, "asc", { key: hostile, id: ID }));
    expect(text).not.toContain(hostile);
    expect(params).toEqual([hostile, ID]);
  });

  it("refuses a key-less cursor for a keyed sort", () => {
    expect(() => afterKey(byName, "asc", { id: ID })).toThrow(/cursor has none/);
  });
});

describe("keysetOrder", () => {
  it("orders by key then id", () => {
    expect(orderBy(keysetOrder(byName, "asc"))).toBe(
      'lower("things"."name") asc, "things"."id" asc',
    );
    expect(orderBy(keysetOrder(byName, "desc"))).toBe(
      'lower("things"."name") desc, "things"."id" desc',
    );
  });

  it("orders by id alone when there is no key", () => {
    expect(orderBy(keysetOrder(byId, "asc"))).toBe('"things"."id" asc');
    expect(orderBy(keysetOrder(byId, "desc"))).toBe('"things"."id" desc');
  });
});
