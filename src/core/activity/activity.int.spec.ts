import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { insertUser } from "../../../test/factories/users.js";
import { FakeClock } from "../../../test/fakes/clock.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../test/setup/database.js";
import { ActivityRepository } from "./activity.repository.js";
import { ActivityRecorder, type RecordActivityInput } from "./activity.service.js";
import { activityEvents } from "./activity.tables.js";

class Rollback extends Error {}

describe("ActivityRecorder", () => {
  let db: TestDatabase;
  let clock: FakeClock;
  let recorder: ActivityRecorder;
  let ownerId: string;
  let subjectId: string;

  beforeAll(() => {
    db = connectTestDatabase();
    clock = new FakeClock();
    recorder = new ActivityRecorder(new ActivityRepository(db), clock);
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    ownerId = (await insertUser(db)).id;
    subjectId = randomUUID();
  });

  const input = (overrides: Partial<RecordActivityInput> = {}): RecordActivityInput => ({
    ownerId,
    subjectType: "proposal",
    subjectId,
    action: "proposal.created",
    actor: "owner",
    ...overrides,
  });

  const record = (overrides: Partial<RecordActivityInput> = {}) =>
    recorder.record(db, input(overrides));

  const list = (limit: number, cursor?: string) =>
    recorder.listForSubjectForOwner(ownerId, "proposal", subjectId, { limit, cursor });

  it("records the event with the clock's time and empty data by default", async () => {
    const row = await record();

    expect(row).toMatchObject({
      ownerId,
      subjectType: "proposal",
      subjectId,
      action: "proposal.created",
      actor: "owner",
      data: {},
      occurredAt: clock.now(),
    });
  });

  it("stores the data it is given", async () => {
    const row = await record({ action: "proposal.sent", data: { revision: 2 } });

    expect(row.data).toEqual({ revision: 2 });
  });

  it("records and lists events for a contract subject", async () => {
    const row = await record({ subjectType: "contract", action: "contract.created" });

    expect(row.subjectType).toBe("contract");

    const invoice = await record({ subjectType: "invoice", action: "invoice.created" });
    expect(invoice.subjectType).toBe("invoice");
    const page = await recorder.listForSubjectForOwner(ownerId, "contract", subjectId, {
      limit: 10,
    });
    expect(page.data.map((event) => event.id)).toEqual([row.id]);
  });

  it("leaves no row when the transaction rolls back", async () => {
    await expect(
      db.transaction(async (tx) => {
        await recorder.record(tx, input());
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);

    expect(await db.select().from(activityEvents)).toHaveLength(0);
  });

  it.each(["Proposal.Created", "proposal", "proposal.created.twice", `proposal.${"a".repeat(60)}`])(
    "rejects the action %s",
    async (action) => {
      await expect(record({ action })).rejects.toThrow();
    },
  );

  it("lists newest first and pages until the end", async () => {
    const actions = ["proposal.created", "proposal.updated", "proposal.sent"];
    for (const action of actions) {
      await record({ action });
      clock.advance(1000);
    }

    const first = await list(2);
    expect(first.data.map((e) => e.action)).toEqual(["proposal.sent", "proposal.updated"]);
    expect(first.nextCursor).not.toBeNull();

    const second = await list(2, first.nextCursor ?? undefined);
    expect(second.data.map((e) => e.action)).toEqual(["proposal.created"]);
    expect(second.nextCursor).toBeNull();
  });

  it("rejects a malformed cursor", async () => {
    await expect(list(2, "not-a-cursor!")).rejects.toMatchObject({
      code: "INVALID_CURSOR",
    });
  });

  it("never returns another owner's or another subject's events", async () => {
    const other = await insertUser(db);
    await record();
    await record({ ownerId: other.id });
    await record({ subjectId: randomUUID() });

    const mine = await list(10);
    expect(mine.data).toHaveLength(1);
    expect(mine.data[0]?.ownerId).toBe(ownerId);

    const theirs = await recorder.listForSubjectForOwner(other.id, "proposal", subjectId, {
      limit: 10,
    });
    expect(theirs.data.every((e) => e.ownerId === other.id)).toBe(true);
    expect(theirs.data).toHaveLength(1);
  });

  it("deletes only the owner's events for that subject", async () => {
    const other = await insertUser(db);
    const otherSubject = randomUUID();
    await record();
    await record({ action: "proposal.updated" });
    await record({ ownerId: other.id });
    await record({ subjectId: otherSubject });

    const deleted = await db.transaction((tx) =>
      recorder.deleteForSubjectForOwner(tx, ownerId, "proposal", subjectId),
    );

    expect(deleted).toBe(2);
    expect(await db.select().from(activityEvents)).toHaveLength(2);
    expect(
      await db.select().from(activityEvents).where(eq(activityEvents.subjectId, otherSubject)),
    ).toHaveLength(1);
  });
});
