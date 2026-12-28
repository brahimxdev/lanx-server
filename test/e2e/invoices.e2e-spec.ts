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
import { ClientsModule } from "@/modules/clients/clients.module.js";
import { ContractMailService } from "@/modules/contracts/contract-mail.service.js";
import { ContractsHandlers } from "@/modules/contracts/contracts.handlers.js";
import { ContractsModule } from "@/modules/contracts/contracts.module.js";
import { contractsQueue, type ContractsQueue } from "@/modules/contracts/contracts.queue.js";
import { ContractsRepository } from "@/modules/contracts/contracts.repository.js";
import { contracts } from "@/modules/contracts/contracts.tables.js";
import { FilesModule } from "@/modules/files/files.module.js";
import { FilesRepository } from "@/modules/files/files.repository.js";
import { files } from "@/modules/files/files.tables.js";
import { SystemFilesService } from "@/modules/files/system-files.service.js";
import { InvoiceMailService } from "@/modules/invoices/invoice-mail.service.js";
import { InvoicePdfService } from "@/modules/invoices/invoice-pdf.service.js";
import { InvoicesHandlers } from "@/modules/invoices/invoices.handlers.js";
import { InvoicesModule } from "@/modules/invoices/invoices.module.js";
import { InvoicingProcessor } from "@/modules/invoices/invoices.processors.js";
import { invoicingQueue, type InvoicingQueue } from "@/modules/invoices/invoices.queue.js";
import { InvoicesRepository } from "@/modules/invoices/invoices.repository.js";
import type {
  ActivityListResponse,
  InvoiceResponse,
  ListInvoicesResponse,
} from "@/modules/invoices/invoices.schemas.js";
import { invoices } from "@/modules/invoices/invoices.tables.js";
import { payments } from "@/modules/payments/payments.tables.js";
import { ProjectsHandlers } from "@/modules/projects/projects.handlers.js";
import { ProjectsModule } from "@/modules/projects/projects.module.js";
import type { ListProjectsResponse, ProjectResponse } from "@/modules/projects/projects.schemas.js";
import { milestones, projects } from "@/modules/projects/projects.tables.js";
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
const invoicingJobs = new FakeQueueProducer<InvoicingQueue>();
const renderer = new FakePdfRenderer();
const privateDisk = new InMemoryDisk({
  signedUrls: { baseUrl: SIGNED_URL_BASE, keys: ["k".repeat(32)] },
});

@Module({
  imports: [
    UsersModule,
    ClientsModule,
    ContractsModule,
    ProjectsModule,
    InvoicesModule,
    FilesModule,
  ],
  providers: [
    ProposalsRepository,
    ProposalsHandlers,
    ContractsRepository,
    ContractsHandlers,
    ContractMailService,
    ProjectsHandlers,
    InvoicesRepository,
    InvoicesHandlers,
    InvoiceMailService,
    InvoicePdfService,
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
    { provide: getProducerToken(invoicingQueue), useValue: invoicingJobs.asProducer() },
  ],
})
class InvoiceConsumersModule {}

const tokenOf = (publicUrl: string) => new URL(publicUrl).pathname.split("/").at(-1);

