import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { milestones } from "@/modules/projects/projects.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertInvoice, insertOpenInvoice } from "../../../../test/factories/invoices.js";
import { insertProject } from "../../../../test/factories/projects.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createInvoicesTestApp } from "../../../../test/helpers/invoices-app.js";
import { expectOwnerIsolation, type OwnedRoute } from "../../../../test/helpers/ownership.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { invoiceLineItems, invoices } from "../invoices.tables.js";

const INVOICE_ROUTES: readonly OwnedRoute[] = [
  { method: "get", path: (id) => `/invoices/${id}` },
  { method: "get", path: (id) => `/invoices/${id}/activity` },
  { method: "patch", path: (id) => `/invoices/${id}`, body: { notes: "Hijacked", discount: 0 } },
  { method: "delete", path: (id) => `/invoices/${id}` },
  {
    method: "post",
    path: (id) => `/invoices/${id}/send`,
    headers: { "Idempotency-Key": randomUUID() },
  },
  { method: "post", path: (id) => `/invoices/${id}/void`, body: { reason: "Hijacked" } },
];

describe("Invoice ownership isolation", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app } = await createInvoicesTestApp(db));
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    ownerA = await insertVerifiedUser(db);
    ownerB = await insertVerifiedUser(db);
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  const reload = async (id: string) => {
    const [invoice] = await db.select().from(invoices).where(eq(invoices.id, id));
    const lines = await db
      .select()
      .from(invoiceLineItems)
      .where(eq(invoiceLineItems.invoiceId, id))
      .orderBy(invoiceLineItems.position);
    return { invoice, lines };
  };
  const activityOf = (id: string) =>
    db.select().from(activityEvents).where(eq(activityEvents.subjectId, id));

  it.each([
    ["draft", insertInvoice],
    ["open", insertOpenInvoice],
  ] as const)(
    "answers 404 NOT_FOUND to B on every route for A's %s invoice, and leaves it unchanged",
    async (_status, insert) => {
      const { invoice } = await insert(db, ownerA.id, clientA.id);
      const before = await reload(invoice.id);

      await expectOwnerIsolation(app, tokenB, invoice.id, INVOICE_ROUTES);

      expect(await reload(invoice.id)).toEqual(before);
      expect(await activityOf(invoice.id)).toHaveLength(0);
    },
  );

  it("answers 404 to B for A's milestone invoice, and keeps the milestone linked", async () => {
    const { milestones: rows } = await insertProject(db, ownerA.id, clientA.id);
    const { body } = await request(app.getHttpServer())
      .post("/invoices")
      .set(authHeader(tokenA))
      .set("Idempotency-Key", randomUUID())
      .send({ source: "milestone", milestoneId: rows[0]!.id })
      .expect(201);
    const before = await reload(body.id);

    await expectOwnerIsolation(app, tokenB, body.id, INVOICE_ROUTES);

    expect(await reload(body.id)).toEqual(before);
    const [milestone] = await db.select().from(milestones).where(eq(milestones.id, rows[0]!.id));
    expect(milestone?.invoiceId).toBe(body.id);
  });

  it("fails when a route answers anything but 404 (the owner's own token gets 200)", async () => {
    const { invoice } = await insertInvoice(db, ownerA.id, clientA.id);

    await expect(expectOwnerIsolation(app, tokenA, invoice.id, INVOICE_ROUTES)).rejects.toThrow(
      /GET \/invoices\/.+ status/,
    );
  });
});
