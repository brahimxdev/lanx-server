import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import { type ClientRow, clients } from "@/modules/clients/clients.tables.js";
import { type UserRow, users } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertReadyFile } from "../../../../test/factories/files.js";
import { insertSentContract } from "../../../../test/factories/contracts.js";
import {
  insertInvoice,
  insertOpenInvoice,
  insertPaidInvoice,
  insertVoidInvoice,
} from "../../../../test/factories/invoices.js";
import { insertSentProposal, testPublicLinks } from "../../../../test/factories/proposals.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createInvoicesTestApp } from "../../../../test/helpers/invoices-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { publicInvoiceResponseSchema } from "../invoices.schemas.js";
import { invoices } from "../invoices.tables.js";

const NOW = new Date("2027-01-04T10:00:00.000Z");

// TRD §9 rows 36, 38
describe("Public invoice view", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let owner: UserRow;
  let client: ClientRow;
  let ownerToken: string;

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
    clock.set(NOW);
    owner = await insertVerifiedUser(db, { timezone: "UTC" });
    client = await insertClient(db, owner.id);
    ownerToken = await issueAccessToken(app, owner.id);
  });

  const http = () => request(app.getHttpServer());
  const view = (token: string) => http().get(`/public/invoices/${token}`);
  const reload = async (id: string) => {
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    return row;
  };
  const activityOf = async (id: string) =>
    (await db.select().from(activityEvents).where(eq(activityEvents.subjectId, id))).map(
      ({ action, actor }) => ({ action, actor }),
    );

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  it("answers 200 without signing in, no-store, with exactly the public fields", async () => {
    const { invoice, lines, token } = await insertOpenInvoice(db, owner.id, client.id);

    const res = await view(token);

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(publicInvoiceResponseSchema.parse(res.body)).toMatchObject({
      number: invoice.number,
      status: "open",
      total: invoice.total,
      amountDue: invoice.total,
      pdfReady: false,
      paidAt: null,
    });
    const body = JSON.stringify(res.body);
    for (const hidden of [
      invoice.id,
      owner.id,
      client.id,
      lines[0]!.id,
      token,
      invoice.publicTokenHash!,
      invoice.publicTokenCiphertext!,
    ]) {
      expect(body).not.toContain(hidden);
    }
  });

  it("records the first view once", async () => {
    const { invoice, token } = await insertOpenInvoice(db, owner.id, client.id);

    const first = await view(token);
    clock.set(new Date(NOW.getTime() + 60_000));
    const second = await view(token);

    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect((await reload(invoice.id))?.viewedAt).toEqual(NOW);
    expect(await activityOf(invoice.id)).toEqual([{ action: "invoice.viewed", actor: "client" }]);
  });

  it("records one activity row for two first views at once", async () => {
    const { invoice, token } = await insertOpenInvoice(db, owner.id, client.id);

    const results = await Promise.all([view(token), view(token)]);

    expect(results.map(({ status }) => status)).toEqual([200, 200]);
    expect(await activityOf(invoice.id)).toHaveLength(1);
  });

  it("keeps a paid invoice viewable without recording a view", async () => {
    const { invoice, token } = await insertPaidInvoice(db, owner.id, client.id);

    const res = await view(token);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "paid", amountPaid: invoice.total, amountDue: 0 });
    expect(await reload(invoice.id)).toEqual(invoice);
    expect(await activityOf(invoice.id)).toEqual([]);
  });

  it("shows the client and business from the snapshots, not the current records", async () => {
    const { token } = await insertOpenInvoice(db, owner.id, client.id);
    const before = await view(token);
    await db.update(clients).set({ email: "new@acme.example" }).where(eq(clients.id, client.id));
    await db.update(users).set({ email: "new@owner.example" }).where(eq(users.id, owner.id));

    const after = await view(token);

    expect(after.body.from).toEqual(before.body.from);
    expect(after.body.to).toEqual(before.body.to);
  });

  it.each([
    ["America/New_York", false],
    ["UTC", true],
  ])("counts overdue from the owner's date in %s: %s", async (timezone, overdue) => {
    const local = await insertVerifiedUser(db, { timezone });
    const localClient = await insertClient(db, local.id);
    const { token } = await insertOpenInvoice(db, local.id, localClient.id, {
      dueOn: "2027-01-03",
    });
    clock.set(new Date("2027-01-04T03:00:00.000Z"));

    expect((await view(token)).body.overdue).toBe(overdue);
  });

  it("opens the link of a sent invoice, then answers 410 once it is voided", async () => {
    const { invoice } = await insertInvoice(db, owner.id, client.id);
    const sent = await http()
      .post(`/invoices/${invoice.id}/send`)
      .set(authHeader(ownerToken))
      .set("Idempotency-Key", randomUUID())
      .expect(200);
    const token = new URL(sent.body.publicUrl).pathname.split("/").at(-1)!;
    expect((await view(token)).status).toBe(200);

    await http()
      .post(`/invoices/${invoice.id}/void`)
      .set(authHeader(ownerToken))
      .send({ reason: "Private reason" })
      .expect(200);

    const res = await view(token);
    expectProblem(res, "PUBLIC_LINK_INACTIVE", 410);
    expect(JSON.stringify(res.body)).not.toContain("Private reason");
  });

  it("records no view of a voided invoice", async () => {
    const { invoice, token } = await insertVoidInvoice(db, owner.id, client.id);

    expectProblem(await view(token), "PUBLIC_LINK_INACTIVE", 410);

    expect(await reload(invoice.id)).toEqual(invoice);
    expect(await activityOf(invoice.id)).toEqual([]);
  });

  it.each([
    ["an unknown token", () => testPublicLinks.issue().token],
    ["a short token", () => "abc"],
    ["a token with invalid characters", () => "!".repeat(43)],
  ])("answers 404 NOT_FOUND for %s", async (_label, tokenOf) => {
    expectProblem(await view(tokenOf()), "NOT_FOUND", 404);
  });

  it("answers 404 for a draft's id, since a draft has no token", async () => {
    const { invoice } = await insertInvoice(db, owner.id, client.id);

    expectProblem(await view(invoice.id), "NOT_FOUND", 404);
  });

  it("answers 404 for a proposal or contract token", async () => {
    const proposal = await insertSentProposal(db, owner.id, client.id);
    const contract = await insertSentContract(db, owner.id, client.id);

    expectProblem(await view(proposal.token), "NOT_FOUND", 404);
    expectProblem(await view(contract.token), "NOT_FOUND", 404);
  });

  it("answers the 31st view in a minute with 429 and Retry-After", async () => {
    const { token } = await insertOpenInvoice(db, owner.id, client.id);

    for (let i = 0; i < 30; i++) expect((await view(token)).status).toBe(200);
    const blocked = await view(token);

    expectProblem(blocked, "TOO_MANY_REQUESTS", 429);
    expect(blocked.headers["retry-after"]).toBeDefined();
  });

  describe("download-url", () => {
    const download = (token: string) => http().post(`/public/invoices/${token}/download-url`);
    const insertWithPdf = async (insert = insertOpenInvoice) => {
      const pdf = await insertReadyFile(db, owner.id, "invoice_pdf");
      return { ...(await insert(db, owner.id, client.id, { pdfFileId: pdf.id })), pdf };
    };

    it.each([
      ["open", insertOpenInvoice],
      ["paid", insertPaidInvoice],
    ])("answers 200 with a signed attachment URL for an %s invoice", async (status, insert) => {
      const { invoice, token, pdf } = await insertWithPdf(insert);

      const res = await download(token);

      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body).toEqual({
        url: expect.any(String),
        expiresAt: new Date(NOW.getTime() + 300_000).toISOString(),
      });
      const url = new URL(res.body.url as string);
      expect(url.searchParams.get("key")).toBe(pdf.storageKey);
      expect(url.searchParams.get("disposition")).toContain("attachment");
      expect(await activityOf(invoice.id)).toEqual([]);
      expect((await view(token)).body).toMatchObject({ status, pdfReady: true });
    });

    it("answers 409 INVOICE_PDF_NOT_READY before the PDF exists (row 38)", async () => {
      const { token } = await insertOpenInvoice(db, owner.id, client.id);

      expectProblem(await download(token), "INVOICE_PDF_NOT_READY", 409);
      expect((await view(token)).body).toMatchObject({ pdfReady: false });
    });

    it("answers 410 for a voided invoice, even with a PDF", async () => {
      const { token } = await insertWithPdf(insertVoidInvoice);

      expectProblem(await download(token), "PUBLIC_LINK_INACTIVE", 410);
    });

    it("answers 404 for an unknown or malformed token", async () => {
      expectProblem(await download(testPublicLinks.issue().token), "NOT_FOUND", 404);
      expectProblem(await download("abc"), "NOT_FOUND", 404);
    });
  });
});
