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
import { insertSentContract, insertSignedContract } from "../../../../test/factories/contracts.js";
import { insertReadyFile } from "../../../../test/factories/files.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { ContractMailService } from "../contract-mail.service.js";
import { ContractPdfService, RECONCILE_PDF_BATCH } from "../contract-pdf.service.js";
import type { CompletedJobs } from "@/core/queues/completed-jobs.js";
import { ContractsMaintenanceProcessor } from "../contracts.processors.js";
import type { ContractsQueue } from "../contracts.queue.js";
import { ContractsRepository } from "../contracts.repository.js";

const NOW = new Date("2026-12-17T10:00:00.000Z");
const minutesBefore = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

// TRD §9 row 23
describe("ContractPdfService.reconcile", () => {
  let db: TestDatabase;
  let producer: FakeQueueProducer<ContractsQueue>;
  let service: ContractPdfService;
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
    producer = new FakeQueueProducer<ContractsQueue>();
    service = new ContractPdfService(
      db,
      new ContractsRepository(db),
      {} as FilesService,
      {} as SystemFilesService,
      {} as UsersService,
      {} as ActivityRecorder,
      {} as PdfRenderer,
      {} as ContractMailService,
      producer.asProducer(),
    );
    owner = await insertVerifiedUser(db);
    client = await insertClient(db, owner.id);
  });

  const enqueued = () =>
    producer
      .jobsNamed("render-signed-pdf")
      .map(({ data }) => (data as { contractId: string }).contractId);

  it("re-enqueues a contract signed over 15 minutes ago without a PDF", async () => {
    const { contract } = await insertSignedContract(db, owner.id, client.id, {
      signedAt: minutesBefore(16),
    });

    await service.reconcile(NOW);

    expect(Object.fromEntries(producer.jobs)).toEqual({
      [`render-signed-pdf-${contract.id}`]: {
        name: "render-signed-pdf",
        data: { contractId: contract.id },
      },
    });
  });

  it("leaves newer, completed and unsigned contracts alone", async () => {
    await insertSignedContract(db, owner.id, client.id, { signedAt: minutesBefore(14) });
    const pdf = await insertReadyFile(db, owner.id, "contract_pdf");
    await insertSignedContract(db, owner.id, client.id, {
      signedAt: minutesBefore(60),
      signedPdfFileId: pdf.id,
    });
    await insertSentContract(db, owner.id, client.id);

    await service.reconcile(NOW);

    expect(producer.jobs.size).toBe(0);
  });

  it("takes the oldest batch per run", async () => {
    const signed = [];
    for (let i = 0; i < RECONCILE_PDF_BATCH + 1; i++) {
      const { contract } = await insertSignedContract(db, owner.id, client.id, {
        signedAt: minutesBefore(200 - i),
      });
      signed.push(contract.id);
    }

    await service.reconcile(NOW);

    expect(enqueued()).toEqual(signed.slice(0, RECONCILE_PDF_BATCH));
  });

  it("adds no duplicate job when the original is still queued", async () => {
    await insertSignedContract(db, owner.id, client.id, { signedAt: minutesBefore(30) });

    await service.reconcile(NOW);
    await service.reconcile(NOW);

    expect(producer.jobs.size).toBe(1);
  });

  it("runs on the clock's now from the reconcile-pdf job", async () => {
    const { contract } = await insertSignedContract(db, owner.id, client.id, {
      signedAt: minutesBefore(16),
    });
    const clock = new FakeClock();
    clock.set(NOW);
    const processor = new ContractsMaintenanceProcessor(service, clock);
    Object.assign(processor, {
      completedJobs: {
        has: vi.fn().mockResolvedValue(false),
        mark: vi.fn(),
      } as unknown as CompletedJobs,
    });

    await processor.process({ name: "reconcile-pdf", data: {}, opts: {} } as unknown as Job);

    expect(enqueued()).toEqual([contract.id]);
  });
});
