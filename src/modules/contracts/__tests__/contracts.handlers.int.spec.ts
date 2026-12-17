import { Logger } from "@nestjs/common";
import { NonRetryableMessageError, type OutboxHandlerContext, OutboxRelay } from "@nestjs/outbox";
import { Test, type TestingModule } from "@nestjs/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { appConfig } from "@/config/index.js";
import { mailQueue, type MailQueue } from "@/core/mail/index.js";
import { DomainEvents, OutboxCoreModule, TRACE_ID_HEADER } from "@/core/outbox/index.js";
import { PublicLinksService } from "@/core/public-links/index.js";
import { getProducerToken, QueueUnavailableError } from "@/core/queues/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { UsersService } from "@/modules/users/users.service.js";
import { type UserRow, users } from "@/modules/users/users.tables.js";
import { TEST_PUBLIC_LINKS_CONFIG } from "../../../../test/fakes/public-links-config.js";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  buildContractSenderSnapshot,
  insertContract,
  insertSentContract,
  insertSignedContract,
} from "../../../../test/factories/contracts.js";
import { testPublicLinks } from "../../../../test/factories/proposals.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  testDatabaseModule,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { ContractMailService } from "../contract-mail.service.js";
import { contractSent } from "../contracts.events.js";
import { ContractsHandlers } from "../contracts.handlers.js";
import { contractsQueue } from "../contracts.queue.js";
import { ContractsRepository } from "../contracts.repository.js";
import { ContractsService } from "../contracts.service.js";

const FRONTEND = "https://app.lanx.example";

const handlerContext = (headers: Record<string, string> = {}) =>
  ({ message: { headers } }) as unknown as OutboxHandlerContext;

