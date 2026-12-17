import { randomUUID } from "node:crypto";
import { type INestApplication, Module } from "@nestjs/common";
import { getDrizzleToken } from "@nestjs/drizzle";
import { OutboxRelay } from "@nestjs/outbox";
import { NodeAdapter } from "@nestjs/platform-node";
import { getDiskToken, InMemoryDisk } from "@nestjs/storage";
import { Test } from "@nestjs/testing";
import type { Job } from "bullmq";
import { eq } from "drizzle-orm";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "@/app.module.js";
import type { Database } from "@/core/database/database.types.js";
import { mailQueue, type MailQueue } from "@/core/mail/index.js";
import { PdfRenderer } from "@/core/pdf/index.js";
import type { CompletedJobs } from "@/core/queues/completed-jobs.js";
import { getProducerToken } from "@/core/queues/index.js";
import { DISKS } from "@/core/storage/index.js";
import { Clock } from "@/core/time/index.js";
import { ContractMailService } from "@/modules/contracts/contract-mail.service.js";
import { ContractPdfService } from "@/modules/contracts/contract-pdf.service.js";
import { ContractsHandlers } from "@/modules/contracts/contracts.handlers.js";
import { ContractsModule } from "@/modules/contracts/contracts.module.js";
import { ContractsProcessor } from "@/modules/contracts/contracts.processors.js";
import { contractsQueue, type ContractsQueue } from "@/modules/contracts/contracts.queue.js";
import { ContractsRepository } from "@/modules/contracts/contracts.repository.js";
import { contracts } from "@/modules/contracts/contracts.tables.js";
import { FilesRepository } from "@/modules/files/files.repository.js";
import { FilesModule } from "@/modules/files/files.module.js";
import { files } from "@/modules/files/files.tables.js";
import { SystemFilesService } from "@/modules/files/system-files.service.js";
import { ProposalsHandlers } from "@/modules/proposals/proposals.handlers.js";
import { ProposalsRepository } from "@/modules/proposals/proposals.repository.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { users } from "@/modules/users/users.tables.js";
import { FAKE_PDF, FakePdfRenderer } from "../fakes/pdf-renderer.js";
import { FakeQueueProducer } from "../fakes/queue-producer.js";
import { insertBusinessProfile, insertVerifiedUser } from "../factories/users.js";
import { authHeader, issueAccessToken } from "../helpers/auth.js";

const SIGNED_URL_BASE = "https://storage.example.test/signed";
const mail = new FakeQueueProducer<MailQueue>();
const contractJobs = new FakeQueueProducer<ContractsQueue>();
const renderer = new FakePdfRenderer();
const privateDisk = new InMemoryDisk({
  signedUrls: { baseUrl: SIGNED_URL_BASE, keys: ["k".repeat(32)] },
});

@Module({
  imports: [UsersModule, ContractsModule, FilesModule],
  providers: [
    ProposalsRepository,
    ProposalsHandlers,
    ContractsRepository,
    ContractsHandlers,
    ContractMailService,
    ContractPdfService,
    FilesRepository,
    {
      provide: SystemFilesService,
      inject: [getDrizzleToken(), FilesRepository, Clock],
      useFactory: (database: Database, filesRepository: FilesRepository, clock: Clock) =>
        new SystemFilesService(database, filesRepository, privateDisk, new InMemoryDisk(), clock),
    },
    { provide: PdfRenderer, useValue: renderer },
    { provide: getProducerToken(mailQueue), useValue: mail.asProducer() },
    { provide: getProducerToken(contractsQueue), useValue: contractJobs.asProducer() },
  ],
})
class ContractConsumersModule {}

interface MailJobData {
  url: string;
  to: string;
  recipient?: string;
  attachments?: { fileId: string; fileName: string }[];
}

