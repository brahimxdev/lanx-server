import { randomUUID } from "node:crypto";
import { type INestApplication, Logger, Module } from "@nestjs/common";
import { OutboxDeadLetters, OutboxRelay } from "@nestjs/outbox";
import { asc, eq, sql } from "drizzle-orm";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityModule, ActivityRecorder, activityEvents } from "@/core/activity/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import { getProducerToken } from "@/core/queues/index.js";
import { ClientsModule } from "@/modules/clients/clients.module.js";
import { type ClientRow, clients } from "@/modules/clients/clients.tables.js";
import { ContractMailService } from "@/modules/contracts/contract-mail.service.js";
import { contractSigned } from "@/modules/contracts/contracts.events.js";
import { ContractsHandlers } from "@/modules/contracts/contracts.handlers.js";
import { contractsQueue, type ContractsQueue } from "@/modules/contracts/contracts.queue.js";
import { ContractsRepository } from "@/modules/contracts/contracts.repository.js";
import { ContractsService } from "@/modules/contracts/contracts.service.js";
import { FilesService } from "@/modules/files/files.service.js";
import { ProposalsModule } from "@/modules/proposals/proposals.module.js";
import { UsersModule } from "@/modules/users/users.module.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  buildScheduleItems,
  insertContract,
  insertSentContract,
  insertSignedContract,
} from "../../../../test/factories/contracts.js";
import { insertSentProposal } from "../../../../test/factories/proposals.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { ProjectsHandlers } from "../projects.handlers.js";
import { ProjectsRepository } from "../projects.repository.js";
import { ProjectsService } from "../projects.service.js";
import { milestones, projects } from "../projects.tables.js";

const contractsProducer = new FakeQueueProducer<ContractsQueue>();

@Module({
  imports: [ClientsModule, ProposalsModule, UsersModule],
  providers: [
    ContractsRepository,
    ContractsService,
    ContractsHandlers,
    ProjectsRepository,
    ProjectsService,
    ProjectsHandlers,
    { provide: FilesService, useValue: {} },
    { provide: ContractMailService, useValue: {} },
    { provide: getProducerToken(contractsQueue), useValue: contractsProducer.asProducer() },
  ],
})
class TestProjectsWorkerModule {}

