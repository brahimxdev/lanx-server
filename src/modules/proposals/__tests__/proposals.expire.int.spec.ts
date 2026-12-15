import { Global, Logger, Module } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityModule, activityEvents } from "@/core/activity/index.js";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import type { DbExecutor } from "@/core/database/database.types.js";
import { Clock } from "@/core/time/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  buildClientSnapshot,
  buildProposal,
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
import { allowedFrom } from "../domain/proposal-status.js";
import {
  EXPIRE_BATCH_SIZE,
  ProposalsMaintenanceService,
} from "../proposals-maintenance.service.js";
import { ProposalsRepository } from "../proposals.repository.js";
import { type NewProposalRow, type ProposalRow, proposals } from "../proposals.tables.js";

const HOUR_MS = 60 * 60_000;

// TRD §9 rows 11–12
describe("Proposal expiry (expire-sent)", () => {
  let db: TestDatabase;
  let moduleRef: TestingModule;
  let repository: ProposalsRepository;
  let service: ProposalsMaintenanceService;
  let events: DomainEvents;
  let owner: UserRow;
  let client: ClientRow;
  const clock = new FakeClock();

  @Global()
  @Module({ providers: [{ provide: Clock, useValue: clock }], exports: [Clock] })
  class TestClockModule {}

  beforeAll(async () => {
    db = connectTestDatabase();
    moduleRef = await Test.createTestingModule({
      imports: [
        testDatabaseModule(db),
        TestClockModule,
        ActivityModule,
        OutboxCoreModule.forRoot("api"),
      ],
      providers: [ProposalsRepository, ProposalsMaintenanceService],
    }).compile();
    await moduleRef.init();

    repository = moduleRef.get(ProposalsRepository);
    service = moduleRef.get(ProposalsMaintenanceService);
    events = moduleRef.get(DomainEvents);
  });

  afterAll(async () => {
    await moduleRef.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    clock.set(new Date("2026-12-08T10:05:00.000Z"));
    owner = await insertVerifiedUser(db);
    client = await insertClient(db, owner.id);
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const ago = (ms: number) => new Date(clock.now().getTime() - ms);

  const sentExpiringAt = (expiresAt: Date | null, overrides: Partial<NewProposalRow> = {}) =>
    insertSentProposal(db, owner.id, client.id, { expiresAt, ...overrides });

  const reload = async (id: string): Promise<ProposalRow> => {
    const row = await repository.findByIdForSystem(id);
    if (!row) throw new Error(`Proposal ${id} is gone`);
    return row;
  };

  const activityOf = async (id: string) =>
    (
      await db
        .select()
        .from(activityEvents)
        .where(eq(activityEvents.subjectId, id))
        .orderBy(asc(activityEvents.id))
    ).map(({ action, actor, data }) => ({ action, actor, data }));

  const outboxMessages = async () => {
    const { rows } = await db.execute<{ topic: string; key: string; payload: unknown }>(
      sql`select topic, key, payload from nest_outbox.messages order by seq`,
    );
    return rows;
  };

  const acceptAt = (tx: DbExecutor, token: string, now: Date) =>
    repository.transitionByTokenHash(
      tx,
      testPublicLinks.hashToken(token),
      allowedFrom("accept"),
      now,
      {
        status: "accepted",
        acceptedAt: now,
        acceptedByName: "Ada Obi",
      },
    );

  it("expires every due sent proposal with expired_at, a system activity row and one event", async () => {
    const lapsed = await sentExpiringAt(ago(HOUR_MS), { revision: 2 });
    const boundary = await sentExpiringAt(clock.now());

    expect(await service.expireSent()).toBe(2);

    for (const { proposal } of [lapsed, boundary]) {
      expect(await reload(proposal.id)).toMatchObject({
        status: "expired",
        expiredAt: clock.now(),
        revision: proposal.revision,
      });
      expect(await activityOf(proposal.id)).toEqual([
        { action: "proposal.expired", actor: "system", data: { revision: proposal.revision } },
      ]);
    }
    expect(await outboxMessages()).toEqual(
      expect.arrayContaining([
        {
          topic: "proposal.expired",
          key: lapsed.proposal.id,
          payload: { proposalId: lapsed.proposal.id, ownerId: owner.id, revision: 2 },
        },
        {
          topic: "proposal.expired",
          key: boundary.proposal.id,
          payload: { proposalId: boundary.proposal.id, ownerId: owner.id, revision: 1 },
        },
      ]),
    );
    expect(await outboxMessages()).toHaveLength(2);
  });

  it("leaves not-yet-due, draft, accepted and no-expiry proposals untouched", async () => {
    const notDue = await sentExpiringAt(new Date(clock.now().getTime() + 1));
    const noExpiry = await sentExpiringAt(null);
    const draft = await insertProposal(db, owner.id, client.id, { expiresAt: ago(HOUR_MS) });
    const accepted = await sentExpiringAt(ago(HOUR_MS), {
      status: "accepted",
      acceptedAt: ago(2 * HOUR_MS),
      acceptedByName: "Ada Obi",
    });
    const declined = await sentExpiringAt(ago(HOUR_MS), {
      status: "declined",
      declinedAt: ago(2 * HOUR_MS),
    });
    const untouched = [notDue, noExpiry, draft, accepted, declined].map(({ proposal }) => proposal);

    expect(await service.expireSent()).toBe(0);

    for (const proposal of untouched) {
      expect(await reload(proposal.id)).toEqual(proposal);
      expect(await activityOf(proposal.id)).toEqual([]);
    }
    expect(await outboxMessages()).toEqual([]);
  });

  it(`expires ${EXPIRE_BATCH_SIZE + 1} due proposals in two batches`, async () => {
    const rows: NewProposalRow[] = Array.from({ length: EXPIRE_BATCH_SIZE + 1 }, (_, i) => {
      const link = testPublicLinks.issue();
      return {
        ...buildProposal(owner.id, client.id),
        status: "sent",
        revision: 1,
        sentAt: ago(30 * 24 * HOUR_MS),
        expiresAt: ago(HOUR_MS + i),
        clientSnapshot: buildClientSnapshot(),
        senderSnapshot: buildSenderSnapshot(),
        publicTokenHash: link.hash,
        publicTokenCiphertext: link.ciphertext,
      };
    });
    await db.insert(proposals).values(rows);
    const expireDue = vi.spyOn(repository, "expireDue");

    expect(await service.expireSent()).toBe(EXPIRE_BATCH_SIZE + 1);

    expect(expireDue).toHaveBeenCalledTimes(2);
    expect(await db.$count(proposals, eq(proposals.status, "expired"))).toBe(EXPIRE_BATCH_SIZE + 1);
    expect(await outboxMessages()).toHaveLength(EXPIRE_BATCH_SIZE + 1);
    expect(await db.$count(activityEvents)).toBe(EXPIRE_BATCH_SIZE + 1);
  });

  it("changes nothing and emits nothing on a second run", async () => {
    const { proposal } = await sentExpiringAt(ago(HOUR_MS));
    await service.expireSent();
    const expired = await reload(proposal.id);
    clock.advance(HOUR_MS);

    expect(await service.expireSent()).toBe(0);

    expect(await reload(proposal.id)).toEqual(expired);
    expect(await activityOf(proposal.id)).toHaveLength(1);
    expect(await outboxMessages()).toHaveLength(1);
  });

  it("rolls the batch back with its events when a write fails before commit", async () => {
    const first = await sentExpiringAt(ago(2 * HOUR_MS));
    const second = await sentExpiringAt(ago(HOUR_MS));
    const add = events.add.bind(events);
    vi.spyOn(events, "add")
      .mockImplementationOnce(add)
      .mockImplementationOnce(async () => {
        throw new Error("Failure after the first event was added");
      });

    await expect(service.expireSent()).rejects.toThrow("Failure after the first event");

    for (const { proposal } of [first, second]) {
      expect(await reload(proposal.id)).toEqual(proposal);
      expect(await activityOf(proposal.id)).toEqual([]);
    }
    expect(await outboxMessages()).toEqual([]);
  });

  describe("accept racing the job at expires_at (row 11)", () => {
    it("lets the job win at the boundary instant, where accept is refused", async () => {
      const { proposal, token } = await sentExpiringAt(clock.now());

      expect(await acceptAt(db, token, clock.now())).toBeNull();
      expect(await service.expireSent()).toBe(1);

      expect(await reload(proposal.id)).toMatchObject({ status: "expired", acceptedAt: null });
      expect((await outboxMessages()).map(({ topic }) => topic)).toEqual(["proposal.expired"]);
    });

    it("lets accept win a millisecond before, and the job then leaves it alone", async () => {
      const { proposal, token } = await sentExpiringAt(clock.now());

      expect(await acceptAt(db, token, ago(1))).not.toBeNull();
      expect(await service.expireSent()).toBe(0);

      expect(await reload(proposal.id)).toMatchObject({ status: "accepted", expiredAt: null });
      expect(await outboxMessages()).toEqual([]);
    });

    it("skips a row an in-flight accept has locked instead of waiting or overwriting it", async () => {
      const { proposal, token } = await sentExpiringAt(clock.now());
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const isLocked = new Promise<void>((resolve) => (locked = resolve));

      const accepting = db.transaction(async (tx) => {
        const row = await acceptAt(tx, token, ago(1));
        locked();
        await held;
        return row;
      });
      await isLocked;

      expect(await service.expireSent()).toBe(0);
      release();
      expect(await accepting).not.toBeNull();

      expect(await service.expireSent()).toBe(0);
      expect(await reload(proposal.id)).toMatchObject({ status: "accepted", expiredAt: null });
      expect(await activityOf(proposal.id)).toEqual([]);
      expect(await outboxMessages()).toEqual([]);
    });
  });

  it("keeps a lapsed proposal sent until the job runs, then expires it (row 12)", async () => {
    const { proposal, token } = await sentExpiringAt(ago(HOUR_MS));

    expect(await acceptAt(db, token, clock.now())).toBeNull();
    expect(await reload(proposal.id)).toMatchObject({ status: "sent" });

    await service.expireSent();

    expect(await reload(proposal.id)).toMatchObject({ status: "expired" });
  });
});
