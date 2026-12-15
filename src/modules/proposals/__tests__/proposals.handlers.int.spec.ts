import { NonRetryableMessageError, type OutboxHandlerContext, OutboxRelay } from "@nestjs/outbox";
import { Test, type TestingModule } from "@nestjs/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
  buildSenderSnapshot,
  insertProposal,
  insertSentProposal,
  testPublicLinks,
} from "../../../../test/factories/proposals.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  testDatabaseModule,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { proposalAccepted, proposalDeclined, proposalSent } from "../proposals.events.js";
import { ProposalsHandlers } from "../proposals.handlers.js";
import { ProposalsRepository } from "../proposals.repository.js";

const FRONTEND = "https://app.lanx.example";

type ProposalTopic = typeof proposalSent | typeof proposalAccepted | typeof proposalDeclined;

// TRD §9 rows 13–15, 21; row 16 is the mail queue retry (mail.processor.spec.ts)
describe("ProposalsHandlers", () => {
  let db: TestDatabase;
  let moduleRef: TestingModule;
  let events: DomainEvents;
  let relay: OutboxRelay;
  let handlers: ProposalsHandlers;
  let owner: UserRow;
  let client: ClientRow;
  const mail = new FakeQueueProducer<MailQueue>();

  beforeAll(async () => {
    db = connectTestDatabase();
    moduleRef = await Test.createTestingModule({
      imports: [testDatabaseModule(db), OutboxCoreModule.forRoot("api")],
      providers: [
        ProposalsRepository,
        ProposalsHandlers,
        { provide: PublicLinksService, useValue: testPublicLinks },
        { provide: appConfig.KEY, useValue: { frontEndDomain: FRONTEND } },
        { provide: getProducerToken(mailQueue), useValue: mail.asProducer() },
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
    handlers = moduleRef.get(ProposalsHandlers);
  });

  afterAll(async () => {
    await moduleRef.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    mail.jobs.clear();
    mail.failWith = undefined;
    owner = await insertVerifiedUser(db, { timezone: "Asia/Tokyo" });
    client = await insertClient(db, owner.id);
  });

  const emit = (topic: ProposalTopic, proposalId: string, revision = 1) =>
    db.transaction((tx) =>
      events.add(tx, topic, {
        key: proposalId,
        payload: { proposalId, ownerId: owner.id, revision },
      }),
    );

  const payload = (proposalId: string, revision = 1) => ({
    proposalId,
    ownerId: owner.id,
    revision,
  });

  describe("proposals.send-client-email", () => {
    it("enqueues one send-proposal job however often the event arrives (row 13)", async () => {
      const { proposal, token } = await insertSentProposal(db, owner.id, client.id, {
        validUntilOn: "2027-01-31",
      });
      await emit(proposalSent, proposal.id);
      await emit(proposalSent, proposal.id);

      expect(await relay.runOnce()).toMatchObject({ published: 2 });
      await handlers.onProposalSent(payload(proposal.id), handlerContext());

      expect([...mail.jobs.keys()]).toEqual([`send-proposal-${proposal.id}-r1`]);
      expect(mail.jobsNamed("send-proposal")[0]?.data).toEqual({
        to: "ada@acme.example",
        fromName: "Studio Nine via Lanx",
        replyTo: "owner@studio.example",
        businessName: "Studio Nine",
        title: proposal.title,
        number: proposal.number,
        total: "$2,042.50",
        validUntil: "31 January 2027",
        url: `${TEST_PUBLIC_LINKS_CONFIG.frontendBaseUrl}/p/proposals/${token}`,
      });
    });

    it("truncates the sender display name to 100 characters", async () => {
      const { proposal } = await insertSentProposal(db, owner.id, client.id, {
        senderSnapshot: buildSenderSnapshot({ businessName: "B".repeat(120) }),
      });

      await handlers.onProposalSent(payload(proposal.id), handlerContext());

      expect(mail.jobsNamed("send-proposal")[0]?.data).toMatchObject({ fromName: "B".repeat(100) });
    });

    it("skips an event for a revision the owner has since revised (row 14)", async () => {
      const { proposal } = await insertProposal(db, owner.id, client.id, {
        status: "draft",
        revision: 1,
      });

      await handlers.onProposalSent(payload(proposal.id), handlerContext());

      expect(mail.jobs.size).toBe(0);
    });

    it("after revise and resend, sends only for the new revision (row 14)", async () => {
      const { proposal } = await insertSentProposal(db, owner.id, client.id, { revision: 2 });

      await handlers.onProposalSent(payload(proposal.id, 1), handlerContext());
      expect(mail.jobs.size).toBe(0);

      await handlers.onProposalSent(payload(proposal.id, 2), handlerContext());
      expect([...mail.jobs.keys()]).toEqual([`send-proposal-${proposal.id}-r2`]);
    });

    it("throws while the queue is down so the relay retries, then enqueues (row 15)", async () => {
      const { proposal } = await insertSentProposal(db, owner.id, client.id);
      mail.failWith = new QueueUnavailableError("mail");

      await expect(handlers.onProposalSent(payload(proposal.id), handlerContext())).rejects.toBe(
        mail.failWith,
      );

      mail.failWith = undefined;
      await handlers.onProposalSent(payload(proposal.id), handlerContext());
      expect(mail.jobs.size).toBe(1);
    });

    it("gives up without retrying when the link can't be revealed (row 21)", async () => {
      const rotated = new PublicLinksService({
        ...TEST_PUBLIC_LINKS_CONFIG,
        encryptionKey: Buffer.alloc(32, 9),
      }).issue();
      const { proposal } = await insertSentProposal(db, owner.id, client.id, {
        publicTokenHash: rotated.hash,
        publicTokenCiphertext: rotated.ciphertext,
      });

      await expect(
        handlers.onProposalSent(payload(proposal.id), handlerContext()),
      ).rejects.toBeInstanceOf(NonRetryableMessageError);
      expect(mail.jobs.size).toBe(0);
    });

    it("continues the send's trace from the event's traceId header", async () => {
      const { proposal } = await insertSentProposal(db, owner.id, client.id);
      const enqueue = mail.enqueue.bind(mail);
      const options: unknown[] = [];
      mail.enqueue = async (name, data, opts) => {
        options.push(opts);
        return enqueue(name, data, opts);
      };

      try {
        await handlers.onProposalSent(
          payload(proposal.id),
          handlerContext({ [TRACE_ID_HEADER]: "0193f3c2-trace" }),
        );
      } finally {
        mail.enqueue = enqueue;
      }

      expect(options).toEqual([
        {
          idempotencyKey: `${proposal.id}-r1`,
          traceId: "0193f3c2-trace",
          removeOnComplete: true,
          removeOnFail: { age: 3600 },
        },
      ]);
    });
  });

  describe("proposals.notify-owner-accepted", () => {
    it("enqueues one owner mail however often the event arrives", async () => {
      const { proposal } = await insertSentProposal(db, owner.id, client.id, {
        status: "accepted",
        acceptedAt: new Date("2026-12-15T23:30:00.000Z"),
        acceptedByName: "Ada Obi",
      });
      await emit(proposalAccepted, proposal.id);
      await emit(proposalAccepted, proposal.id);

      expect(await relay.runOnce()).toMatchObject({ published: 2 });

      expect([...mail.jobs.keys()]).toEqual([`send-proposal-accepted-${proposal.id}`]);
      expect(mail.jobsNamed("send-proposal-accepted")[0]?.data).toEqual({
        to: owner.email,
        clientName: "Acme Ltd",
        title: proposal.title,
        number: proposal.number,
        acceptedByName: "Ada Obi",
        acceptedAt: "16 December 2026 at 08:30 (Asia/Tokyo)",
        total: "$2,042.50",
        url: `${FRONTEND}/proposals/${proposal.id}`,
      });
    });
  });

  describe("proposals.notify-owner-declined", () => {
    it("enqueues one owner mail however often the event arrives", async () => {
      const { proposal } = await insertSentProposal(db, owner.id, client.id, {
        status: "declined",
        declinedAt: new Date("2026-12-15T10:00:00.000Z"),
        declineReason: "Over budget",
      });
      await emit(proposalDeclined, proposal.id);
      await emit(proposalDeclined, proposal.id);

      expect(await relay.runOnce()).toMatchObject({ published: 2 });

      expect([...mail.jobs.keys()]).toEqual([`send-proposal-declined-${proposal.id}-r1`]);
      expect(mail.jobsNamed("send-proposal-declined")[0]?.data).toEqual({
        to: owner.email,
        clientName: "Acme Ltd",
        title: proposal.title,
        number: proposal.number,
        reason: "Over budget",
        url: `${FRONTEND}/proposals/${proposal.id}`,
      });
    });

    it("skips a decline the owner has since revised", async () => {
      const { proposal } = await insertProposal(db, owner.id, client.id, {
        status: "draft",
        revision: 1,
      });

      await handlers.onProposalDeclined(payload(proposal.id), handlerContext());

      expect(mail.jobs.size).toBe(0);
    });
  });
});

const handlerContext = (headers: Record<string, string> = {}) =>
  ({ message: { headers } }) as unknown as OutboxHandlerContext;