// Needs a migrated DB_URL and Redis. Stop the Compose worker first: its relay polls the same outbox and would take the events.
describe("Contracts: proposal accepted → contract signed → signed PDF (e2e)", () => {
  let app: INestApplication<App>;
  let db: Database;
  let relay: OutboxRelay;
  let processor: ContractsProcessor;
  let ownerId: string | undefined;
  let token: string;

  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule, ContractConsumersModule],
    })
      .overrideProvider(getDiskToken(DISKS.private))
      .useValue(privateDisk)
      .compile();
    app = moduleRef.createNestApplication(new NodeAdapter());
    await app.init();

    db = app.get<Database>(getDrizzleToken());
    relay = app.get(OutboxRelay);
    processor = new ContractsProcessor(app.get(ContractPdfService));
    const completedJobs = { has: () => Promise.resolve(false), mark: () => Promise.resolve() };
    Object.assign(processor, { completedJobs: completedJobs as unknown as CompletedJobs });

    const owner = await insertVerifiedUser(db, { timezone: "Africa/Lagos" });
    ownerId = owner.id;
    await insertBusinessProfile(db, owner.id, { businessName: "E2E Studio" });
    token = await issueAccessToken(app, owner.id);
  });

  afterAll(async () => {
    if (ownerId) {
      await db.delete(contracts).where(eq(contracts.ownerId, ownerId));
      await db.delete(files).where(eq(files.ownerId, ownerId));
      await db.delete(users).where(eq(users.id, ownerId));
    }
    await app?.close();
  });

  it("drafts a contract from an accepted proposal, has both parties sign it and sends the signed PDF", async () => {
    const clientEmail = `client-${randomUUID()}@example.com`;
    const client = await http()
      .post("/clients")
      .set(authHeader(token))
      .send({ companyName: "E2E Client Ltd", email: clientEmail });
    expect(client.status).toBe(201);

    const proposal = await http()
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
    expect(proposal.status).toBe(201);
    const proposalId: string = proposal.body.id;

    const proposalSent = await http()
      .post(`/proposals/${proposalId}/send`)
      .set(authHeader(token))
      .set("Idempotency-Key", randomUUID())
      .send();
    expect(proposalSent.status).toBe(200);
    const proposalToken = new URL(proposalSent.body.publicUrl as string).pathname.split("/").at(-1);

    const accepted = await http()
      .post(`/public/proposals/${proposalToken}/accept`)
      .send({ name: "Ada Obi", agree: true });
    expect(accepted.status).toBe(200);

    await relay.runOnce();
    const drafted = await http()
      .get("/contracts")
      .query({ proposalId })
      .set(authHeader(token));
    expect(drafted.status).toBe(200);
    expect(drafted.body.data).toHaveLength(1);
    expect(drafted.body.data[0]).toMatchObject({
      status: "draft",
      proposalId,
      totalAmount: 500000,
      currency: "USD",
    });
    const contractId: string = drafted.body.data[0].id;

    const sent = await http()
      .post(`/contracts/${contractId}/send`)
      .set(authHeader(token))
      .set("Idempotency-Key", randomUUID())
      .send({ name: "Sam Owner", agree: true });
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ status: "sent", revision: 1 });

    await relay.runOnce();
    const [sendJob] = mail.jobsNamed("send-contract");
    if (!sendJob) throw new Error("No send-contract job was enqueued");
    const { url, to } = sendJob.data as MailJobData;
    expect(to).toBe(clientEmail);
    const publicToken = new URL(url).pathname.split("/").at(-1);

    const viewed = await http().get(`/public/contracts/${publicToken}`);
    expect(viewed.status).toBe(200);
    expect(viewed.body).toMatchObject({
      status: "sent",
      title: "Website rebuild",
      schedule: { billingType: "milestone", totalAmount: 500000 },
      signatures: [{ party: "owner", name: "Sam Owner" }],
      pdfReady: false,
    });
    expect(viewed.headers["cache-control"]).toContain("no-store");

    const signed = await http()
      .post(`/public/contracts/${publicToken}/sign`)
      .send({ name: "Ada Obi", agree: true, contentHash: viewed.body.contentHash });
    expect(signed.status).toBe(200);
    expect(signed.body).toMatchObject({ status: "signed" });

    await relay.runOnce();
    const renderJob = contractJobs.jobs.get(`render-signed-pdf-${contractId}`);
    if (!renderJob) throw new Error("No render-signed-pdf job was enqueued");
    await processor.process({
      id: `render-signed-pdf-${contractId}`,
      name: renderJob.name,
      data: renderJob.data,
      opts: { attempts: 5 },
      attemptsMade: 0,
    } as unknown as Job);
    expect(renderer.rendered).toHaveLength(1);

    const ownerView = await http().get(`/contracts/${contractId}`).set(authHeader(token));
    expect(ownerView.status).toBe(200);
    expect(ownerView.body).toMatchObject({ status: "signed" });
    const pdfFileId: string = ownerView.body.signedPdfFileId;
    expect(pdfFileId).toEqual(expect.any(String));

    const signedMails = mail.jobsNamed("send-contract-signed").map((j) => j.data as MailJobData);
    expect(signedMails.map((m) => m.recipient)).toEqual(expect.arrayContaining(["client", "owner"]));
    expect(signedMails).toHaveLength(2);
    for (const m of signedMails) {
      expect(m.attachments).toEqual([{ fileId: pdfFileId, fileName: expect.any(String) }]);
    }

    const [pdf] = await db.select().from(files).where(eq(files.id, pdfFileId));
    expect(pdf).toMatchObject({ purpose: "contract_pdf", status: "ready" });
    if (!pdf?.storageKey) throw new Error("Signed PDF has no storage key");
    expect(await privateDisk.exists(pdf.storageKey)).toBe(true);
    expect(pdf.sizeBytes).toBe(FAKE_PDF.length);

    const download = await http().post(`/public/contracts/${publicToken}/download-url`).send();
    expect(download.status).toBe(200);
    expect(download.body.url).toEqual(expect.stringContaining(SIGNED_URL_BASE));
  });
});
