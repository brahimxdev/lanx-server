import { randomUUID } from "node:crypto";
import { type INestApplication, Module } from "@nestjs/common";
import { getDrizzleToken } from "@nestjs/drizzle";
import { OutboxRelay } from "@nestjs/outbox";
import { NodeAdapter } from "@nestjs/platform-node";
import { Test } from "@nestjs/testing";
import { eq } from "drizzle-orm";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "@/app.module.js";
import type { Database } from "@/core/database/database.types.js";
import { mailQueue, type MailQueue } from "@/core/mail/index.js";
import { getProducerToken } from "@/core/queues/index.js";
import { ContractMailService } from "@/modules/contracts/contract-mail.service.js";
import { ContractsHandlers } from "@/modules/contracts/contracts.handlers.js";
import { ContractsModule } from "@/modules/contracts/contracts.module.js";
import { contractsQueue, type ContractsQueue } from "@/modules/contracts/contracts.queue.js";
import { ContractsRepository } from "@/modules/contracts/contracts.repository.js";
import { contracts } from "@/modules/contracts/contracts.tables.js";
import { ProjectsHandlers } from "@/modules/projects/projects.handlers.js";
import { ProjectsModule } from "@/modules/projects/projects.module.js";
import type {
  ActivityListResponse,
  ListProjectsResponse,
  ProjectResponse,
} from "@/modules/projects/projects.schemas.js";
import { projects } from "@/modules/projects/projects.tables.js";
import { ProposalsHandlers } from "@/modules/proposals/proposals.handlers.js";
import { ProposalsRepository } from "@/modules/proposals/proposals.repository.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { users } from "@/modules/users/users.tables.js";
import { FakeQueueProducer } from "../fakes/queue-producer.js";
import { insertBusinessProfile, insertVerifiedUser } from "../factories/users.js";
import { authHeader, issueAccessToken } from "../helpers/auth.js";

const mail = new FakeQueueProducer<MailQueue>();
const contractJobs = new FakeQueueProducer<ContractsQueue>();

@Module({
  imports: [UsersModule, ContractsModule, ProjectsModule],
  providers: [
    ProposalsRepository,
    ProposalsHandlers,
    ContractsRepository,
    ContractsHandlers,
    ContractMailService,
    ProjectsHandlers,
    { provide: getProducerToken(mailQueue), useValue: mail.asProducer() },
    { provide: getProducerToken(contractsQueue), useValue: contractJobs.asProducer() },
  ],
})
class ProjectConsumersModule {}

const tokenOf = (publicUrl: string) => new URL(publicUrl).pathname.split("/").at(-1);