// TRD §9 rows 5–7, 23
describe("projects.create-from-contract", () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let relay: OutboxRelay;
  let deadLetters: OutboxDeadLetters;
  let events: DomainEvents;
  let service: ProjectsService;
  let contractsService: ContractsService;
  let handlers: ProjectsHandlers;
  let owner: UserRow;
  let client: ClientRow;

  beforeAll(async () => {
    db = connectTestDatabase();
    ({ app } = await createAuthTestApp(db, {
      imports: [
        NumberingModule,
        ActivityModule,
        OutboxCoreModule.forRoot("api"),
        TestProjectsWorkerModule,
      ],
    }));
    relay = app.get(OutboxRelay);
    deadLetters = app.get(OutboxDeadLetters);
    events = app.get(DomainEvents, { strict: false });
    service = app.get(ProjectsService, { strict: false });
    contractsService = app.get(ContractsService, { strict: false });
    handlers = app.get(ProjectsHandlers, { strict: false });
  });

  afterAll(async () => {
    await app.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    contractsProducer.jobs.clear();
    owner = await insertVerifiedUser(db);
    client = await insertClient(db, owner.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const emitSigned = (contractId: string, ownerId = owner.id) =>
    db.transaction((tx) =>
      events.add(tx, contractSigned, {
        key: contractId,
        payload: { contractId, ownerId, revision: 1 },
      }),
    );

  const projectsOf = (contractId: string) =>
    db.select().from(projects).where(eq(projects.contractId, contractId));

  const milestonesOf = (projectId: string) =>
    db
      .select()
      .from(milestones)
      .where(eq(milestones.projectId, projectId))
      .orderBy(asc(milestones.position));

  const expectNothingStored = async () => {
    expect(await db.select().from(projects)).toEqual([]);
    expect(await db.select().from(milestones)).toEqual([]);
    expect(await db.select().from(activityEvents)).toEqual([]);
  };

  it("creates one active project when the client signs and the relay runs", async () => {
    const { contract, token } = await insertSentContract(db, owner.id, client.id);
    await contractsService.signPublic(
      token,
      { name: "Chidi Client", agree: true, contentHash: contract.contentHash! },
      { ip: "198.51.100.4", userAgent: "Mozilla/5.0 Client" },
    );

    expect(await relay.runOnce()).toMatchObject({ published: 1, deadLettered: 0 });

    const created = await projectsOf(contract.id);
    expect(created).toEqual([
      expect.objectContaining({
        ownerId: owner.id,
        clientId: client.id,
        contractId: contract.id,
        title: contract.title,
        description: null,
        currency: contract.currency,
        billingType: "milestone",
        totalAmount: 190000,
        taxRateBps: 750,
        status: "active",
        completedAt: null,
        archivedAt: null,
      }),
    ]);
    expect(await milestonesOf(created[0]!.id)).toEqual(
      buildScheduleItems().map((item) =>
        expect.objectContaining({
          ...item,
          ownerId: owner.id,
          status: "pending",
          completedAt: null,
        }),
      ),
    );
  });

  it("creates one milestone for a fixed-price contract drafted from a proposal", async () => {
    const { proposal } = await insertSentProposal(db, owner.id, client.id, {
      status: "accepted",
      acceptedAt: new Date(),
      acceptedByName: "Ada Obi",
    });
    const item = { ...buildScheduleItems()[1]!, position: 0, amount: 50000 };
    const { contract } = await insertSignedContract(db, owner.id, client.id, {
      proposalId: proposal.id,
      billingType: "fixed",
      totalAmount: 50000,
      milestoneSchedule: [item],
    });
    await emitSigned(contract.id);

    await relay.runOnce();

    const [project] = await projectsOf(contract.id);
    expect(project).toMatchObject({ billingType: "fixed", totalAmount: 50000 });
    expect(await milestonesOf(project!.id)).toEqual([
      expect.objectContaining({ ...item, status: "pending" }),
    ]);
  });

  it("records project.created_from_contract by the system and emits no outbox event", async () => {
    const { contract } = await insertSignedContract(db, owner.id, client.id);

    const project = await service.createFromContract(owner.id, contract.id);

    expect(
      await db.select().from(activityEvents).where(eq(activityEvents.subjectId, project.id)),
    ).toEqual([
      expect.objectContaining({
        action: "project.created_from_contract",
        actor: "system",
        subjectType: "project",
        ownerId: owner.id,
      }),
    ]);
    const { rows } = await db.execute<{ topic: string }>(
      sql`select topic from nest_outbox.messages`,
    );
    expect(rows).toEqual([]);
  });

  // §9 row 5
  describe("idempotency", () => {
    it("keeps one project when the event is redelivered", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      await emitSigned(contract.id);
      await emitSigned(contract.id);

      expect(await relay.runOnce()).toMatchObject({ published: 2, deadLettered: 0 });
      await handlers.onContractSigned({ contractId: contract.id, ownerId: owner.id, revision: 1 });

      expect(await projectsOf(contract.id)).toHaveLength(1);
      expect(await db.select().from(milestones)).toHaveLength(2);
      expect(await db.select().from(activityEvents)).toHaveLength(1);
    });

    it("keeps one project under two concurrent deliveries", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      const raw = { contractId: contract.id, ownerId: owner.id, revision: 1 };

      await Promise.all([handlers.onContractSigned(raw), handlers.onContractSigned(raw)]);

      expect(await projectsOf(contract.id)).toHaveLength(1);
      expect(await db.select().from(milestones)).toHaveLength(2);
      expect(await db.select().from(activityEvents)).toHaveLength(1);
    });

    it("returns the winner's project when another run commits after the existence check", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      const winner = await service.createFromContract(owner.id, contract.id);
      const repository = app.get(ProjectsRepository, { strict: false });
      vi.spyOn(repository, "findByContractIdForOwner").mockResolvedValueOnce(null);

      const loser = await service.createFromContract(owner.id, contract.id);

      expect(loser.id).toBe(winner.id);
      expect(await projectsOf(contract.id)).toHaveLength(1);
    });
  });

  // §9 row 6
  describe("permanent failures", () => {
    beforeEach(() => {
      vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    });

    const expectDeadLettered = async (contractId: string) => {
      expect(await relay.runOnce()).toMatchObject({ deadLettered: 1, retried: 0 });
      expect(await deadLetters.list()).toEqual([
        expect.objectContaining({ topic: contractSigned.name, key: contractId }),
      ]);
      await expectNothingStored();
    };

    it("dead-letters the event for a contract that is gone", async () => {
      const contractId = randomUUID();
      await emitSigned(contractId);

      await expectDeadLettered(contractId);
    });

    it("dead-letters the event for a draft contract", async () => {
      const contract = await insertContract(db, owner.id, client.id);
      await emitSigned(contract.id);

      await expectDeadLettered(contract.id);
    });

    it("dead-letters the event for a sent contract", async () => {
      const { contract } = await insertSentContract(db, owner.id, client.id);
      await emitSigned(contract.id);

      await expectDeadLettered(contract.id);
    });

    it("dead-letters the event for another owner's contract", async () => {
      const other = await insertVerifiedUser(db);
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      await emitSigned(contract.id, other.id);

      await expectDeadLettered(contract.id);
    });

    it("dead-letters the event when the schedule doesn't add up", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id, {
        totalAmount: 1,
      });
      await emitSigned(contract.id);

      await expectDeadLettered(contract.id);
    });
  });

  // §9 row 7
  it("still creates the project when the client was archived", async () => {
    const { contract } = await insertSignedContract(db, owner.id, client.id);
    await db
      .update(clients)
      .set({ status: "archived", archivedAt: new Date() })
      .where(eq(clients.id, client.id));
    await emitSigned(contract.id);

    expect(await relay.runOnce()).toMatchObject({ published: 1, deadLettered: 0 });
    expect(await projectsOf(contract.id)).toHaveLength(1);
  });

  describe("alongside contracts.render-signed-pdf", () => {
    it("enqueues the PDF once when the project is created", async () => {
      const enqueue = vi.spyOn(contractsProducer, "enqueue");
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      await emitSigned(contract.id);

      await relay.runOnce();

      expect(await projectsOf(contract.id)).toHaveLength(1);
      expect(enqueue).toHaveBeenCalledTimes(1);
    });

    it("enqueues the PDF once when the project handler gives up", async () => {
      vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      const enqueue = vi.spyOn(contractsProducer, "enqueue");
      const { contract } = await insertSignedContract(db, owner.id, client.id, {
        totalAmount: 1,
      });
      await emitSigned(contract.id);

      expect(await relay.runOnce()).toMatchObject({ deadLettered: 1 });

      expect(enqueue).toHaveBeenCalledTimes(1);
    });

    it("retries only the project after a passing failure, not the PDF", async () => {
      vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      const enqueue = vi.spyOn(contractsProducer, "enqueue");
      vi.spyOn(service, "createFromContract").mockRejectedValueOnce(new Error("Connection reset"));
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      await emitSigned(contract.id);

      expect(await relay.runOnce()).toMatchObject({ published: 0, retried: 1, deadLettered: 0 });
      expect(await projectsOf(contract.id)).toEqual([]);
      expect(enqueue).toHaveBeenCalledTimes(1);

      await vi.waitFor(async () => expect(await relay.runOnce()).toMatchObject({ published: 1 }), {
        timeout: 10_000,
        interval: 250,
      });
      expect(await projectsOf(contract.id)).toHaveLength(1);
      expect(enqueue).toHaveBeenCalledTimes(1);
    });
  });

  describe("rollback", () => {
    it("stores nothing when inserting the milestones fails", async () => {
      const [first, second] = buildScheduleItems();
      const { contract } = await insertSignedContract(db, owner.id, client.id, {
        milestoneSchedule: [first!, { ...second!, position: first!.position }],
      });

      await expect(service.createFromContract(owner.id, contract.id)).rejects.toThrow();

      await expectNothingStored();
    });

    it("stores nothing when the transaction fails after the activity row", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      const recorder = app.get(ActivityRecorder, { strict: false });
      const record = recorder.record.bind(recorder);
      vi.spyOn(recorder, "record").mockImplementationOnce(async (...args) => {
        await record(...args);
        throw new Error("Failure after the activity row was added");
      });

      await expect(service.createFromContract(owner.id, contract.id)).rejects.toThrow(
        "Failure after the activity row was added",
      );

      await expectNothingStored();
    });
  });
});
