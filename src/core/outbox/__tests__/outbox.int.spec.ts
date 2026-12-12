import { Injectable } from "@nestjs/common";
import {
  OnOutboxMessage,
  Outbox,
  OutboxDeadLetters,
  OutboxInbox,
  OutboxRelay,
  OutboxTransactionRequiredError,
  type OutboxHandlerContext,
} from "@nestjs/outbox";
import { PostgresOutboxStore } from "@nestjs/outbox/postgres";
import { Test, type TestingModule } from "@nestjs/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Transaction } from "@/core/database/database.types.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  testDatabaseModule,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { DomainEvents } from "../domain-events.js";
import { DEAD_LETTER_RETENTION_MS, INBOX_RETENTION_MS } from "../outbox-default-options.js";
import { OutboxMaintenanceProcessor } from "../outbox-maintenance.processor.js";
import { OutboxCoreModule } from "../outbox.module.js";
import { defineTopic, parseTopicPayload, type TopicPayload } from "../topic-definition.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const thingCreated = defineTopic({
  name: "thing.created",
  payload: z.object({ thingId: z.string().min(1), step: z.number().int() }),
});

type ThingCreated = TopicPayload<typeof thingCreated>;

@Injectable()
class ThingHandlers {
  received: ThingCreated[] = [];
  failing = false;

  @OnOutboxMessage(thingCreated.name, { consumer: "test.record-thing" })
  onThingCreated(raw: unknown, _ctx: OutboxHandlerContext<Transaction>): void {
    const payload = parseTopicPayload(thingCreated, raw);
    if (this.failing) throw new Error("downstream unavailable");
    this.received.push(payload);
  }
}

