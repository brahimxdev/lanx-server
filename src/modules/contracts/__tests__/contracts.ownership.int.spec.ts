import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { InMemoryDisk } from "@nestjs/storage";
import { asc, eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ActivityRecorder, activityEvents } from "@/core/activity/index.js";
import type { PdfRenderer } from "@/core/pdf/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { FilesRepository } from "@/modules/files/files.repository.js";
import { FilesService } from "@/modules/files/files.service.js";
import { files } from "@/modules/files/files.tables.js";
import { SystemFilesService } from "@/modules/files/system-files.service.js";
import { UsersService } from "@/modules/users/users.service.js";
import { type UserRow, users } from "@/modules/users/users.tables.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { FakePdfRenderer } from "../../../../test/fakes/pdf-renderer.js";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  insertContract,
  insertSentContract,
  insertSignedContract,
} from "../../../../test/factories/contracts.js";
import { insertReadyFile } from "../../../../test/factories/files.js";
import { insertProposal } from "../../../../test/factories/proposals.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createContractsTestApp } from "../../../../test/helpers/contracts-app.js";
import { expectOwnerIsolation, type OwnedRoute } from "../../../../test/helpers/ownership.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import type { ContractMailService } from "../contract-mail.service.js";
import { ContractPdfService } from "../contract-pdf.service.js";
import type { ContractsQueue } from "../contracts.queue.js";
import { ContractsRepository } from "../contracts.repository.js";
import type { ListContractsResponse } from "../contracts.schemas.js";
import { contractSignatures, contracts } from "../contracts.tables.js";

const CONTRACT_ROUTES: readonly OwnedRoute[] = [
  { method: "get", path: (id) => `/contracts/${id}` },
  { method: "get", path: (id) => `/contracts/${id}/activity` },
  { method: "patch", path: (id) => `/contracts/${id}`, body: { title: "Hijacked" } },
  {
    method: "post",
    path: (id) => `/contracts/${id}/send`,
    body: { name: "Intruder", agree: true },
    headers: { "Idempotency-Key": randomUUID() },
  },
  { method: "post", path: (id) => `/contracts/${id}/revise` },
  { method: "post", path: (id) => `/contracts/${id}/void`, body: { reason: "Hijacked" } },
  { method: "delete", path: (id) => `/contracts/${id}` },
];

