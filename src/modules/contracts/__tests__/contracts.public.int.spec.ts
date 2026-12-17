import { randomUUID } from "node:crypto";
import { type INestApplication, Logger } from "@nestjs/common";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import { DomainEvents } from "@/core/outbox/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertSentContract, insertSignedContract } from "../../../../test/factories/contracts.js";
import { insertReadyFile } from "../../../../test/factories/files.js";
import { insertBusinessProfile, insertVerifiedUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createContractsTestApp } from "../../../../test/helpers/contracts-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { ContractsService } from "../contracts.service.js";
import { contractSignatures, contracts } from "../contracts.tables.js";
import { CONSENT_VERSION } from "../domain/consent.js";

const PUBLIC_KEYS = [
  "number",
  "status",
  "revision",
  "title",
  "scope",
  "terms",
  "currency",
  "taxRateBps",
  "schedule",
  "contentHash",
  "consent",
  "signatures",
  "sentAt",
  "signedAt",
  "pdfReady",
  "from",
  "to",
].sort();

const NOW = new Date("2026-12-17T10:05:00.000Z");

// TRD §9 rows 11–16, 29, 30, 37, 38, 42
describe("Public contract view and sign", () => {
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
    ({ app, clock } = await createContractsTestApp(db));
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
    owner = await insertVerifiedUser(db);
    await insertBusinessProfile(db, owner.id, { businessName: "Ada Studio" });
    client = await insertClient(db, owner.id);
    ownerToken = await issueAccessToken(app, owner.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());
  const view = (token: string) => http().get(`/public/contracts/${token}`);
  const sign = (token: string, body: object) =>
    http().post(`/public/contracts/${token}/sign`).set("User-Agent", "Mozilla/5.0 Test").send(body);
  const ownerAction = (id: string, action: "revise" | "void") =>
    http().post(`/contracts/${id}/${action}`).set(authHeader(ownerToken)).send({});
  const ownerSend = (id: string) =>
    http()
      .post(`/contracts/${id}/send`)
      .set(authHeader(ownerToken))
      .set("Idempotency-Key", randomUUID())
      .send({ name: "Ada Obi", agree: true });

  const insertSent = async () => {
    const sent = await insertSentContract(db, owner.id, client.id);
    const contentHash = sent.contract.contentHash ?? "";
    const signBody = (overrides: object = {}) => ({
      name: "Chidi Client",
      agree: true,
      contentHash,
      ...overrides,
    });
    return { ...sent, contentHash, signBody };
  };

  const reload = async (id: string) => {
    const [row] = await db.select().from(contracts).where(eq(contracts.id, id));
    return row;
  };
  const clientSignaturesOf = (id: string) =>
    db
      .select()
      .from(contractSignatures)
      .where(and(eq(contractSignatures.contractId, id), eq(contractSignatures.party, "client")));
  const activityOf = async (id: string) =>
    (
      await db
        .select()
        .from(activityEvents)
        .where(eq(activityEvents.subjectId, id))
        .orderBy(asc(activityEvents.id))
    ).map(({ action, actor }) => ({ action, actor }));
  const outboxMessages = async () => {
    const { rows } = await db.execute<{ topic: string; key: string; payload: unknown }>(
      sql`select topic, key, payload from nest_outbox.messages order by seq`,
    );
    return rows;
  };

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  describe("view", () => {
    it("answers 200 with exactly the public keys, no-store, and records the first view once", async () => {
      const { contract, token, contentHash } = await insertSent();

      const first = await view(token);
      clock.set(new Date(NOW.getTime() + 60_000));
      const second = await view(token);

      expect(first.status).toBe(200);
      expect(first.headers["cache-control"]).toBe("no-store");
      expect(Object.keys(first.body).sort()).toEqual(PUBLIC_KEYS);
      expect(first.body).toMatchObject({
        number: contract.number,
        status: "sent",
        revision: 1,
        contentHash,
        consent: { version: CONSENT_VERSION },
        signatures: [{ party: "owner", name: "Sam Owner" }],
        signedAt: null,
        pdfReady: false,
      });
      expect(second.status).toBe(200);
      expect((await reload(contract.id))?.viewedAt).toEqual(NOW);
      expect(await activityOf(contract.id)).toEqual([
        { action: "contract.viewed", actor: "client" },
      ]);
      expect(await outboxMessages()).toEqual([]);
    });

    // §9 row 38: the route has no identity, so the owner's own open counts too
    it("counts the owner opening their own link as the client's first view", async () => {
      const { contract, token } = await insertSent();

      expect((await view(token).set(authHeader(ownerToken))).status).toBe(200);

      expect((await reload(contract.id))?.viewedAt).toEqual(NOW);
      expect(await activityOf(contract.id)).toEqual([
        { action: "contract.viewed", actor: "client" },
      ]);
    });

    it("keeps a signed contract viewable without recording a view", async () => {
      const { contract, token, signBody } = await insertSent();
      expect((await sign(token, signBody())).status).toBe(200);

      const res = await view(token);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: "signed", signedAt: NOW.toISOString() });
      expect((await reload(contract.id))?.viewedAt).toBeNull();
    });
  });

  describe("sign", () => {
    // §9 row 11
    it("signs with evidence, one activity and one contract.signed event", async () => {
      const { contract, token, contentHash, signBody } = await insertSent();

      const res = await sign(token, signBody());

      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(Object.keys(res.body).sort()).toEqual(PUBLIC_KEYS);
      expect(res.body).toMatchObject({
        status: "signed",
        signedAt: NOW.toISOString(),
        signatures: [
          { party: "owner", name: "Sam Owner" },
          { party: "client", name: "Chidi Client", signedAt: NOW.toISOString() },
        ],
      });
      const [signature] = await clientSignaturesOf(contract.id);
      expect(signature).toMatchObject({
        ownerId: owner.id,
        revision: 1,
        signerName: "Chidi Client",
        signerEmail: contract.clientSnapshot?.email,
        signedAt: NOW,
        userAgent: "Mozilla/5.0 Test",
        consentVersion: CONSENT_VERSION,
        contentHash,
      });
      expect(signature?.ip).toEqual(expect.any(String));
      expect(await reload(contract.id)).toMatchObject({ status: "signed", signedAt: NOW });
      expect(await activityOf(contract.id)).toEqual([
        { action: "contract.signed", actor: "client" },
      ]);
      expect(await outboxMessages()).toEqual([
        {
          topic: "contract.signed",
          key: contract.id,
          payload: { contractId: contract.id, ownerId: owner.id, revision: 1 },
        },
      ]);
    });

    it("stores only the first 512 characters of the user agent", async () => {
      const { contract, token, signBody } = await insertSent();

      await http()
        .post(`/public/contracts/${token}/sign`)
        .set("User-Agent", "x".repeat(600))
        .send(signBody());

      expect((await clientSignaturesOf(contract.id))[0]?.userAgent).toBe("x".repeat(512));
    });

    // §9 row 11
    it("answers 200 to a repeat sign with nothing new written", async () => {
      const { contract, token, signBody } = await insertSent();

      const first = await sign(token, signBody());
      const repeat = await sign(token, signBody({ name: "Someone Else" }));

      expect(first.status).toBe(200);
      expect(repeat.status).toBe(200);
      expect(repeat.body).toEqual(first.body);
      expect(await clientSignaturesOf(contract.id)).toHaveLength(1);
      expect(await outboxMessages()).toHaveLength(1);
    });

    // §9 row 11
    it("lets two concurrent signs both answer 200 with one signature and one event", async () => {
      const { contract, token, signBody } = await insertSent();

      const results = await Promise.all([sign(token, signBody()), sign(token, signBody())]);

      expect(results.map((res) => res.status)).toEqual([200, 200]);
      expect(await clientSignaturesOf(contract.id)).toHaveLength(1);
      expect(await outboxMessages()).toHaveLength(1);
    });

    // §9 row 14
    it("answers 409 CONTRACT_CONTENT_CHANGED for a contentHash that isn't current", async () => {
      const { contract, token, signBody } = await insertSent();

      expectProblem(
        await sign(token, signBody({ contentHash: "0".repeat(64) })),
        "CONTRACT_CONTENT_CHANGED",
        409,
      );
      expect(await reload(contract.id)).toEqual(contract);
      expect(await clientSignaturesOf(contract.id)).toEqual([]);
      expect(await outboxMessages()).toEqual([]);
    });

    // §9 row 15
    it.each([
      ["agree: false", { agree: false }],
      ["an empty name", { name: "  " }],
      ["a malformed contentHash", { contentHash: "ABC" }],
      ["an unknown field", { extra: 1 }],
    ])("answers 422 VALIDATION_FAILED for %s", async (_, overrides) => {
      const { contract, token, signBody } = await insertSent();

      expectProblem(await sign(token, signBody(overrides)), "VALIDATION_FAILED", 422);
      expect((await reload(contract.id))?.status).toBe("sent");
    });

    // §9 row 42
    it("answers the 11th sign on one token in a minute with 429 and Retry-After", async () => {
      const { token, signBody } = await insertSent();

      for (let i = 0; i < 10; i++) expect((await sign(token, signBody())).status).toBe(200);
      const blocked = await sign(token, signBody());

      expectProblem(blocked, "TOO_MANY_REQUESTS", 429);
      expect(blocked.headers["retry-after"]).toBeDefined();
    });
  });

  // §9 rows 12, 13
  describe.each(["revise", "void"] as const)("sign races %s", (action) => {
    it(`refuses ${action} after sign with 409, keeping the signature`, async () => {
      const { contract, token, signBody } = await insertSent();
      expect((await sign(token, signBody())).status).toBe(200);

      expectProblem(await ownerAction(contract.id, action), "CONTRACT_INVALID_STATE", 409);
      expect((await reload(contract.id))?.status).toBe("signed");
    });

    // §9 rows 16, 30
    it(`refuses view and sign after ${action} with 410`, async () => {
      const { contract, token, signBody } = await insertSent();
      expect((await ownerAction(contract.id, action)).status).toBe(200);

      expectProblem(await view(token), "PUBLIC_LINK_INACTIVE", 410);
      expectProblem(await sign(token, signBody()), "PUBLIC_LINK_INACTIVE", 410);
      expect(await clientSignaturesOf(contract.id)).toEqual([]);
      expect((await outboxMessages()).map((m) => m.topic)).not.toContain("contract.signed");
    });
  });

  // §9 rows 14, 30
  it("answers 404 for the old link after a revise and resend", async () => {
    const { contract, token, signBody } = await insertSent();
    expect((await ownerAction(contract.id, "revise")).status).toBe(200);
    expect((await ownerSend(contract.id)).status).toBe(200);

    expectProblem(await view(token), "NOT_FOUND", 404);
    expectProblem(await sign(token, signBody()), "NOT_FOUND", 404);
    expect((await reload(contract.id))?.status).toBe("sent");
  });

  // §9 row 29
  it.each([
    ["a malformed token", "not-a-token"],
    ["an unknown token", "A".repeat(43)],
  ])("answers 404 NOT_FOUND for %s on both routes", async (_, token) => {
    const { signBody } = await insertSent();

    expectProblem(await view(token), "NOT_FOUND", 404);
    expectProblem(await sign(token, signBody()), "NOT_FOUND", 404);
  });

  it("writes nothing when the sign transaction rolls back after the event", async () => {
    const { contract, token, signBody } = await insertSent();
    const events: DomainEvents = app.get(ContractsService, { strict: false })["events"];
    const add = events.add.bind(events);
    vi.spyOn(events, "add").mockImplementationOnce(async (...args) => {
      await add(...args);
      throw new Error("Failure after the event was added");
    });
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

    expect((await sign(token, signBody())).status).toBe(500);

    expect(await reload(contract.id)).toEqual(contract);
    expect(await clientSignaturesOf(contract.id)).toEqual([]);
    expect(await activityOf(contract.id)).toEqual([]);
    expect(await outboxMessages()).toEqual([]);
  });

  describe("download-url", () => {
    const download = (token: string) => http().post(`/public/contracts/${token}/download-url`);

    const insertSignedWithPdf = async (ownerId = owner.id, clientId = client.id) => {
      const pdf = await insertReadyFile(db, ownerId, "contract_pdf");
      const signed = await insertSignedContract(db, ownerId, clientId, { signedPdfFileId: pdf.id });
      return { ...signed, pdf };
    };

    it("answers 200 with a signed attachment URL once the PDF is attached, and pdfReady is true", async () => {
      const { token, pdf, contract } = await insertSignedWithPdf();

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
      expect((await view(token)).body).toMatchObject({ status: "signed", pdfReady: true });
      expect(await activityOf(contract.id)).toEqual([]);
    });

    it("answers 409 CONTRACT_PDF_NOT_READY for a signed contract without its PDF yet", async () => {
      const { token } = await insertSignedContract(db, owner.id, client.id);

      expectProblem(await download(token), "CONTRACT_PDF_NOT_READY", 409);
      expect((await view(token)).body).toMatchObject({ status: "signed", pdfReady: false });
    });

    it("answers 409 CONTRACT_PDF_NOT_READY for a sent contract", async () => {
      const { token } = await insertSent();

      expectProblem(await download(token), "CONTRACT_PDF_NOT_READY", 409);
    });

    it("answers 410 after void", async () => {
      const { contract, token } = await insertSent();
      expect((await ownerAction(contract.id, "void")).status).toBe(200);

      expectProblem(await download(token), "PUBLIC_LINK_INACTIVE", 410);
    });

    it("answers 404 for an unknown or malformed token", async () => {
      expectProblem(await download("A".repeat(43)), "NOT_FOUND", 404);
      expectProblem(await download("not-a-token"), "NOT_FOUND", 404);
    });

    it("only ever signs the contract's own file", async () => {
      const ownerB = await insertVerifiedUser(db);
      const clientB = await insertClient(db, ownerB.id);
      const a = await insertSignedWithPdf();
      const b = await insertSignedWithPdf(ownerB.id, clientB.id);

      const keyOf = async (token: string) =>
        new URL((await download(token)).body.url as string).searchParams.get("key");

      expect(await keyOf(a.token)).toBe(a.pdf.storageKey);
      expect(await keyOf(b.token)).toBe(b.pdf.storageKey);
    });
  });
});
