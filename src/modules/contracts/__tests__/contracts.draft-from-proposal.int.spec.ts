import { type INestApplication, Logger, Module } from "@nestjs/common";
import { OutboxDeadLetters, OutboxRelay } from "@nestjs/outbox";
import { eq, sql } from "drizzle-orm";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityModule, activityEvents } from "@/core/activity/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import { getProducerToken } from "@/core/queues/index.js";
import { ClientsModule } from "@/modules/clients/clients.module.js";
import { type ClientRow, clients } from "@/modules/clients/clients.tables.js";
import { FilesService } from "@/modules/files/files.service.js";
import { proposalAccepted } from "@/modules/proposals/proposals.events.js";
import { ProposalsModule } from "@/modules/proposals/proposals.module.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { type UserRow, users } from "@/modules/users/users.tables.js";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertProposal, insertSentProposal } from "../../../../test/factories/proposals.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { ContractMailService } from "../contract-mail.service.js";
import { ContractsHandlers } from "../contracts.handlers.js";
import { contractsQueue, type ContractsQueue } from "../contracts.queue.js";
import { ContractsRepository } from "../contracts.repository.js";
import { ContractsService } from "../contracts.service.js";
import { contracts } from "../contracts.tables.js";
import { problemsOf } from "../domain/contract-sendability.js";
import { scopeFromProposal } from "../domain/scope-from-proposal.js";

@Module({
  imports: [ClientsModule, ProposalsModule, UsersModule],
  providers: [
    ContractsRepository,
    ContractsService,
    ContractsHandlers,
    { provide: FilesService, useValue: {} },
    { provide: ContractMailService, useValue: {} },
    {
      provide: getProducerToken(contractsQueue),
      useValue: new FakeQueueProducer<ContractsQueue>().asProducer(),
    },
  ],
})
class TestContractsWorkerModule {}

