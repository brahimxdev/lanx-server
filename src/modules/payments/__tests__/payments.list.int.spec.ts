import { randomUUID } from "node:crypto";
import { type INestApplication } from "@nestjs/common";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertOpenInvoice } from "../../../../test/factories/invoices.js";
import { insertPayment } from "../../../../test/factories/payments.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createPaymentsTestApp } from "../../../../test/helpers/payments-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";

describe("List payments", () => {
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
    ({ app, clock } = await createPaymentsTestApp(db));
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

  const http = () => request(app.getHttpServer());
  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };
  const insertOpen = async (overrides: Parameters<typeof insertOpenInvoice>[3] = {}) =>
    (await insertOpenInvoice(db, ownerA.id, clientA.id, overrides)).invoice;
  const listPayments = (id: string, query: object = {}) =>
    http().get(`/invoices/${id}/payments`).set(authHeader(tokenA)).query(query);

  it("pages newest first, with only this invoice's payments", async () => {
    const invoice = await insertOpen();
    const other = await insertOpen();
    const first = await insertPayment(db, invoice);
    const second = await insertPayment(db, invoice);
    const third = await insertPayment(db, invoice);
    await insertPayment(db, other);
    const ids = (res: request.Response) => res.body.data.map(({ id }: { id: string }) => id);

    const page = await listPayments(invoice.id, { limit: 2 });

    expect(page.status).toBe(200);
    expect(ids(page)).toEqual([third.id, second.id]);
    expect(page.body.data[0]).not.toHaveProperty("ownerId");
    const last = await listPayments(invoice.id, { limit: 2, cursor: page.body.nextCursor });
    expect(ids(last)).toEqual([first.id]);
    expect(last.body.nextCursor).toBeNull();
  });

  it("answers an empty page for an invoice without payments", async () => {
    const invoice = await insertOpen();

    const res = await listPayments(invoice.id);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [], nextCursor: null });
  });

  it("refuses a bad cursor and an unknown parameter, and 404s an unknown invoice", async () => {
    const invoice = await insertOpen();

    expectProblem(await listPayments(invoice.id, { cursor: "nope" }), "INVALID_CURSOR", 400);
    expectProblem(await listPayments(invoice.id, { method: "cash" }), "VALIDATION_FAILED", 422);
    expectProblem(await listPayments(randomUUID()), "NOT_FOUND", 404);
  });
});
