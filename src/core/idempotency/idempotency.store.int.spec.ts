import { idempotencyStoreContract } from "@nestjs/idempotency/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeClock } from "../../../test/fakes/clock.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../test/setup/database.js";
import { DrizzleIdempotencyStore } from "./drizzle-idempotency.store.js";
import { idempotencyKeys } from "./idempotency.tables.js";

const RESPONSE = { status: 201, headers: {}, body: { id: "f1" } };

describe("DrizzleIdempotencyStore", () => {
  let db: TestDatabase;
  let clock: FakeClock;
  let store: DrizzleIdempotencyStore;

  beforeAll(async () => {
    db = connectTestDatabase();
    clock = new FakeClock();
    store = new DrizzleIdempotencyStore(db, clock);
    await truncateAllTables(db);
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  describe("contract", () => {
    const cases = idempotencyStoreContract(() => store, {
      advanceTime: (ms) => clock.advance(ms),
      concurrent: true,
    });
    for (const c of cases) it(c.name, c.run);
  });

  describe("prune", () => {
    beforeEach(async () => {
      await truncateAllTables(db);
    });

    const storedKeys = async () =>
      (await db.select({ key: idempotencyKeys.key }).from(idempotencyKeys))
        .map((row) => row.key)
        .sort();

    it("deletes expired locks and records only", async () => {
      // Expires after 1 s: a lock and a completed record.
      await store.acquire("expired-lock", "o1", "fp", 1_000);
      await store.acquire("expired-record", "o2", "fp", 60_000);
      await store.complete("expired-record", "o2", RESPONSE, 1_000);
      // Still live after 2 s.
      await store.acquire("live-lock", "o3", "fp", 60_000);
      await store.acquire("live-record", "o4", "fp", 60_000);
      await store.complete("live-record", "o4", RESPONSE, 86_400_000);

      clock.advance(2_000);

      await expect(store.prune()).resolves.toBe(2);
      expect(await storedKeys()).toEqual(["live-lock", "live-record"]);
      await expect(store.prune()).resolves.toBe(0);
    });

    it("deletes at most `limit` rows per call", async () => {
      for (const key of ["a", "b", "c"]) await store.acquire(key, "o", "fp", 1_000);
      clock.advance(2_000);

      await expect(store.prune(2)).resolves.toBe(2);
      await expect(store.prune(2)).resolves.toBe(1);
      await expect(store.prune(2)).resolves.toBe(0);
    });
  });
});
