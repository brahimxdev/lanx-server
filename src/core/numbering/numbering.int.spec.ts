import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { insertUser } from "../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../test/setup/database.js";
import type { DocumentKind } from "./document-number.js";
import { DocumentNumbers } from "./numbering.service.js";

class Rollback extends Error {}

describe("DocumentNumbers", () => {
  let db: TestDatabase;
  const numbers = new DocumentNumbers();

  beforeAll(() => {
    db = connectTestDatabase();
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
  });

  const next = (ownerId: string) => db.transaction((tx) => numbers.next(tx, ownerId, "proposal"));

  it("numbers each owner independently, starting at PRO-0001", async () => {
    const a = await insertUser(db);
    const b = await insertUser(db);

    expect(await next(a.id)).toBe("PRO-0001");
    expect(await next(a.id)).toBe("PRO-0002");
    expect(await next(b.id)).toBe("PRO-0001");
  });

  it("numbers contracts and proposals independently for one owner", async () => {
    const owner = await insertUser(db);
    const nextContract = () => db.transaction((tx) => numbers.next(tx, owner.id, "contract"));

    expect(await next(owner.id)).toBe("PRO-0001");
    expect(await nextContract()).toBe("CON-0001");
    expect(await next(owner.id)).toBe("PRO-0002");
    expect(await nextContract()).toBe("CON-0002");
  });

  it("numbers invoices independently of the other kinds", async () => {
    const owner = await insertUser(db);
    const nextOf = (kind: DocumentKind) => db.transaction((tx) => numbers.next(tx, owner.id, kind));
    await nextOf("proposal");
    await nextOf("proposal");
    await nextOf("contract");

    expect(await nextOf("invoice")).toBe("INV-0001");
    expect(await nextOf("invoice")).toBe("INV-0002");
    expect(await nextOf("proposal")).toBe("PRO-0003");
    expect(await nextOf("contract")).toBe("CON-0002");
  });

  it("gives 20 concurrent transactions 20 distinct numbers, 1 to 20", async () => {
    const owner = await insertUser(db);

    const results = await Promise.all(Array.from({ length: 20 }, () => next(owner.id)));

    const values = results.map((n) => Number(n.slice("PRO-".length))).sort((x, y) => x - y);
    expect(values).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("does not consume a number in a rolled-back transaction", async () => {
    const owner = await insertUser(db);

    await expect(
      db.transaction(async (tx) => {
        await numbers.next(tx, owner.id, "proposal");
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);

    expect(await next(owner.id)).toBe("PRO-0001");
  });

  it("never reuses a number", async () => {
    const owner = await insertUser(db);
    await next(owner.id);
    await next(owner.id);

    expect(await next(owner.id)).toBe("PRO-0003");
  });
});
