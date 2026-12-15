import type { INestApplication } from "@nestjs/common";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ActivityModule } from "@/core/activity/index.js";
import { AppException } from "@/core/errors/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  buildClientSnapshot,
  buildSenderSnapshot,
  insertProposal,
  insertSentProposal,
} from "../../../../test/factories/proposals.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { ProposalsModule } from "../proposals.module.js";
import { ProposalsService } from "../proposals.service.js";

describe("ProposalsService.getAcceptedSnapshot", () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let service: ProposalsService;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;

  beforeAll(async () => {
    db = connectTestDatabase();
    ({ app } = await createAuthTestApp(db, {
      imports: [NumberingModule, ActivityModule, ProposalsModule, OutboxCoreModule.forRoot("api")],
    }));
    service = app.get(ProposalsService);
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
  });

  const acceptedAt = new Date("2026-12-08T10:05:00.000Z");
  const insertAccepted = () =>
    insertSentProposal(db, ownerA.id, clientA.id, {
      status: "accepted",
      acceptedAt,
      acceptedByName: "Ada Obi",
      acceptedIp: "203.0.113.7",
    });

  const errorCodeOf = async (promise: Promise<unknown>) => {
    const error = await promise.catch((err: unknown) => err);
    expect(error).toBeInstanceOf(AppException);
    return (error as AppException).code;
  };

  it("returns the TRD §15 shape for an accepted proposal", async () => {
    const { proposal, lines, milestones } = await insertAccepted();

    const snapshot = await service.getAcceptedSnapshot(ownerA.id, proposal.id);

    expect(snapshot).toEqual({
      id: proposal.id,
      number: proposal.number,
      ownerId: ownerA.id,
      clientId: clientA.id,
      title: proposal.title,
      summary: proposal.summary,
      terms: proposal.terms,
      currency: proposal.currency,
      billingType: proposal.billingType,
      lineItems: lines.map(({ description, quantity, unitAmount, amount }) => ({
        description,
        quantity,
        unitAmount,
        amount,
      })),
      milestones: milestones.map(
        ({ position, title, description, amount, dueOn, invoiceTrigger }) => ({
          position,
          title,
          description,
          amount,
          dueOn,
          invoiceTrigger,
        }),
      ),
      subtotal: proposal.subtotal,
      discount: proposal.discount,
      taxRateBps: proposal.taxRateBps,
      tax: proposal.tax,
      total: proposal.total,
      agreedAmount: proposal.subtotal - proposal.discount,
      clientSnapshot: buildClientSnapshot(),
      senderSnapshot: buildSenderSnapshot(),
      acceptedAt,
      acceptedByName: "Ada Obi",
    });
    expect(JSON.stringify(snapshot)).not.toContain("203.0.113.7");
  });

  it("reads inside the caller's transaction", async () => {
    const { proposal } = await insertAccepted();

    const snapshot = await db.transaction((tx) =>
      service.getAcceptedSnapshot(ownerA.id, proposal.id, tx),
    );

    expect(snapshot.id).toBe(proposal.id);
  });

  it.each(["sent", "declined"] as const)(
    "refuses a %s proposal with 409 PROPOSAL_INVALID_STATE",
    async (status) => {
      const { proposal } = await insertSentProposal(db, ownerA.id, clientA.id, {
        status,
        declinedAt: status === "declined" ? acceptedAt : null,
      });

      expect(await errorCodeOf(service.getAcceptedSnapshot(ownerA.id, proposal.id))).toBe(
        "PROPOSAL_INVALID_STATE",
      );
    },
  );

  it("refuses a draft with 409 PROPOSAL_INVALID_STATE", async () => {
    const { proposal } = await insertProposal(db, ownerA.id, clientA.id);

    expect(await errorCodeOf(service.getAcceptedSnapshot(ownerA.id, proposal.id))).toBe(
      "PROPOSAL_INVALID_STATE",
    );
  });

  it("answers 404 NOT_FOUND for another owner's accepted proposal", async () => {
    const { proposal } = await insertAccepted();

    expect(await errorCodeOf(service.getAcceptedSnapshot(ownerB.id, proposal.id))).toBe(
      "NOT_FOUND",
    );
  });
});