describe("outbox", () => {
  let db: TestDatabase;
  let moduleRef: TestingModule;
  let events: DomainEvents;
  let outbox: Outbox<Transaction>;
  let relay: OutboxRelay;
  let handlers: ThingHandlers;

  const messageRows = async () => {
    const { rows } = await db.execute<{ id: string; topic: string; key: string; attempts: number }>(
      sql`select id, topic, key, attempts from nest_outbox.messages order by seq`,
    );
    return rows;
  };

  const emit = (payload: ThingCreated, key = payload.thingId) =>
    db.transaction((tx) => events.add(tx, thingCreated, { key, payload }));

  beforeAll(async () => {
    db = connectTestDatabase();
    // The "api" role: relay off, so each test drives delivery with `runOnce()`.
    moduleRef = await Test.createTestingModule({
      imports: [testDatabaseModule(db), OutboxCoreModule.forRoot("api")],
      providers: [ThingHandlers],
    }).compile();
    await moduleRef.init();

    events = moduleRef.get(DomainEvents);
    outbox = moduleRef.get<Outbox<Transaction>>(Outbox);
    relay = moduleRef.get(OutboxRelay);
    handlers = moduleRef.get(ThingHandlers);
  });

  afterAll(async () => {
    await moduleRef.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    handlers.received = [];
    handlers.failing = false;
  });

  it("is migrated to the schema version this @nestjs/outbox needs", async () => {
    const { rows } = await db.execute<{ version: number }>(
      sql`select max(version) as version from nest_outbox.migrations`,
    );

    expect(rows[0]?.version).toBe(PostgresOutboxStore.schemaVersion);
  });

  describe("producing", () => {
    it("writes the event when the transaction commits", async () => {
      await emit({ thingId: "t-1", step: 1 });

      expect(await messageRows()).toEqual([
        expect.objectContaining({ topic: "thing.created", key: "t-1", attempts: 0 }),
      ]);
    });

    it("writes nothing when the transaction rolls back", async () => {
      await expect(
        db.transaction(async (tx) => {
          await events.add(tx, thingCreated, { key: "t-1", payload: { thingId: "t-1", step: 1 } });
          throw new Error("business rule failed after the event was added");
        }),
      ).rejects.toThrow("business rule failed");

      expect(await messageRows()).toEqual([]);
    });

    it("refuses to write outside a transaction", async () => {
      await expect(
        events.add(db as unknown as Transaction, thingCreated, {
          key: "t-1",
          payload: { thingId: "t-1", step: 1 },
        }),
      ).rejects.toBeInstanceOf(OutboxTransactionRequiredError);
    });
  });

  describe("delivering", () => {
    it("hands the parsed payload to the handler and removes the message", async () => {
      await emit({ thingId: "t-1", step: 1 });

      const result = await relay.runOnce();

      expect(result).toMatchObject({ claimed: 1, published: 1 });
      expect(handlers.received).toEqual([{ thingId: "t-1", step: 1 }]);
      expect(await messageRows()).toEqual([]);
    });

    it("delivers events with the same key in commit order", async () => {
      await emit({ thingId: "t-1", step: 1 });
      await emit({ thingId: "t-1", step: 2 });
      await emit({ thingId: "t-1", step: 3 });

      await relay.runOnce();

      expect(handlers.received.map(({ step }) => step)).toEqual([1, 2, 3]);
    });

    it("skips a redelivered message the consumer already processed", async () => {
      const id = "019b0000-0000-7000-8000-0000000000aa";
      const message = {
        id,
        topic: thingCreated.name,
        key: "t-1",
        payload: { thingId: "t-1", step: 1 },
      };

      await db.transaction(async (tx) => {
        await outbox.add(tx, message);
      });
      await relay.runOnce();
      await db.transaction(async (tx) => {
        await outbox.add(tx, message);
      });
      const redelivery = await relay.runOnce();

      expect(redelivery).toMatchObject({ claimed: 1, published: 1 });
      expect(handlers.received).toHaveLength(1);
    });

    it("keeps a message whose handler failed, for a later retry", async () => {
      handlers.failing = true;
      await emit({ thingId: "t-1", step: 1 });

      const result = await relay.runOnce();

      expect(result).toMatchObject({ claimed: 1, published: 0, retried: 1 });
      expect(await messageRows()).toEqual([expect.objectContaining({ key: "t-1", attempts: 1 })]);
    });

    it("dead-letters a payload that doesn't match its topic at once", async () => {
      await db.transaction(async (tx) => {
        await outbox.add(tx, { topic: thingCreated.name, key: "t-1", payload: { thingId: "" } });
      });

      const result = await relay.runOnce();

      expect(result).toMatchObject({ claimed: 1, deadLettered: 1, retried: 0 });
      const [deadLetter] = await moduleRef.get(OutboxDeadLetters).list();
      expect(deadLetter).toMatchObject({ topic: thingCreated.name, reason: "rejected" });
      expect(handlers.received).toEqual([]);
    });
  });

  describe("maintenance", () => {
    it("prunes old inbox entries and dead letters, keeping recent ones", async () => {
      const now = Date.now();
      await emit({ thingId: "recent", step: 1 });
      await emit({ thingId: "old", step: 1 });
      await relay.runOnce();
      await db.execute(
        sql`update nest_outbox.inbox set processed_at = ${now - INBOX_RETENTION_MS - DAY_MS}
            where message_id = (select message_id from nest_outbox.inbox order by message_id desc limit 1)`,
      );
      await db.transaction(async (tx) => {
        await outbox.add(tx, { topic: thingCreated.name, key: "bad", payload: {} });
      });
      await relay.runOnce();

      const clock = new FakeClock(new Date(now + DEAD_LETTER_RETENTION_MS + DAY_MS));
      const processor = new OutboxMaintenanceProcessor(
        moduleRef.get(OutboxInbox),
        moduleRef.get(OutboxDeadLetters),
        clock,
      );

      expect(await processor.prune()).toEqual({ inboxEntries: 1, deadLetters: 1 });
      const { rows } = await db.execute<{ count: number }>(
        sql`select count(*)::int as count from nest_outbox.inbox`,
      );
      expect(rows[0]?.count).toBe(1);
    });
  });
});
