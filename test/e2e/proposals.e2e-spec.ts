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
import { ProposalsHandlers } from "@/modules/proposals/proposals.handlers.js";
import { ProposalsRepository } from "@/modules/proposals/proposals.repository.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { users } from "@/modules/users/users.tables.js";
import { FakeQueueProducer } from "../fakes/queue-producer.js";
import { insertBusinessProfile, insertVerifiedUser } from "../factories/users.js";
import { authHeader, issueAccessToken } from "../helpers/auth.js";

const mail = new FakeQueueProducer<MailQueue>();

@Module({
  imports: [UsersModule],
  providers: [
    ProposalsRepository,
    ProposalsHandlers,
    { provide: getProducerToken(mailQueue), useValue: mail.asProducer() },
  ],
})
class ProposalConsumersModule {}

interface ActivityItem {
  action: string;
  actor: string;
}

// Needs a migrated DB_URL and Redis. Stop the Compose worker first: its relay polls the same outbox and would take the events.
describe("Proposals: create → send → accept (e2e)", () => {
  let app: INestApplication<App>;
  let db: Database;
  let relay: OutboxRelay;
  let ownerId: string | undefined;
  let token: string;

  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule, ProposalConsumersModule],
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
    if (ownerId) await db.delete(users).where(eq(users.id, ownerId));
    await app?.close();
  });

  it("lets a client accept a sent proposal and tells the owner", async () => {
    const client = await http()
      .post("/clients")
      .set(authHeader(token))
      .send({ companyName: "E2E Client Ltd", email: `client-${randomUUID()}@example.com` });
    expect(client.status).toBe(201);

    const created = await http()
      .post("/proposals")
      .set(authHeader(token))
      .send({
        clientId: client.body.id,
        title: "Website rebuild",
        currency: "USD",
        billingType: "milestone",
        lineItems: [
          { description: "Design", quantity: 1, unitAmount: 300000 },
          { description: "Build", quantity: 2, unitAmount: 100000 },
        ],
        milestones: [
          { title: "Kick-off", amount: 250000 },
          { title: "Launch", amount: 250000 },
        ],
      });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: "draft", total: 500000, problems: [] });
    const proposalId: string = created.body.id;

    const sent = await http()
      .post(`/proposals/${proposalId}/send`)
      .set(authHeader(token))
      .set("Idempotency-Key", randomUUID())
      .send();
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ status: "sent", revision: 1 });

    await relay.runOnce();
    const [sendJob] = mail.jobsNamed("send-proposal");
    if (!sendJob) throw new Error("No send-proposal job was enqueued");
    const { url } = sendJob.data as { url: string };
    expect(url).toBe(sent.body.publicUrl);
    const publicToken = new URL(url).pathname.split("/").at(-1);

    const viewed = await http().get(`/public/proposals/${publicToken}`);
    expect(viewed.status).toBe(200);
    expect(viewed.body).toMatchObject({ title: "Website rebuild", status: "sent", total: 500000 });
    expect(viewed.headers["cache-control"]).toContain("no-store");

    const accepted = await http()
      .post(`/public/proposals/${publicToken}/accept`)
      .send({ name: "Ada Obi", agree: true });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ status: "accepted" });

    await relay.runOnce();
    expect(mail.jobs.has(`send-proposal-accepted-${proposalId}`)).toBe(true);

    const ownerView = await http().get(`/proposals/${proposalId}`).set(authHeader(token));
    expect(ownerView.status).toBe(200);
    expect(ownerView.body).toMatchObject({ status: "accepted", acceptedByName: "Ada Obi" });

    const activity = await http().get(`/proposals/${proposalId}/activity`).set(authHeader(token));
    expect(activity.status).toBe(200);
    expect(
      (activity.body.data as ActivityItem[]).map(({ action, actor }) => [action, actor]),
    ).toEqual([
      ["proposal.accepted", "client"],
      ["proposal.viewed", "client"],
      ["proposal.sent", "owner"],
      ["proposal.created", "owner"],
    ]);
  });
});