// Needs a migrated DB_URL and Redis. Stop the Compose worker first: its relay polls the same outbox and would take the events.
describe("Invoices: milestone completed → invoice sent → paid by hand (e2e)", () => {
  let app: INestApplication<App>;
  let db: Database;
  let relay: OutboxRelay;
  let processor: InvoicingProcessor;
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
      imports: [AppModule, InvoiceConsumersModule],
    })
      .overrideProvider(getDiskToken(DISKS.private))
      .useValue(privateDisk)
      .compile();
    app = moduleRef.createNestApplication(new NodeAdapter());
    await app.init();

    db = app.get<Database>(getDrizzleToken());
    relay = app.get(OutboxRelay);
    processor = new InvoicingProcessor(app.get(InvoicePdfService));
    const completedJobs = { has: () => Promise.resolve(false), mark: () => Promise.resolve() };
    Object.assign(processor, { completedJobs: completedJobs as unknown as CompletedJobs });

    const owner = await insertVerifiedUser(db, { timezone: "Africa/Lagos" });
    ownerId = owner.id;
    await insertBusinessProfile(db, owner.id, { businessName: "E2E Studio" });
    token = await issueAccessToken(app, owner.id);
  });

  afterAll(async () => {
    if (ownerId) {
      await db.delete(payments).where(eq(payments.ownerId, ownerId));
      await db.update(milestones).set({ invoiceId: null }).where(eq(milestones.ownerId, ownerId));
      await db.delete(invoices).where(eq(invoices.ownerId, ownerId));
      await db.delete(projects).where(eq(projects.ownerId, ownerId));
      await db.delete(contracts).where(eq(contracts.ownerId, ownerId));
      await db.delete(files).where(eq(files.ownerId, ownerId));
      await db.delete(users).where(eq(users.id, ownerId));
    }
    await app?.close();
  });

  const signContract = async (clientId: string): Promise<string> => {
    const contract = await ownerPost("/contracts", {
      clientId,
      title: "Website rebuild",
      scope: "Design and build of the marketing site.",
      terms: "Payment due within 14 days.",
      currency: "USD",
      schedule: {
        billingType: "milestone",
        totalAmount: 500000,
        milestones: [
          { title: "Kick-off", amount: 200000, invoiceTrigger: "on_completion" },
          { title: "Launch", amount: 300000, invoiceTrigger: "on_completion" },
        ],
      },
    });
    expect(contract.status).toBe(201);
    const sent = await ownerPost(`/contracts/${contract.body.id}/send`, {
      name: "Sam Owner",
      agree: true,
    });
    expect(sent.status).toBe(200);
    const signed = await http()
      .post(`/public/contracts/${tokenOf(sent.body.publicUrl)}/sign`)
      .send({ name: "Ada Obi", agree: true, contentHash: sent.body.contentHash });
    expect(signed.status).toBe(200);
    return contract.body.id;
  };

  it("drafts the invoice of a completed milestone, sends it with its PDF and settles it in two payments", async () => {
    const clientEmail = `client-${randomUUID()}@example.com`;
    const client = await ownerPost("/clients", {
      companyName: "E2E Client Ltd",
      email: clientEmail,
    });
    expect(client.status).toBe(201);
    const contractId = await signContract(client.body.id);
    await relay.runOnce();
    const found = await ownerGet<ListProjectsResponse>("/projects", { contractId });
    expect(found.data).toHaveLength(1);
    const projectId = found.data[0]?.id ?? "";
    const project = await ownerGet<ProjectResponse>(`/projects/${projectId}`);
    const milestoneId = project.schedule.milestones[0]?.id ?? "";

    expect((await ownerPost(`/milestones/${milestoneId}/complete`)).status).toBe(200);
    expect((await ownerGet<ListInvoicesResponse>("/invoices", { projectId })).data).toEqual([]);

    await relay.runOnce();
    const drafts = await ownerGet<ListInvoicesResponse>("/invoices", { projectId });
    expect(drafts.data).toHaveLength(1);
    expect(drafts.data[0]).toMatchObject({
      status: "draft",
      clientName: "E2E Client Ltd",
      currency: "USD",
      total: 200000,
    });
    const invoiceId = drafts.data[0]?.id ?? "";

    const edited = await http()
      .patch(`/invoices/${invoiceId}`)
      .set(authHeader(token))
      .send({
        lineItems: [{ description: "Hosting setup", quantity: 1, unitAmount: 25000 }],
        discount: 5000,
        taxRateBps: 750,
        notes: "Thank you!",
      });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({
      milestoneId,
      lineItems: [
        { kind: "milestone", description: "Kick-off", amount: 200000 },
        { kind: "custom", description: "Hosting setup", amount: 25000 },
      ],
      subtotal: 225000,
      tax: 16500,
      total: 236500,
      problems: [],
    });

    const sent = await ownerPost(`/invoices/${invoiceId}/send`);
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ status: "open", amountDue: 236500, pdfFileId: null });
    const { sentAt } = sent.body as { sentAt: string };

    await relay.runOnce();
    const renderJob = invoicingJobs.jobs.get(`render-invoice-pdf-${invoiceId}`);
    if (!renderJob) throw new Error("No render-invoice-pdf job was enqueued");
    expect(mail.jobsNamed("send-invoice")).toHaveLength(0);
    await processor.process({
      id: `render-invoice-pdf-${invoiceId}`,
      name: renderJob.name,
      data: renderJob.data,
      opts: { attempts: 5 },
      attemptsMade: 0,
    } as unknown as Job);
    expect(renderer.rendered).toHaveLength(1);

    const { pdfFileId, number } = await ownerGet<InvoiceResponse>(`/invoices/${invoiceId}`);
    const [pdf] = await db
      .select()
      .from(files)
      .where(eq(files.id, pdfFileId ?? ""));
    expect(pdf).toMatchObject({
      purpose: "invoice_pdf",
      status: "ready",
      sizeBytes: FAKE_PDF.length,
    });

    const sendJobs = mail.jobsNamed("send-invoice");
    expect(sendJobs).toHaveLength(1);
    const emailed = sendJobs[0]?.data as { url: string };
    expect(emailed).toMatchObject({
      to: clientEmail,
      number,
      amountDue: 236500,
      attachments: [{ fileId: pdfFileId, fileName: `${number}.pdf` }],
    });
    const publicToken = tokenOf(emailed.url);

    const viewed = await http().get(`/public/invoices/${publicToken}`);
    expect(viewed.status).toBe(200);
    expect(viewed.headers["cache-control"]).toContain("no-store");
    expect(viewed.body).toMatchObject({
      number,
      status: "open",
      total: 236500,
      amountDue: 236500,
      pdfReady: true,
      from: { businessName: "E2E Studio" },
      to: { displayName: "E2E Client Ltd" },
    });
    const download = await http().post(`/public/invoices/${publicToken}/download-url`).send();
    expect(download.status).toBe(200);
    expect(download.body.url).toEqual(expect.stringContaining(SIGNED_URL_BASE));

    const deposit = await ownerPost(`/invoices/${invoiceId}/payments`, {
      amount: 100000,
      method: "bank_transfer",
      paidAt: sentAt,
      reference: "TRF-8841",
    });
    expect(deposit.status).toBe(201);
    expect(deposit.body.invoice).toMatchObject({
      status: "open",
      amountPaid: 100000,
      amountDue: 136500,
      paidAt: null,
    });
    const rest = await ownerPost(`/invoices/${invoiceId}/payments`, {
      amount: 136500,
      method: "cash",
      paidAt: sentAt,
    });
    expect(rest.status).toBe(201);
    expect(rest.body.invoice).toMatchObject({
      status: "paid",
      amountPaid: 236500,
      amountDue: 0,
      paidAt: sentAt,
    });

    const settled = await http().get(`/public/invoices/${publicToken}`);
    expect(settled.body).toMatchObject({ status: "paid", amountDue: 0, paidAt: sentAt });
    expect(JSON.stringify(settled.body)).not.toContain("TRF-8841");

    const timeline = await ownerGet<ActivityListResponse>(`/invoices/${invoiceId}/activity`);
    expect(timeline.data.map(({ action, actor }) => [action, actor])).toEqual([
      ["invoice.payment_recorded", "owner"],
      ["invoice.payment_recorded", "owner"],
      ["invoice.viewed", "client"],
      ["invoice.pdf_generated", "system"],
      ["invoice.sent", "owner"],
      ["invoice.updated", "owner"],
      ["invoice.created", "system"],
    ]);
  });
});
