import { type INestApplication, Logger } from "@nestjs/common";
import { type OutboxHandlerContext, OutboxRelay } from "@nestjs/outbox";
import { sql } from "drizzle-orm";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityRecorder } from "@/core/activity/index.js";
import type { MailQueue } from "@/core/mail/index.js";
import { TRACE_ID_HEADER } from "@/core/outbox/index.js";
import { JobAlreadyFailedError, QueueUnavailableError } from "@/core/queues/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { ProjectsService } from "@/modules/projects/projects.service.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertInvoice, insertOpenInvoice } from "../../../../test/factories/invoices.js";
import { insertProject } from "../../../../test/factories/projects.js";
import { insertUser } from "../../../../test/factories/users.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import type { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { TEST_APP_CONFIG } from "../../../../test/fakes/auth-config.js";
import { createInvoicesWorkerTestApp } from "../../../../test/helpers/invoices-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { InvoicesHandlers } from "../invoices.handlers.js";
import type { InvoicingQueue } from "../invoices.queue.js";
import { InvoicesService } from "../invoices.service.js";
import { invoices } from "../invoices.tables.js";

const DUE = new Date("2027-04-01T10:00:00.000Z");

const handlerContext = (headers: Record<string, string> = {}) =>
  ({ message: { headers } }) as unknown as OutboxHandlerContext;

