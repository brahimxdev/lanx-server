import type { INestApplication } from "@nestjs/common";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppException } from "@/core/errors/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  buildScheduleItems,
  insertContract,
  insertSentContract,
  insertSignedContract,
} from "../../../../test/factories/contracts.js";
import { insertProposal } from "../../../../test/factories/proposals.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { createContractsTestApp } from "../../../../test/helpers/contracts-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { ContractsService } from "../contracts.service.js";

const UNKNOWN_ID = "0193b3f4-0000-7000-8000-000000000000";

describe("signed contracts for other modules", () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let service: ContractsService;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let clientB: ClientRow;

  beforeAll(async () => {
    db = connectTestDatabase();
    ({ app } = await createContractsTestApp(db));
    service = app.get(ContractsService);
  });

  afterAll(async () => {
    await app.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    ownerA = await insertVerifiedUser(db);
    ownerB = await insertVerifiedUser(db);
    clientA = await insertClient(db, ownerA.id);
    clientB = await insertClient(db, ownerB.id);
  });

  const expectError = async (
    promise: Promise<unknown>,
    expected: { code: string; status: number; detail?: string },
  ) => {
    const error = await promise.catch((err: unknown) => err);
    expect(error).toBeInstanceOf(AppException);
    expect(error).toMatchObject(expected);
  };

  describe("getSignedSnapshot", () => {
    const signedAt = new Date("2026-12-20T10:05:00.000Z");

    it("returns every field for a contract drafted from a proposal", async () => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id);
      const { contract } = await insertSignedContract(db, ownerA.id, clientA.id, {
        proposalId: proposal.id,
        signedAt,
      });

      expect(await service.getSignedSnapshot(ownerA.id, contract.id)).toEqual({
        id: contract.id,
        number: contract.number,
        ownerId: ownerA.id,
        clientId: clientA.id,
        proposalId: proposal.id,
        title: "Brand refresh agreement",
        currency: "USD",
        taxRateBps: 750,
        billingType: "milestone",
        totalAmount: 190000,
        milestones: buildScheduleItems(),
        revision: 1,
        signedAt,
      });
    });

    it("returns a null proposalId for a contract created by hand", async () => {
      const [milestone] = buildScheduleItems();
      const { contract } = await insertSignedContract(db, ownerA.id, clientA.id, {
        billingType: "fixed",
        totalAmount: 90000,
        milestoneSchedule: milestone ? [milestone] : [],
      });

      expect(await service.getSignedSnapshot(ownerA.id, contract.id)).toMatchObject({
        proposalId: null,
        billingType: "fixed",
        totalAmount: 90000,
        milestones: [milestone],
      });
    });

    it("returns milestones in position order", async () => {
      const { contract } = await insertSignedContract(db, ownerA.id, clientA.id, {
        milestoneSchedule: buildScheduleItems().reverse(),
      });

      const { milestones } = await service.getSignedSnapshot(ownerA.id, contract.id);

      expect(milestones).toEqual(buildScheduleItems());
    });

    it("reads inside the caller's transaction", async () => {
      const snapshot = await db.transaction(async (tx) => {
        const { contract } = await insertSignedContract(tx, ownerA.id, clientA.id);
        return service.getSignedSnapshot(ownerA.id, contract.id, tx);
      });

      expect(snapshot.ownerId).toBe(ownerA.id);
    });

    it("refuses draft, sent and void contracts with 409 CONTRACT_INVALID_STATE", async () => {
      const draft = await insertContract(db, ownerA.id, clientA.id);
      const { contract: sent } = await insertSentContract(db, ownerA.id, clientA.id);
      const voided = await insertContract(db, ownerA.id, clientA.id, {
        status: "void",
        voidedAt: signedAt,
      });

      for (const { id } of [draft, sent, voided]) {
        await expectError(service.getSignedSnapshot(ownerA.id, id), {
          code: "CONTRACT_INVALID_STATE",
          status: 409,
          detail: "The contract hasn't been signed.",
        });
      }
    });

    it("answers 404 NOT_FOUND for an unknown contract", async () => {
      await expectError(service.getSignedSnapshot(ownerA.id, UNKNOWN_ID), {
        code: "NOT_FOUND",
        status: 404,
      });
    });

    it("answers 404 NOT_FOUND for another owner's signed contract", async () => {
      const { contract } = await insertSignedContract(db, ownerA.id, clientA.id);

      await expectError(service.getSignedSnapshot(ownerB.id, contract.id), {
        code: "NOT_FOUND",
        status: 404,
      });
    });
  });

  describe("listSignedForSystem", () => {
    const signedBefore = new Date("2026-12-20T12:00:00.000Z");
    const before = new Date("2026-12-20T11:59:59.999Z");

    it("lists only contracts signed before the cut-off, across owners", async () => {
      const { contract: a } = await insertSignedContract(db, ownerA.id, clientA.id, {
        signedAt: before,
      });
      const { contract: b } = await insertSignedContract(db, ownerB.id, clientB.id, {
        signedAt: before,
      });
      await insertSignedContract(db, ownerA.id, clientA.id, { signedAt: signedBefore });
      await insertContract(db, ownerA.id, clientA.id);
      await insertSentContract(db, ownerA.id, clientA.id);
      await insertContract(db, ownerA.id, clientA.id, { status: "void", voidedAt: before });

      expect(await service.listSignedForSystem({ signedBefore, limit: 10 })).toEqual([
        { id: a.id, ownerId: ownerA.id },
        { id: b.id, ownerId: ownerB.id },
      ]);
    });

    it("pages in id order, not signing order", async () => {
      const ids: string[] = [];
      for (const minutesEarlier of [1, 3, 2]) {
        const { contract } = await insertSignedContract(db, ownerA.id, clientA.id, {
          signedAt: new Date(signedBefore.getTime() - minutesEarlier * 60_000),
        });
        ids.push(contract.id);
      }

      const first = await service.listSignedForSystem({ signedBefore, limit: 2 });
      const second = await service.listSignedForSystem({
        signedBefore,
        afterId: first.at(-1)?.id,
        limit: 2,
      });
      const third = await service.listSignedForSystem({
        signedBefore,
        afterId: second.at(-1)?.id,
        limit: 2,
      });

      expect(first.map(({ id }) => id)).toEqual(ids.slice(0, 2));
      expect(second.map(({ id }) => id)).toEqual(ids.slice(2));
      expect(third).toEqual([]);
    });
  });
});
