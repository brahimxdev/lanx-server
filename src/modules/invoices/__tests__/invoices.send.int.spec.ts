import { randomUUID } from "node:crypto";
import { type INestApplication, Logger } from "@nestjs/common";
import { eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityRecorder, activityEvents } from "@/core/activity/index.js";
import { DomainEvents } from "@/core/outbox/index.js";
import { PublicLinksService } from "@/core/public-links/index.js";
import { type ClientRow, clients } from "@/modules/clients/clients.tables.js";
import { businessProfiles, type UserRow } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { TEST_PUBLIC_LINKS_CONFIG } from "../../../../test/fakes/public-links-config.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
import {
  insertInvoice,
  insertOpenInvoice,
  insertPaidInvoice,
  insertVoidInvoice,
} from "../../../../test/factories/invoices.js";
import {
  insertBusinessProfile,
  insertUser,
  insertVerifiedUser,
} from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createInvoicesTestApp } from "../../../../test/helpers/invoices-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { invoices } from "../invoices.tables.js";

const PUBLIC_URL = /^https:\/\/app\.lanx\.example\/p\/invoices\/[A-Za-z0-9_-]{43}$/;

// TRD §9 rows 17-21, 29, 44
describe("Send invoices", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let ownerA: UserRow;
  let clientA: ClientRow;
  let tokenA: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app, clock } = await createInvoicesTestApp(db));
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    clock.set(new Date("2026-12-31T09:00:00.000Z"));
    ownerA = await insertVerifiedUser(db, { timezone: "UTC" });
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());
  const getInvoice = (id: string) => http().get(`/invoices/${id}`).set(authHeader(tokenA));
  const reload = async (id: string) => {
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    return row;
  };
  const activityOf = (id: string) =>
    db.select().from(activityEvents).where(eq(activityEvents.subjectId, id));
  const outboxTopics = async () => {
    const { rows } = await db.execute<{ topic: string }>(
      sql`select topic from nest_outbox.messages order by seq`,
    );
    return rows.map(({ topic }) => topic);
  };
  const failAfterRecording = () => {
    const recorder = app.get(ActivityRecorder, { strict: false });
    const record = recorder.record.bind(recorder);
    vi.spyOn(recorder, "record").mockImplementationOnce(async (...args) => {
      await record(...args);
      throw new Error("Failure after the activity row was added");
    });
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
  };

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };
  const sendInvoice = (
    id: string,
    { as = tokenA, key = randomUUID() }: { as?: string; key?: string | null } = {},
  ) => {
    const req = http().post(`/invoices/${id}/send`).set(authHeader(as));
    if (key !== null) req.set("Idempotency-Key", key);
    return req;
  };
  const insertDraft = async (overrides: Parameters<typeof insertInvoice>[3] = {}) =>
    (await insertInvoice(db, ownerA.id, clientA.id, overrides)).invoice;

  it("sends a valid draft: 200, open, publicUrl, the whole total due, one activity row", async () => {
    const draft = await insertDraft();

    const res = await sendInvoice(draft.id);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: draft.id,
      status: "open",
      sentAt: "2026-12-31T09:00:00.000Z",
      dueOn: "2027-01-14",
      amountPaid: 0,
      amountDue: draft.total,
      total: draft.total,
      problems: [],
      viewedAt: null,
    });
    expect(res.body.lineItems).toHaveLength(2);
    expect(res.body.publicUrl).toMatch(PUBLIC_URL);
    expect((await getInvoice(draft.id)).body).toEqual(res.body);
    expect(await activityOf(draft.id)).toEqual([
      expect.objectContaining({ action: "invoice.sent", actor: "owner" }),
    ]);
  });

  // The api has no producer for the invoicing queue: the event waits in Postgres (row 29).
  it("writes one invoice.sent to the outbox on commit, without needing the queue", async () => {
    const draft = await insertDraft();

    expect((await sendInvoice(draft.id)).status).toBe(200);

    const { rows } = await db.execute<{ topic: string; key: string; payload: unknown }>(
      sql`select topic, key, payload from nest_outbox.messages`,
    );
    expect(rows).toEqual([
      {
        topic: "invoice.sent",
        key: draft.id,
        payload: { invoiceId: draft.id, ownerId: ownerA.id },
      },
    ]);
  });

  it("writes nothing when the transaction rolls back after the event was added", async () => {
    const draft = await insertDraft();
    const events = app.get(DomainEvents, { strict: false });
    const add = events.add.bind(events);
    vi.spyOn(DomainEvents.prototype, "add").mockImplementationOnce(async (...args) => {
      await add(...args);
      throw new Error("Failure after the event was added");
    });
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

    expect((await sendInvoice(draft.id)).status).toBe(500);

    expect(await outboxTopics()).toEqual([]);
    expect(await reload(draft.id)).toEqual(draft);
  });

  it("leaves the draft untouched when the transaction rolls back", async () => {
    const draft = await insertDraft();
    failAfterRecording();

    expect((await sendInvoice(draft.id)).status).toBe(500);

    expect(await reload(draft.id)).toEqual(draft);
    expect(await activityOf(draft.id)).toEqual([]);
  });

  describe("due date", () => {
    it("adds the owner's own payment terms", async () => {
      await insertBusinessProfile(db, ownerA.id, { paymentTermsDays: 30 });
      const draft = await insertDraft();

      expect((await sendInvoice(draft.id)).body.dueOn).toBe("2027-01-30");
    });

    it.each(["2026-12-31", "2027-03-01"])("keeps a set date (%s)", async (dueOn) => {
      const draft = await insertDraft({ dueOn });

      const res = await sendInvoice(draft.id);

      expect(res.status).toBe(200);
      expect(res.body.dueOn).toBe(dueOn);
    });

    // §9 row 21
    it.each([
      ["America/New_York", "2027-01-01T03:30:00.000Z", "2027-01-14"],
      ["Pacific/Auckland", "2026-12-31T12:00:00.000Z", "2027-01-15"],
    ])("counts from the local date in %s", async (timezone, now, dueOn) => {
      const owner = await insertVerifiedUser(db, { timezone });
      const client = await insertClient(db, owner.id);
      const { invoice } = await insertInvoice(db, owner.id, client.id);
      clock.set(new Date(now));

      const res = await sendInvoice(invoice.id, { as: await issueAccessToken(app, owner.id) });

      expect(res.body.dueOn).toBe(dueOn);
    });
  });

  // §9 row 17
  describe("idempotency", () => {
    it("refuses a send without a key: 400 IDEMPOTENCY_KEY_REQUIRED", async () => {
      const draft = await insertDraft();

      expectProblem(await sendInvoice(draft.id, { key: null }), "IDEMPOTENCY_KEY_REQUIRED", 400);
      expect(await reload(draft.id)).toEqual(draft);
    });

    it("replays the first answer for the same key and refuses a new one", async () => {
      const draft = await insertDraft();
      const key = randomUUID();

      const first = await sendInvoice(draft.id, { key });
      const replay = await sendInvoice(draft.id, { key });

      expect(replay.status).toBe(200);
      expect(replay.headers["idempotent-replayed"]).toBe("true");
      expect(replay.body).toEqual(first.body);
      expectProblem(await sendInvoice(draft.id), "INVOICE_INVALID_STATE", 409);
      expect(await activityOf(draft.id)).toHaveLength(1);
    });
  });

  // §9 row 19
  describe("sendability", () => {
    const EMPTY = { subtotal: 0, discount: 0, tax: 0, total: 0, amountDue: 0 };
    const FREE_LINE = {
      kind: "custom" as const,
      description: "Free",
      quantity: "1.000",
      unitAmount: 0,
      amount: 0,
    };

    it.each([
      ["no lines", {}, [], ["no_line_items"]],
      ["a zero total", EMPTY, [FREE_LINE], ["zero_total"]],
      ["a past due date", { dueOn: "2026-12-30" }, undefined, ["due_on_past"]],
      [
        "all three",
        { ...EMPTY, dueOn: "2026-12-30" },
        [],
        ["no_line_items", "zero_total", "due_on_past"],
      ],
    ])("refuses %s: 422 INVOICE_NOT_SENDABLE", async (_label, overrides, lines, problems) => {
      const { invoice } = await insertInvoice(
        db,
        ownerA.id,
        clientA.id,
        overrides,
        lines ? { lines } : {},
      );

      const res = await sendInvoice(invoice.id);

      expectProblem(res, "INVOICE_NOT_SENDABLE", 422);
      expect(res.body.problems).toEqual(problems);
      expect(await reload(invoice.id)).toEqual(invoice);
    });
  });

  // §9 row 20
  it("refuses an archived client: 409 CLIENT_ARCHIVED, still a draft", async () => {
    const archived = await insertArchivedClient(db, ownerA.id);
    const { invoice } = await insertInvoice(db, ownerA.id, archived.id);

    expectProblem(await sendInvoice(invoice.id), "CLIENT_ARCHIVED", 409);
    expect(await reload(invoice.id)).toEqual(invoice);
  });

  it("refuses an unverified owner: 403 EMAIL_NOT_VERIFIED", async () => {
    const unverified = await insertUser(db);
    const client = await insertClient(db, unverified.id);
    const { invoice } = await insertInvoice(db, unverified.id, client.id);

    expectProblem(
      await sendInvoice(invoice.id, { as: await issueAccessToken(app, unverified.id) }),
      "EMAIL_NOT_VERIFIED",
      403,
    );
    expect(await reload(invoice.id)).toEqual(invoice);
  });

  it.each([
    ["open", insertOpenInvoice],
    ["paid", insertPaidInvoice],
    ["void", insertVoidInvoice],
  ] as const)(
    "refuses an invoice that is %s: 409 INVOICE_INVALID_STATE",
    async (_status, insert) => {
      const { invoice } = await insert(db, ownerA.id, clientA.id);

      expectProblem(await sendInvoice(invoice.id), "INVOICE_INVALID_STATE", 409);
      expect(await reload(invoice.id)).toEqual(invoice);
    },
  );

  it("answers 404 NOT_FOUND for an unknown id", async () => {
    expectProblem(await sendInvoice(randomUUID()), "NOT_FOUND", 404);
  });

  // §9 row 18
  it("serialises a send and an edit: the edit is in what was sent, or refused", async () => {
    const draft = await insertDraft();

    const [edited, sent] = await Promise.all([
      http().patch(`/invoices/${draft.id}`).set(authHeader(tokenA)).send({ notes: "Edited" }),
      sendInvoice(draft.id),
    ]);

    expect(sent.status).toBe(200);
    if (edited.status !== 200) expectProblem(edited, "INVOICE_INVALID_STATE", 409);
    const notes = edited.status === 200 ? "Edited" : draft.notes;
    expect(sent.body.notes).toBe(notes);
    expect(await reload(draft.id)).toMatchObject({ status: "open", notes });
  });

  it("lets one of two racing sends win, with one link", async () => {
    const draft = await insertDraft();

    const results = await Promise.all([sendInvoice(draft.id), sendInvoice(draft.id)]);

    const [won, lost] = results.sort((a, b) => a.status - b.status);
    expect(won!.status).toBe(200);
    expectProblem(lost!, "INVOICE_INVALID_STATE", 409);
    expect((await getInvoice(draft.id)).body.publicUrl).toBe(won!.body.publicUrl);
    expect(await activityOf(draft.id)).toHaveLength(1);
  });

  // §9 row 44
  it("keeps the snapshots when the client and business change after sending", async () => {
    await db
      .update(clients)
      .set({ addressLine1: "1 Old Street" })
      .where(eq(clients.id, clientA.id));
    await insertBusinessProfile(db, ownerA.id, { businessName: "Ada Studio" });
    const draft = await insertDraft();
    await sendInvoice(draft.id);
    const before = await reload(draft.id);
    expect(before?.clientSnapshot).toMatchObject({
      email: clientA.email,
      address: { line1: "1 Old Street" },
    });
    expect(before?.senderSnapshot).toMatchObject({
      businessName: "Ada Studio",
      email: ownerA.email,
    });

    await db
      .update(clients)
      .set({ addressLine1: "2 New Street" })
      .where(eq(clients.id, clientA.id));
    await db
      .update(businessProfiles)
      .set({ businessName: "Renamed Studio" })
      .where(eq(businessProfiles.ownerId, ownerA.id));

    expect(await reload(draft.id)).toEqual(before);
  });

  it("answers publicUrl null and logs the id when the link can't be revealed", async () => {
    const foreign = new PublicLinksService({
      ...TEST_PUBLIC_LINKS_CONFIG,
      encryptionKey: Buffer.alloc(32, 9),
    });
    const { invoice } = await insertOpenInvoice(db, ownerA.id, clientA.id, {
      publicTokenCiphertext: foreign.issue().ciphertext,
    });
    const logged = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

    const res = await getInvoice(invoice.id);

    expect(res.status).toBe(200);
    expect(res.body.publicUrl).toBeNull();
    expect(logged).toHaveBeenCalledWith(expect.any(String), { invoiceId: invoice.id });
  });
});