// TRD §9 rows 8–10
describe("contracts.draft-from-proposal", () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let relay: OutboxRelay;
  let deadLetters: OutboxDeadLetters;
  let events: DomainEvents;
  let service: ContractsService;
  let handlers: ContractsHandlers;
  let owner: UserRow;
  let client: ClientRow;

  beforeAll(async () => {
    db = connectTestDatabase();
    ({ app } = await createAuthTestApp(db, {
      imports: [
        NumberingModule,
        ActivityModule,
        OutboxCoreModule.forRoot("api"),
        TestContractsWorkerModule,
      ],
    }));
    relay = app.get(OutboxRelay);
    deadLetters = app.get(OutboxDeadLetters);
    events = app.get(DomainEvents, { strict: false });
    service = app.get(ContractsService, { strict: false });
    handlers = app.get(ContractsHandlers, { strict: false });
  });

  afterAll(async () => {
    await app.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    owner = await insertVerifiedUser(db);
    client = await insertClient(db, owner.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const insertAccepted = (ownerId = owner.id, clientId = client.id) =>
    insertSentProposal(db, ownerId, clientId, {
      status: "accepted",
      acceptedAt: new Date("2026-12-15T10:00:00.000Z"),
      acceptedByName: "Ada Obi",
    });

  const accept = (proposalId: string, ownerId = owner.id) =>
    db.transaction((tx) =>
      events.add(tx, proposalAccepted, {
        key: proposalId,
        payload: { proposalId, ownerId, revision: 1 },
      }),
    );

  const contractsOf = (proposalId: string) =>
    db.select().from(contracts).where(eq(contracts.proposalId, proposalId));

  const outboxMessages = async (topic: string) => {
    const { rows } = await db.execute<{ topic: string; key: string; payload: unknown }>(
      sql`select topic, key, payload from nest_outbox.messages where topic = ${topic} order by seq`,
    );
    return rows;
  };

  const sequenceOf = (number: string) => Number(number.replace(/\D/g, ""));

  const createManual = () =>
    service.create(owner.id, {
      clientId: client.id,
      title: "Retainer",
      scope: "",
      terms: "",
      currency: "USD",
      taxRateBps: 0,
      schedule: { billingType: "fixed", totalAmount: 0, milestones: [] },
    });

  it("drafts one contract from the accepted proposal when the relay delivers the event", async () => {
    const { proposal, lines, milestones } = await insertAccepted();
    await accept(proposal.id);

    expect(await relay.runOnce()).toMatchObject({ published: 1, deadLettered: 0 });

    const drafted = await contractsOf(proposal.id);
    expect(drafted).toHaveLength(1);
    const contract = drafted[0]!;
    expect(contract).toMatchObject({
      ownerId: owner.id,
      proposalId: proposal.id,
      clientId: client.id,
      status: "draft",
      revision: 0,
      title: proposal.title,
      scope: scopeFromProposal({
        summary: proposal.summary,
        lineItems: lines,
        discount: proposal.discount,
        agreedAmount: 190000,
        currency: "USD",
      }),
      terms: proposal.terms,
      currency: proposal.currency,
      billingType: proposal.billingType,
      totalAmount: 190000,
      taxRateBps: proposal.taxRateBps,
      milestoneSchedule: milestones.map(
        ({ position, title, description, amount, dueOn, invoiceTrigger }) => ({
          position,
          title,
          description,
          amount,
          dueOn,
          invoiceTrigger,
        }),
      ),
    });
    expect(contract.scope).toContain(proposal.summary);
    expect(contract.scope).toContain("Discovery workshop");
    expect(
      problemsOf({
        scope: contract.scope,
        billingType: contract.billingType,
        totalAmount: contract.totalAmount,
        milestones: contract.milestoneSchedule,
      }),
    ).toEqual([]);
  });

  it("records contract.drafted by the system and writes one contract.drafted event on commit", async () => {
    const { proposal } = await insertAccepted();

    const contract = await service.draftFromProposal(owner.id, proposal.id);

    expect(
      await db.select().from(activityEvents).where(eq(activityEvents.subjectId, contract.id)),
    ).toEqual([
      expect.objectContaining({ action: "contract.drafted", actor: "system", ownerId: owner.id }),
    ]);
    expect(await outboxMessages("contract.drafted")).toEqual([
      {
        topic: "contract.drafted",
        key: contract.id,
        payload: { contractId: contract.id, ownerId: owner.id, revision: 0 },
      },
    ]);
  });

  it("writes nothing and burns no number when the transaction rolls back after the event", async () => {
    const { proposal } = await insertAccepted();
    const add = events.add.bind(events);
    vi.spyOn(events, "add").mockImplementationOnce(async (...args) => {
      await add(...args);
      throw new Error("Failure after the event was added");
    });

    await expect(service.draftFromProposal(owner.id, proposal.id)).rejects.toThrow(
      "Failure after the event was added",
    );

    expect(await contractsOf(proposal.id)).toEqual([]);
    expect(await outboxMessages("contract.drafted")).toEqual([]);
    expect(await db.select().from(activityEvents)).toEqual([]);
    const drafted = await service.draftFromProposal(owner.id, proposal.id);
    expect(sequenceOf(drafted.number)).toBe(1);
  });

  // §9 row 8
  describe("idempotency", () => {
    it("keeps one contract when the event is redelivered", async () => {
      const { proposal } = await insertAccepted();
      await accept(proposal.id);
      await accept(proposal.id);

      expect(await relay.runOnce()).toMatchObject({ published: 2, deadLettered: 0 });
      await handlers.onProposalAccepted({
        proposalId: proposal.id,
        ownerId: owner.id,
        revision: 1,
      });

      expect(await contractsOf(proposal.id)).toHaveLength(1);
      expect(await outboxMessages("contract.drafted")).toHaveLength(1);
    });

    it("keeps one contract under two concurrent deliveries, with no numbering gap", async () => {
      const { proposal } = await insertAccepted();
      const raw = { proposalId: proposal.id, ownerId: owner.id, revision: 1 };

      await Promise.all([handlers.onProposalAccepted(raw), handlers.onProposalAccepted(raw)]);

      const drafted = await contractsOf(proposal.id);
      expect(drafted).toHaveLength(1);
      expect(await outboxMessages("contract.drafted")).toHaveLength(1);
      expect(
        await db.select().from(activityEvents).where(eq(activityEvents.subjectId, drafted[0]!.id)),
      ).toHaveLength(1);

      const manual = await createManual();
      expect(sequenceOf(manual.contract.number)).toBe(sequenceOf(drafted[0]!.number) + 1);
    });

    it("returns the same contract from two concurrent service calls", async () => {
      const { proposal } = await insertAccepted();

      const [first, second] = await Promise.all([
        service.draftFromProposal(owner.id, proposal.id),
        service.draftFromProposal(owner.id, proposal.id),
      ]);

      expect(first.id).toBe(second.id);
    });
  });

  // §9 row 9
  describe("permanent failures", () => {
    beforeEach(() => {
      vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    });

    it.each(["sent", "declined"] as const)(
      "dead-letters the event for a %s proposal without retrying",
      async (status) => {
        const { proposal } = await insertSentProposal(db, owner.id, client.id, {
          status,
          declinedAt: status === "declined" ? new Date() : null,
        });
        await accept(proposal.id);

        expect(await relay.runOnce()).toMatchObject({ deadLettered: 1, retried: 0 });

        expect(await deadLetters.list()).toEqual([
          expect.objectContaining({ topic: proposalAccepted.name, key: proposal.id }),
        ]);
        expect(await contractsOf(proposal.id)).toEqual([]);
      },
    );

    it("dead-letters the event for a draft proposal", async () => {
      const { proposal } = await insertProposal(db, owner.id, client.id);
      await accept(proposal.id);

      expect(await relay.runOnce()).toMatchObject({ deadLettered: 1, retried: 0 });
      expect(await contractsOf(proposal.id)).toEqual([]);
    });

    it("dead-letters the event when the owner was deleted", async () => {
      const { proposal } = await insertAccepted();
      await accept(proposal.id);
      await db.delete(users).where(eq(users.id, owner.id));

      expect(await relay.runOnce()).toMatchObject({ deadLettered: 1, retried: 0 });
      expect(await db.select().from(contracts)).toEqual([]);
    });

    it("dead-letters the event for another owner's proposal", async () => {
      const other = await insertVerifiedUser(db);
      const { proposal } = await insertAccepted();
      await accept(proposal.id, other.id);

      expect(await relay.runOnce()).toMatchObject({ deadLettered: 1, retried: 0 });
      expect(await db.select().from(contracts)).toEqual([]);
    });
  });

  it("keeps the message for a retry when the failure isn't permanent", async () => {
    const { proposal } = await insertAccepted();
    await accept(proposal.id);
    vi.spyOn(service, "draftFromProposal").mockRejectedValueOnce(new Error("Connection reset"));
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

    expect(await relay.runOnce()).toMatchObject({ published: 0, retried: 1, deadLettered: 0 });
    expect(await contractsOf(proposal.id)).toEqual([]);
  });

  // §9 row 10
  it("still drafts when the client was archived after acceptance", async () => {
    const { proposal } = await insertAccepted();
    await db
      .update(clients)
      .set({ status: "archived", archivedAt: new Date() })
      .where(eq(clients.id, client.id));
    await accept(proposal.id);

    expect(await relay.runOnce()).toMatchObject({ published: 1, deadLettered: 0 });
    expect(await contractsOf(proposal.id)).toEqual([
      expect.objectContaining({ clientId: client.id, status: "draft" }),
    ]);
  });
});