// TRD §9 rows 17, 25, 31; row 26 is the mail processor's (mail.processor.spec.ts)
describe("ContractsHandlers: contracts.send-client-email", () => {
  let db: TestDatabase;
  let moduleRef: TestingModule;
  let events: DomainEvents;
  let relay: OutboxRelay;
  let handlers: ContractsHandlers;
  let owner: UserRow;
  let client: ClientRow;
  const mail = new FakeQueueProducer<MailQueue>();

  beforeAll(async () => {
    db = connectTestDatabase();
    moduleRef = await Test.createTestingModule({
      imports: [testDatabaseModule(db), OutboxCoreModule.forRoot("api")],
      providers: [
        ContractsRepository,
        ContractMailService,
        ContractsHandlers,
        { provide: ContractsService, useValue: {} },
        { provide: getProducerToken(contractsQueue), useValue: {} },
        { provide: getProducerToken(mailQueue), useValue: mail.asProducer() },
        { provide: PublicLinksService, useValue: testPublicLinks },
        { provide: appConfig.KEY, useValue: { frontEndDomain: FRONTEND } },
        {
          provide: UsersService,
          useValue: {
            getById: async (id: string) => {
              const [user] = await db.select().from(users).where(eq(users.id, id));
              return user;
            },
          },
        },
      ],
    }).compile();
    await moduleRef.init();

    events = moduleRef.get(DomainEvents);
    relay = moduleRef.get(OutboxRelay);
    handlers = moduleRef.get(ContractsHandlers);
  });

  afterAll(async () => {
    await moduleRef.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await truncateAllTables(db);
    mail.jobs.clear();
    mail.failWith = undefined;
    owner = await insertVerifiedUser(db);
    client = await insertClient(db, owner.id);
  });

  const payload = (contractId: string, revision = 1) => ({
    contractId,
    ownerId: owner.id,
    revision,
  });

  const emitSent = (contractId: string, revision = 1) =>
    db.transaction((tx) =>
      events.add(tx, contractSent, { key: contractId, payload: payload(contractId, revision) }),
    );

  it("enqueues one send-contract job however often the event arrives (row 17)", async () => {
    const { contract, token } = await insertSentContract(db, owner.id, client.id, {
      currency: "EUR",
    });
    await emitSent(contract.id);
    await emitSent(contract.id);

    expect(await relay.runOnce()).toMatchObject({ published: 2 });
    await handlers.onContractSent(payload(contract.id), handlerContext());

    expect([...mail.jobs.keys()]).toEqual([`send-contract-${contract.id}-r1`]);
    expect(mail.jobsNamed("send-contract")[0]?.data).toEqual({
      to: "ada@acme.example",
      fromName: "Studio Nine via Lanx",
      replyTo: "owner@studio.example",
      businessName: "Studio Nine",
      ownerName: "Sam Owner",
      number: contract.number,
      title: contract.title,
      totalAmount: 190000,
      currency: "EUR",
      url: `${TEST_PUBLIC_LINKS_CONFIG.frontendBaseUrl}/p/contracts/${token}`,
    });
  });

  it("truncates the sender display name to 100 characters", async () => {
    const { contract } = await insertSentContract(db, owner.id, client.id, {
      senderSnapshot: buildContractSenderSnapshot({ businessName: "B".repeat(120) }),
    });

    await handlers.onContractSent(payload(contract.id), handlerContext());

    expect(mail.jobsNamed("send-contract")[0]?.data).toMatchObject({ fromName: "B".repeat(100) });
  });

  it("skips an event for a contract revised back to draft (row 17)", async () => {
    const contract = await insertContract(db, owner.id, client.id, {
      status: "draft",
      revision: 1,
    });

    await handlers.onContractSent(payload(contract.id), handlerContext());

    expect(mail.jobs.size).toBe(0);
  });

  it("after revise and resend, sends only for the new revision (row 17)", async () => {
    const { contract } = await insertSentContract(db, owner.id, client.id, { revision: 2 });

    await handlers.onContractSent(payload(contract.id, 1), handlerContext());
    expect(mail.jobs.size).toBe(0);

    await handlers.onContractSent(payload(contract.id, 2), handlerContext());
    expect([...mail.jobs.keys()]).toEqual([`send-contract-${contract.id}-r2`]);
  });

  it("skips a contract the client has already signed", async () => {
    const { contract } = await insertSignedContract(db, owner.id, client.id);

    await handlers.onContractSent(payload(contract.id), handlerContext());

    expect(mail.jobs.size).toBe(0);
  });

  it("throws while the queue is down so the relay retries, then enqueues (row 25)", async () => {
    const { contract } = await insertSentContract(db, owner.id, client.id);
    mail.failWith = new QueueUnavailableError("mail");

    await expect(handlers.onContractSent(payload(contract.id), handlerContext())).rejects.toBe(
      mail.failWith,
    );

    mail.failWith = undefined;
    await handlers.onContractSent(payload(contract.id), handlerContext());
    expect(mail.jobs.size).toBe(1);
  });

  it("gives up without retrying and logs when the link can't be revealed (row 31)", async () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const rotated = new PublicLinksService({
      ...TEST_PUBLIC_LINKS_CONFIG,
      encryptionKey: Buffer.alloc(32, 9),
    }).issue();
    const { contract } = await insertSentContract(db, owner.id, client.id, {
      publicTokenHash: rotated.hash,
      publicTokenCiphertext: rotated.ciphertext,
    });

    await expect(
      handlers.onContractSent(payload(contract.id), handlerContext()),
    ).rejects.toBeInstanceOf(NonRetryableMessageError);
    expect(mail.jobs.size).toBe(0);
    expect(error).toHaveBeenCalledWith("Public link could not be revealed", {
      contractId: contract.id,
    });
  });

  it("continues the send's trace and keeps the link-bearing job short-lived", async () => {
    const { contract } = await insertSentContract(db, owner.id, client.id);
    const enqueue = mail.enqueue.bind(mail);
    const options: unknown[] = [];
    mail.enqueue = async (name, data, opts) => {
      options.push(opts);
      return enqueue(name, data, opts);
    };

    try {
      await handlers.onContractSent(
        payload(contract.id),
        handlerContext({ [TRACE_ID_HEADER]: "0193f3c2-trace" }),
      );
    } finally {
      mail.enqueue = enqueue;
    }

    expect(options).toEqual([
      {
        idempotencyKey: `${contract.id}-r1`,
        traceId: "0193f3c2-trace",
        removeOnComplete: true,
        removeOnFail: { age: 3600 },
      },
    ]);
  });
});
