import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  insertOpenInvoice,
  insertPaidInvoice,
  insertVoidInvoice,
} from "../../../../test/factories/invoices.js";
import { insertUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createInvoicesTestApp } from "../../../../test/helpers/invoices-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { invoiceLineItems, invoices } from "../invoices.tables.js";

const SENT_INVOICES = [
  ["open", insertOpenInvoice],
  ["paid", insertPaidInvoice],
  ["void", insertVoidInvoice],
] as const;

// TRD §9 row 22
describe("Delete invoices", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let ownerA: UserRow;
  let clientA: ClientRow;
  let tokenA: string;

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
    ownerA = await insertUser(db);
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
  });

  const http = () => request(app.getHttpServer());
  const createInvoice = () =>
    http()
      .post("/invoices")
      .set(authHeader(tokenA))
      .set("Idempotency-Key", randomUUID())
      .send({
        source: "custom",
        clientId: clientA.id,
        currency: "USD",
        lineItems: [{ description: "Design", quantity: 1, unitAmount: 50000 }],
      });
  const deleteInvoice = (id: string) => http().delete(`/invoices/${id}`).set(authHeader(tokenA));

  const countRows = async (id: string) => ({
    invoices: await db.$count(invoices, eq(invoices.id, id)),
    lines: await db.$count(invoiceLineItems, eq(invoiceLineItems.invoiceId, id)),
    activity: await db.$count(activityEvents, eq(activityEvents.subjectId, id)),
  });

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  it("deletes a draft with its lines and activity: 204, other invoices kept", async () => {
    const kept = await createInvoice();
    const removed = await createInvoice();
    expect(await countRows(removed.body.id)).toEqual({ invoices: 1, lines: 1, activity: 1 });

    const res = await deleteInvoice(removed.body.id);

    expect(res.status).toBe(204);
    expect(res.text).toBe("");
    expect(await countRows(removed.body.id)).toEqual({ invoices: 0, lines: 0, activity: 0 });
    expect(await countRows(kept.body.id)).toEqual({ invoices: 1, lines: 1, activity: 1 });
  });

  it("never reuses the number of a deleted draft", async () => {
    const first = await createInvoice();
    expect(first.body.number).toBe("INV-0001");
    await deleteInvoice(first.body.id);

    expect((await createInvoice()).body.number).toBe("INV-0002");
  });

  // §9 row 22
  it.each(SENT_INVOICES)(
    "refuses to delete an invoice that is %s: 409 INVOICE_INVALID_STATE, nothing deleted",
    async (_status, insert) => {
      const { invoice } = await insert(db, ownerA.id, clientA.id);

      expectProblem(await deleteInvoice(invoice.id), "INVOICE_INVALID_STATE", 409);
      expect(await countRows(invoice.id)).toMatchObject({ invoices: 1, lines: 2 });
    },
  );

  it("answers 404 NOT_FOUND for an unknown id", async () => {
    expectProblem(await deleteInvoice(randomUUID()), "NOT_FOUND", 404);
  });
});