// Needs a migrated DB_URL and Redis. Stop the Compose worker first: its relay polls the same outbox and would take the events.
describe("Projects: contract signed → project created → completed (e2e)", () => {
  let app: INestApplication<App>;
  let db: Database;
  let relay: OutboxRelay;
  let ownerId: string | undefined;
  let token: string;

  const http = () => request(app.getHttpServer());

  const ownerGet = async <T>(path: string, query: Record<string, string> = {}): Promise<T> => {
    const res = await http().get(path).query(query).set(authHeader(token));
    expect(res.status, `GET ${path}`).toBe(200);
    return res.body as T;
  };

  const ownerPost = (path: string, body?: object) =>
    http().post(path).set(authHeader(token)).set("Idempotency-Key", randomUUID()).send(body);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule, ProjectConsumersModule],
    }).compile();
    app = moduleRef.createNestApplication(new NodeAdapter());
    await app.init();

    db = app.get<Database>(getDrizzleToken());
    relay = app.get(OutboxRelay);

    const owner = await insertVerifiedUser(db, { timezone: "Africa/Lagos" });
    ownerId = owner.id;
    await insertBusinessProfile(db, owner.id, { businessName: "E2E Studio" });
    token = await issueAccessToken(app, owner.id);
  });

  afterAll(async () => {
    if (ownerId) {
      await db.delete(projects).where(eq(projects.ownerId, ownerId));
      await db.delete(contracts).where(eq(contracts.ownerId, ownerId));
      await db.delete(users).where(eq(users.id, ownerId));
    }
    await app?.close();
  });

  it("creates the project from the signed contract and completes it milestone by milestone", async () => {
    const client = await ownerPost("/clients", {
      companyName: "E2E Client Ltd",
      email: `client-${randomUUID()}@example.com`,
    });
    expect(client.status).toBe(201);

    const proposal = await ownerPost("/proposals", {
      clientId: client.body.id,
      title: "Website rebuild",
      currency: "USD",
      billingType: "milestone",
      lineItems: [
        { description: "Design", quantity: 1, unitAmount: 300000 },
        { description: "Build", quantity: 2, unitAmount: 100000 },
      ],
      milestones: [
        { title: "Kick-off", amount: 200000 },
        { title: "Launch", amount: 300000 },
      ],
    });
    expect(proposal.status).toBe(201);
    const proposalId: string = proposal.body.id;

    const proposalSent = await ownerPost(`/proposals/${proposalId}/send`);
    expect(proposalSent.status).toBe(200);
    const accepted = await http()
      .post(`/public/proposals/${tokenOf(proposalSent.body.publicUrl)}/accept`)
      .send({ name: "Ada Obi", agree: true });
    expect(accepted.status).toBe(200);

    await relay.runOnce();
    const drafted = await ownerGet<{ data: { id: string }[] }>("/contracts", { proposalId });
    expect(drafted.data).toHaveLength(1);
    const contractId = drafted.data[0]?.id ?? "";

    const contractSent = await ownerPost(`/contracts/${contractId}/send`, {
      name: "Sam Owner",
      agree: true,
    });
    expect(contractSent.status).toBe(200);
    await relay.runOnce();
    const signed = await http()
      .post(`/public/contracts/${tokenOf(contractSent.body.publicUrl)}/sign`)
      .send({ name: "Ada Obi", agree: true, contentHash: contractSent.body.contentHash });
    expect(signed.status).toBe(200);
    expect(signed.body).toMatchObject({ status: "signed" });
    expect((await ownerGet<ListProjectsResponse>("/projects", { contractId })).data).toEqual([]);

    await relay.runOnce();
    const created = await ownerGet<ListProjectsResponse>("/projects", { contractId });
    expect(created.data).toHaveLength(1);
    expect(created.data[0]).toMatchObject({
      status: "active",
      contractId,
      clientId: client.body.id,
      clientName: "E2E Client Ltd",
      title: "Website rebuild",
      totalAmount: 500000,
      currency: "USD",
      progress: { completedMilestones: 0, totalMilestones: 2, completedAmount: 0 },
    });
    const projectId = created.data[0]?.id ?? "";

    const project = await ownerGet<ProjectResponse>(`/projects/${projectId}`);
    expect(project.schedule).toMatchObject({
      billingType: "milestone",
      totalAmount: 500000,
      milestones: [
        { position: 0, title: "Kick-off", amount: 200000, status: "pending" },
        { position: 1, title: "Launch", amount: 300000, status: "pending" },
      ],
    });

    const early = await ownerPost(`/projects/${projectId}/complete`);
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({ errorCode: "PROJECT_MILESTONES_INCOMPLETE" });

    for (const { id } of project.schedule.milestones) {
      const milestone = await ownerPost(`/milestones/${id}/complete`);
      expect(milestone.status).toBe(200);
      expect(milestone.body).toMatchObject({ id, projectId, status: "completed" });
    }

    const completed = await ownerPost(`/projects/${projectId}/complete`);
    expect(completed.status).toBe(200);
    expect(completed.body).toMatchObject({
      status: "completed",
      completedAt: expect.any(String),
      progress: { completedMilestones: 2, totalMilestones: 2, completedAmount: 500000 },
    });

    const timeline = await ownerGet<ActivityListResponse>(`/projects/${projectId}/activity`);
    expect(timeline.data.map(({ action, actor }) => [action, actor])).toEqual([
      ["project.completed", "owner"],
      ["milestone.completed", "owner"],
      ["milestone.completed", "owner"],
      ["project.created_from_contract", "system"],
    ]);
    expect(timeline.data.map(({ data }) => data.position)).toEqual([undefined, 1, 0, undefined]);
  });
});
