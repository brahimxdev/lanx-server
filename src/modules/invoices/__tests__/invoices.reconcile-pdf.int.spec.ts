import type { Job } from "bullmq";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityRecorder } from "@/core/activity/index.js";
import type { PdfRenderer } from "@/core/pdf/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { FilesService } from "@/modules/files/files.service.js";
import type { SystemFilesService } from "@/modules/files/system-files.service.js";
import type { UsersService } from "@/modules/users/users.service.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  insertInvoice,
  insertVoidInvoice,
  insertOpenInvoice,
} from "../../../../test/factories/invoices.js";
import { insertReadyFile } from "../../../../test/factories/files.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { InvoiceMailService } from "../invoice-mail.service.js";
import { InvoicePdfService, RECONCILE_PDF_BATCH } from "../invoice-pdf.service.js";
import type { CompletedJobs } from "@/core/queues/completed-jobs.js";
import type { InvoicesMaintenanceService } from "../invoices-maintenance.service.js";
import { InvoicingMaintenanceProcessor } from "../invoices.processors.js";
import type { InvoicingQueue } from "../invoices.queue.js";
import { InvoicesRepository } from "../invoices.repository.js";

const NOW = new Date("2026-12-17T10:00:00.000Z");
const minutesBefore = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

// TRD §9 row 31
describe("InvoicePdfService.reconcile", () => {
  let db: TestDatabase;
  let producer: FakeQueueProducer<InvoicingQueue>;
  let service: InvoicePdfService;
  let owner: UserRow;
  let client: ClientRow;

  beforeAll(() => {
    db = connectTestDatabase();
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    producer = new FakeQueueProducer<InvoicingQueue>();
    service = new InvoicePdfService(
      db,
      new InvoicesRepository(db),
      {} as FilesService,
      {} as SystemFilesService,
      {} as UsersService,
      {} as ActivityRecorder,
      {} as PdfRenderer,
      {} as InvoiceMailService,
      producer.asProducer(),
    );
    owner = await insertVerifiedUser(db);
    client = await insertClient(db, owner.id);
  });

  const enqueued = () =>
    producer
      .jobsNamed("render-invoice-pdf")
      .map(({ data }) => (data as { invoiceId: string }).invoiceId);

  it("re-enqueues an invoice sent over 15 minutes ago without a PDF", async () => {
    const { invoice } = await insertOpenInvoice(db, owner.id, client.id, {
      sentAt: minutesBefore(16),
    });

    await service.reconcile(NOW);

    expect(Object.fromEntries(producer.jobs)).toEqual({
      [`render-invoice-pdf-${invoice.id}`]: {
        name: "render-invoice-pdf",
        data: { invoiceId: invoice.id },
      },
    });
  });

  it("leaves newer, finished, draft and void invoices alone", async () => {
    await insertOpenInvoice(db, owner.id, client.id, { sentAt: minutesBefore(14) });
    const pdf = await insertReadyFile(db, owner.id, "invoice_pdf");
    await insertOpenInvoice(db, owner.id, client.id, {
      sentAt: minutesBefore(60),
      pdfFileId: pdf.id,
    });
    await insertInvoice(db, owner.id, client.id);
    await insertVoidInvoice(db, owner.id, client.id, { sentAt: minutesBefore(60) });

    await service.reconcile(NOW);

    expect(producer.jobs.size).toBe(0);
  });

  it("takes the oldest batch per run", async () => {
    const sent = [];
    for (let i = 0; i < RECONCILE_PDF_BATCH + 1; i++) {
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id, {
        sentAt: minutesBefore(200 - i),
      });
      sent.push(invoice.id);
    }

    await service.reconcile(NOW);

    expect(enqueued()).toEqual(sent.slice(0, RECONCILE_PDF_BATCH));
  });

  it("adds no duplicate job when the original is still queued", async () => {
    await insertOpenInvoice(db, owner.id, client.id, { sentAt: minutesBefore(30) });

    await service.reconcile(NOW);
    await service.reconcile(NOW);

    expect(producer.jobs.size).toBe(1);
  });

  it("runs on the clock's now from the reconcile-pdf job", async () => {
    const { invoice } = await insertOpenInvoice(db, owner.id, client.id, {
      sentAt: minutesBefore(16),
    });
    const clock = new FakeClock();
    clock.set(NOW);
    const processor = new InvoicingMaintenanceProcessor(
      {} as InvoicesMaintenanceService,
      service,
      clock,
    );
    Object.assign(processor, {
      completedJobs: {
        has: vi.fn().mockResolvedValue(false),
        mark: vi.fn(),
      } as unknown as CompletedJobs,
    });

    await processor.process({ name: "reconcile-pdf", data: {}, opts: {} } as unknown as Job);

    expect(enqueued()).toEqual([invoice.id]);
  });
});