// TRD §9 rows 29, 43
describe("Invoice event handlers", () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let mail: FakeQueueProducer<MailQueue>;
  let invoicing: FakeQueueProducer<InvoicingQueue>;
  let relay: OutboxRelay;
  let service: InvoicesService;
  let handlers: InvoicesHandlers;
  let owner: UserRow;
  let client: ClientRow;

  beforeAll(async () => {
    db = connectTestDatabase();
    ({ app, clock, mail, invoicing } = await createInvoicesWorkerTestApp(db));
    relay = app.get(OutboxRelay);
    service = app.get(InvoicesService, { strict: false });
    handlers = app.get(InvoicesHandlers, { strict: false });
  });

  afterAll(async () => {
    await app.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    clock.set(DUE);
    mail.jobs.clear();
    mail.failWith = undefined;
    invoicing.jobs.clear();
    invoicing.failWith = undefined;
    owner = await insertUser(db);
    client = await insertClient(db, owner.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const insertActive = async () => {
    const { milestones } = await insertProject(db, owner.id, client.id);
    return { deposit: milestones[0]!, delivery: milestones[1]! };
  };
  const draftDeposit = async () => {
    const { deposit } = await insertActive();
    const invoice = await service.draftForMilestone(owner.id, deposit.id, "on_due_date");
    return invoice!;
  };
  const payload = (invoiceId: string) => ({ invoiceId, ownerId: owner.id });
  const pendingTopics = async () => {
    const { rows } = await db.execute<{ topic: string }>(
      sql`select topic from nest_outbox.messages`,
    );
    return rows.map(({ topic }) => topic);
  };

  it("enqueues one email to the owner however often the event arrives", async () => {
    const invoice = await draftDeposit();

    expect(await relay.runOnce()).toMatchObject({ published: 1, deadLettered: 0 });
    await handlers.onInvoiceDrafted(payload(invoice.id), handlerContext());

    expect([...mail.jobs.keys()]).toEqual([`send-invoice-drafted-${invoice.id}`]);
    expect(mail.jobsNamed("send-invoice-drafted")[0]?.data).toEqual({
      to: owner.email,
      number: "INV-0001",
      milestoneTitle: "Deposit",
      clientName: client.displayName,
      total: invoice.total,
      currency: invoice.currency,
      url: `${new URL(TEST_APP_CONFIG.frontEndDomain).origin}/invoices/${invoice.id}`,
    });
  });

  it("sends nothing for drafts made by hand or on completion", async () => {
    const { deposit, delivery } = await insertActive();
    await service.createFromMilestone(owner.id, deposit.id);
    await app.get(ProjectsService, { strict: false }).completeMilestone(owner.id, delivery.id);

    expect(await relay.runOnce()).toMatchObject({ published: 1, deadLettered: 0 });

    expect(await db.select().from(invoices)).toHaveLength(2);
    expect(await pendingTopics()).toEqual([]);
    expect(mail.jobs.size).toBe(0);
  });

  it("emits nothing when the draft rolls back", async () => {
    const { deposit } = await insertActive();
    vi.spyOn(app.get(ActivityRecorder, { strict: false }), "record").mockRejectedValueOnce(
      new Error("Connection reset"),
    );

    await expect(service.draftForMilestone(owner.id, deposit.id, "on_due_date")).rejects.toThrow(
      "Connection reset",
    );

    expect(await pendingTopics()).toEqual([]);
    expect(await db.select().from(invoices)).toEqual([]);
  });

  it("sends nothing if the draft was deleted first (row 43)", async () => {
    const invoice = await draftDeposit();
    await service.delete(owner.id, invoice.id);

    expect(await relay.runOnce()).toMatchObject({ published: 1, deadLettered: 0 });

    expect(mail.jobs.size).toBe(0);
  });

  it("sends nothing if the invoice was sent first (row 43)", async () => {
    const { invoice } = await insertOpenInvoice(db, owner.id, client.id);

    await handlers.onInvoiceDrafted(payload(invoice.id), handlerContext());

    expect(mail.jobs.size).toBe(0);
  });

  it("throws while the queue is down so the relay retries, then enqueues", async () => {
    const invoice = await draftDeposit();
    mail.failWith = new QueueUnavailableError("mail");

    await expect(handlers.onInvoiceDrafted(payload(invoice.id), handlerContext())).rejects.toBe(
      mail.failWith,
    );

    mail.failWith = undefined;
    await handlers.onInvoiceDrafted(payload(invoice.id), handlerContext());
    expect(mail.jobs.size).toBe(1);
  });

  it("logs and succeeds when the email already failed for good", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const invoice = await draftDeposit();
    vi.spyOn(mail, "enqueue").mockRejectedValueOnce(
      Object.create(JobAlreadyFailedError.prototype) as Error,
    );

    await handlers.onInvoiceDrafted(payload(invoice.id), handlerContext());

    expect(warn).toHaveBeenCalledWith("Mail job failed before; not sending again", {
      job: "send-invoice-drafted",
      key: invoice.id,
    });
  });

  it("continues the draft's trace", async () => {
    const invoice = await draftDeposit();
    const enqueue = vi.spyOn(mail, "enqueue");

    await handlers.onInvoiceDrafted(
      payload(invoice.id),
      handlerContext({ [TRACE_ID_HEADER]: "0193f3c2-trace" }),
    );

    expect(enqueue.mock.calls[0]?.[2]).toEqual({
      idempotencyKey: invoice.id,
      traceId: "0193f3c2-trace",
    });
  });

  describe("invoices.render-pdf", () => {
    const insertDraft = async () => (await insertInvoice(db, owner.id, client.id)).invoice;

    it("enqueues one render once the relay runs, however often the event arrives", async () => {
      const draft = await insertDraft();
      await service.send(owner.id, draft.id);

      expect(await relay.runOnce()).toMatchObject({ published: 1, deadLettered: 0 });
      await handlers.onInvoiceSent(payload(draft.id), handlerContext());

      expect(Object.fromEntries(invoicing.jobs)).toEqual({
        [`render-invoice-pdf-${draft.id}`]: {
          name: "render-invoice-pdf",
          data: { invoiceId: draft.id },
        },
      });
      expect(mail.jobs.size).toBe(0);
    });

    it("sends while the queue is down, then enqueues once it is back (row 29)", async () => {
      const draft = await insertDraft();
      invoicing.failWith = new QueueUnavailableError("invoicing");

      expect((await service.send(owner.id, draft.id)).invoice.status).toBe("open");
      await expect(handlers.onInvoiceSent(payload(draft.id), handlerContext())).rejects.toBe(
        invoicing.failWith,
      );
      expect(await pendingTopics()).toEqual(["invoice.sent"]);

      invoicing.failWith = undefined;
      expect(await relay.runOnce()).toMatchObject({ published: 1 });
      expect(invoicing.jobs.size).toBe(1);
    });
  });
});