// TRD §9 rows 32, 35, 36
describe("Contract ownership isolation", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let clientB: ClientRow;
  let tokenA: string;
  let tokenB: string;

  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app } = await createContractsTestApp(db));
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
    clientB = await insertClient(db, ownerB.id);
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  const reload = async (id: string) => {
    const [contract] = await db.select().from(contracts).where(eq(contracts.id, id));
    const signatures = await db
      .select()
      .from(contractSignatures)
      .where(eq(contractSignatures.contractId, id))
      .orderBy(asc(contractSignatures.id));
    return { contract, signatures };
  };
  const outboxCount = async () => {
    const { rows } = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from nest_outbox.messages`,
    );
    return rows[0]?.count;
  };

  // §9 row 35
  describe("`:id` routes", () => {
    it.each([
      ["draft", () => insertContract(db, ownerA.id, clientA.id)],
      ["sent", async () => (await insertSentContract(db, ownerA.id, clientA.id)).contract],
      ["signed", async () => (await insertSignedContract(db, ownerA.id, clientA.id)).contract],
    ] as const)(
      "answers 404 NOT_FOUND to B on every route for A's %s contract, and leaves it unchanged",
      async (_status, insert) => {
        const contract = await insert();
        const before = await reload(contract.id);

        await expectOwnerIsolation(app, tokenB, contract.id, CONTRACT_ROUTES);

        expect(await reload(contract.id)).toEqual(before);
        expect(await outboxCount()).toBe(0);
        expect(await db.$count(activityEvents, eq(activityEvents.subjectId, contract.id))).toBe(0);
      },
    );

    it("fails when a route answers anything but 404 (the owner's own token gets 200)", async () => {
      const contract = await insertContract(db, ownerA.id, clientA.id);

      await expect(
        expectOwnerIsolation(app, tokenA, contract.id, CONTRACT_ROUTES),
      ).rejects.toThrow(/GET \/contracts\/.+ status/);
    });
  });

  // §9 row 35
  describe("another owner's client as clientId", () => {
    it("answers 404 NOT_FOUND to B's create and stores nothing", async () => {
      const res = await http()
        .post("/contracts")
        .set(authHeader(tokenB))
        .send({ clientId: clientA.id, title: "Hijacked", currency: "USD" });

      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ errorCode: "NOT_FOUND" });
      expect(await db.$count(contracts)).toBe(0);
    });

    it("answers 404 NOT_FOUND to B's update of its own draft and leaves it unchanged", async () => {
      const draft = await insertContract(db, ownerB.id, clientB.id);
      const before = await reload(draft.id);

      const res = await http()
        .patch(`/contracts/${draft.id}`)
        .set(authHeader(tokenB))
        .send({ clientId: clientA.id });

      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ errorCode: "NOT_FOUND" });
      expect(await reload(draft.id)).toEqual(before);
    });
  });

  // §9 row 36
  describe("list and search", () => {
    const listAs = async (token: string, query: Record<string, string> = {}) => {
      const res = await http().get("/contracts").query(query).set(authHeader(token));
      expect(res.status).toBe(200);
      return res.body as ListContractsResponse;
    };

    it.each([
      ["without filters", () => ({})],
      ["with status = sent", () => ({ status: "sent" })],
      ["with q = A's title", () => ({ q: "Ownership Probe" })],
      ["with q = A's number", () => ({ q: "CON-9001" })],
      ["with clientId = A's client", () => ({ clientId: clientA.id })],
    ] as const)("returns none of A's contracts to B %s", async (filter, query) => {
      const aContracts = [
        await insertContract(db, ownerA.id, clientA.id, {
          title: "Ownership Probe",
          number: "CON-9001",
        }),
        (
          await insertSentContract(db, ownerA.id, clientA.id, {
            title: "Ownership Probe",
            number: "CON-9002",
          })
        ).contract,
      ];
      const { contract: bContract } = await insertSentContract(db, ownerB.id, clientB.id, {
        title: "B's Own",
      });

      const asB = await listAs(tokenB, query());
      const asA = await listAs(tokenA, query());

      const aIds = aContracts.map((c) => c.id);
      expect(asB.data.some((c) => aIds.includes(c.id))).toBe(false);
      expect(asB.nextCursor).toBeNull();
      if (filter === "without filters" || filter === "with status = sent") {
        expect(asB.data.map((c) => c.id)).toEqual([bContract.id]);
      }
      expect(asA.data.some((c) => aIds.includes(c.id))).toBe(true);
    });

    it("returns nothing to B for ?proposalId= of A's proposal", async () => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id);
      const aContract = await insertContract(db, ownerA.id, clientA.id, {
        proposalId: proposal.id,
      });

      const asB = await listAs(tokenB, { proposalId: proposal.id });
      const asA = await listAs(tokenA, { proposalId: proposal.id });

      expect(asB.data).toEqual([]);
      expect(asA.data.map((c) => c.id)).toEqual([aContract.id]);
    });
  });

  // §9 row 32
  describe("owner deleted", () => {
    const renderer = new FakePdfRenderer();

    const pdfService = () => {
      const filesRepository = new FilesRepository(db);
      const clock = new FakeClock();
      return new ContractPdfService(
        db,
        new ContractsRepository(db),
        app.get(FilesService, { strict: false }),
        new SystemFilesService(
          db,
          filesRepository,
          new InMemoryDisk(),
          new InMemoryDisk(),
          clock,
        ),
        app.get(UsersService, { strict: false }),
        app.get(ActivityRecorder, { strict: false }),
        renderer as unknown as PdfRenderer,
        {} as ContractMailService,
        new FakeQueueProducer<ContractsQueue>().asProducer(),
      );
    };

    it("deletes contracts, then files, then the user; everything of A's goes; the link 404s; a queued render finishes", async () => {
      const signed = await insertSignedContract(db, ownerA.id, clientA.id);
      const pdf = await insertReadyFile(db, ownerA.id, "contract_pdf", {
        attachedToType: "contract",
        attachedToId: signed.contract.id,
      });
      await db
        .update(contracts)
        .set({ signedPdfFileId: pdf.id })
        .where(eq(contracts.id, signed.contract.id));
      await insertContract(db, ownerA.id, clientA.id, { number: "CON-0002" });
      await db.insert(activityEvents).values({
        ownerId: ownerA.id,
        subjectType: "contract",
        subjectId: signed.contract.id,
        action: "contract.signed",
        actor: "client",
        occurredAt: new Date(),
      });
      const bContract = await insertSentContract(db, ownerB.id, clientB.id);
      expect((await http().get(`/public/contracts/${signed.token}`)).status).toBe(200);

      await expect(db.delete(users).where(eq(users.id, ownerA.id))).rejects.toThrow();
      await expect(db.delete(files).where(eq(files.ownerId, ownerA.id))).rejects.toThrow();

      await db.delete(contracts).where(eq(contracts.ownerId, ownerA.id));
      await db.delete(files).where(eq(files.ownerId, ownerA.id));
      await db.delete(users).where(eq(users.id, ownerA.id));

      expect(await db.$count(contracts, eq(contracts.ownerId, ownerA.id))).toBe(0);
      expect(await db.$count(contractSignatures, eq(contractSignatures.ownerId, ownerA.id))).toBe(
        0,
      );
      expect(await db.$count(files, eq(files.ownerId, ownerA.id))).toBe(0);
      expect(await db.$count(activityEvents, eq(activityEvents.ownerId, ownerA.id))).toBe(0);

      const view = await http().get(`/public/contracts/${signed.token}`);
      expect(view.status).toBe(404);
      expect(view.body).toMatchObject({ errorCode: "NOT_FOUND" });

      await expect(pdfService().renderSignedPdf(signed.contract.id)).resolves.toBeUndefined();
      expect(renderer.rendered).toEqual([]);

      expect((await reload(bContract.contract.id)).contract).toEqual(bContract.contract);
      expect((await http().get(`/public/contracts/${bContract.token}`)).status).toBe(200);
    });
  });
});
