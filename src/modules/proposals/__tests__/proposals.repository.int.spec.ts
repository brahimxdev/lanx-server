import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import { getPgError, PgErrorCode } from "@/core/database/errors/pg-errors.js";
import { documentSequences } from "@/core/numbering/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { users, type UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  buildClientSnapshot,
  buildLineItems,
  buildMilestones,
  buildProposal,
  buildSenderSnapshot,
  insertProposal,
  insertSentProposal,
  testPublicLinks,
} from "../../../../test/factories/proposals.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { allowedFrom } from "../domain/proposal-status.js";
import { ProposalsRepository } from "../proposals.repository.js";
import { proposalLineItems, proposalMilestones, proposals } from "../proposals.tables.js";

const UNKNOWN_ID = "0193b3f4-0000-7000-8000-000000000000";

const expectViolation = async (promise: Promise<unknown>, code: string, constraint: string) => {
  const err = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(err, `expected ${constraint} to reject the write`).toBeDefined();
  expect(getPgError(err)).toMatchObject({ code, constraint });
};

const expectCheck = (promise: Promise<unknown>, constraint: string) =>
  expectViolation(promise, PgErrorCode.CheckViolation, constraint);

const expectUnique = (promise: Promise<unknown>, constraint: string) =>
  expectViolation(promise, PgErrorCode.UniqueViolation, constraint);

describe("ProposalsRepository", () => {
  let db: TestDatabase;
  let repository: ProposalsRepository;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let clientB: ClientRow;

  beforeAll(() => {
    db = connectTestDatabase();
    repository = new ProposalsRepository(db);
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    ownerA = await insertUser(db);
    ownerB = await insertUser(db);
    clientA = await insertClient(db, ownerA.id);
    clientB = await insertClient(db, ownerB.id);
  });

  describe("insert", () => {
    it("inserts a draft under a UUIDv7 with the table defaults", async () => {
      const row = await repository.insert(db, {
        ownerId: ownerA.id,
        clientId: clientA.id,
        number: "PRO-0001",
        title: "Brand refresh",
        currency: "USD",
      });

      expect(row.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(row).toMatchObject({
        status: "draft",
        billingType: "fixed",
        discount: 0,
        taxRateBps: 0,
        subtotal: 0,
        tax: 0,
        total: 0,
        revision: 0,
        validUntilOn: null,
        clientSnapshot: null,
        publicTokenHash: null,
      });
    });

    it("round-trips bigint amounts as numbers and dates as YYYY-MM-DD", async () => {
      const row = await repository.insert(
        db,
        buildProposal(ownerA.id, clientA.id, {
          discount: 0,
          subtotal: 900_000_000_000_000,
          tax: 0,
          total: 900_000_000_000_000,
          validUntilOn: "2027-03-14",
        }),
      );
      expect(row.total).toBe(900_000_000_000_000);
      expect(row.validUntilOn).toBe("2027-03-14");
    });

    it("refuses an unknown client or owner", async () => {
      for (const data of [
        buildProposal(ownerA.id, UNKNOWN_ID),
        buildProposal(UNKNOWN_ID, clientA.id),
      ]) {
        const err = await repository.insert(db, data).catch((error: unknown) => error);
        expect(getPgError(err)?.code).toBe(PgErrorCode.ForeignKeyViolation);
      }
    });
  });

  describe("unique indexes", () => {
    it("numbers are unique per owner, not globally", async () => {
      await repository.insert(db, buildProposal(ownerA.id, clientA.id, { number: "PRO-0001" }));
      await repository.insert(db, buildProposal(ownerB.id, clientB.id, { number: "PRO-0001" }));

      await expectUnique(
        repository.insert(db, buildProposal(ownerA.id, clientA.id, { number: "PRO-0001" })),
        "proposals_owner_number_key",
      );
    });

    it("token hashes are unique across owners", async () => {
      const { proposal } = await insertSentProposal(db, ownerA.id, clientA.id);

      await expectUnique(
        insertSentProposal(db, ownerB.id, clientB.id, {
          publicTokenHash: proposal.publicTokenHash,
        }),
        "proposals_public_token_hash_key",
      );
    });

    it("lets many drafts have no token", async () => {
      await insertProposal(db, ownerA.id, clientA.id);
      await insertProposal(db, ownerA.id, clientA.id);
      expect(await db.$count(proposals)).toBe(2);
    });

    it("positions are unique per proposal", async () => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id);
      const [line] = buildLineItems();
      const [milestone] = buildMilestones();

      await expectUnique(
        db
          .insert(proposalLineItems)
          .values({ ...line!, ownerId: ownerA.id, proposalId: proposal.id, position: 0 }),
        "proposal_line_items_proposal_position_key",
      );
      await expectUnique(
        db
          .insert(proposalMilestones)
          .values({ ...milestone!, ownerId: ownerA.id, proposalId: proposal.id, position: 0 }),
        "proposal_milestones_proposal_position_key",
      );
    });
  });

  describe("proposals checks", () => {
    const insertWith = (overrides: Parameters<typeof insertProposal>[3]) =>
      insertProposal(db, ownerA.id, clientA.id, overrides, { lines: [], milestones: [] });

    it.each([
      ["number", { number: "P".repeat(21) }],
      ["title", { title: "" }],
      ["title", { title: "a".repeat(201) }],
      ["summary", { summary: "a".repeat(10001) }],
      ["terms", { terms: "a".repeat(10001) }],
      ["decline_reason", { declineReason: "a".repeat(1001) }],
      ["accepted_user_agent", { acceptedUserAgent: "a".repeat(513) }],
      ["accepted_by_name", { acceptedByName: "" }],
      ["accepted_by_name", { acceptedByName: "a".repeat(201) }],
    ])("rejects a bad %s length", async (column, overrides) => {
      await expectCheck(insertWith(overrides), `proposals_${column}_length_check`);
    });

    it.each([
      ["proposals_currency_check", { currency: "usd" }],
      ["proposals_tax_rate_bps_check", { taxRateBps: 10001 }],
      ["proposals_tax_rate_bps_check", { taxRateBps: -1 }],
      ["proposals_revision_check", { revision: -1 }],
      ["proposals_public_token_hash_check", { publicTokenHash: "A".repeat(64) }],
      ["proposals_public_token_hash_check", { publicTokenHash: "a".repeat(63) }],
      ["proposals_amounts_check", { discount: 200001 }],
      ["proposals_amounts_check", { total: 204249 }],
      ["proposals_amounts_check", { discount: -1, total: 214251 }],
      ["proposals_amounts_check", { tax: -1, total: 189999 }],
      ["proposals_declined_check", { declinedAt: new Date() }],
      ["proposals_expired_check", { expiredAt: new Date() }],
      ["proposals_accepted_check", { acceptedAt: new Date(), acceptedByName: "Ada" }],
    ])("%s rejects %o on a draft", async (constraint, overrides) => {
      await expectCheck(insertWith(overrides), constraint);
    });

    it("accepts a discount equal to the subtotal", async () => {
      const { proposal } = await insertWith({ discount: 200000, tax: 0, total: 0 });
      expect(proposal.total).toBe(0);
    });

    it.each([
      ["no sent_at", { sentAt: null }],
      ["no client snapshot", { clientSnapshot: null }],
      ["no sender snapshot", { senderSnapshot: null }],
      ["no token hash", { publicTokenHash: null }],
      ["no token ciphertext", { publicTokenCiphertext: null }],
      ["a revoked token", { publicTokenRevokedAt: new Date() }],
      ["revision 0", { revision: 0 }],
    ])("proposals_sent_check rejects a sent proposal with %s", async (_label, overrides) => {
      await expectCheck(
        insertSentProposal(db, ownerA.id, clientA.id, overrides),
        "proposals_sent_check",
      );
    });

    it("proposals_sent_check applies to every non-draft status", async () => {
      await expectCheck(
        insertWith({ status: "expired", expiredAt: new Date() }),
        "proposals_sent_check",
      );
    });

    it("proposals_accepted_check needs accepted_at and a name when accepted", async () => {
      await expectCheck(
        insertSentProposal(db, ownerA.id, clientA.id, { status: "accepted" }),
        "proposals_accepted_check",
      );
      await expectCheck(
        insertSentProposal(db, ownerA.id, clientA.id, {
          status: "accepted",
          acceptedAt: new Date(),
        }),
        "proposals_accepted_check",
      );
    });

    it.each([
      ["declined", "proposals_declined_check"],
      ["expired", "proposals_expired_check"],
    ] as const)("%s needs its timestamp", async (status, constraint) => {
      await expectCheck(insertSentProposal(db, ownerA.id, clientA.id, { status }), constraint);
    });

    it("stores a full accepted proposal, inet included", async () => {
      const { proposal } = await insertSentProposal(db, ownerA.id, clientA.id, {
        status: "accepted",
        acceptedAt: new Date(),
        acceptedByName: "Ada Obi",
        acceptedIp: "2001:db8::1",
        acceptedUserAgent: "Mozilla/5.0",
      });
      expect(proposal).toMatchObject({ status: "accepted", acceptedIp: "2001:db8::1" });
    });

    it("rejects a malformed IP", async () => {
      const err = await insertSentProposal(db, ownerA.id, clientA.id, {
        status: "accepted",
        acceptedAt: new Date(),
        acceptedByName: "Ada",
        acceptedIp: "not-an-ip",
      }).catch((error: unknown) => error);
      expect(getPgError(err)?.code).toBe("22P02");
    });
  });

  describe("child table checks", () => {
    const insertLine = async (overrides: Record<string, unknown>) => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id, {}, { lines: [] });
      return db.insert(proposalLineItems).values({
        ...buildLineItems()[0]!,
        ownerId: ownerA.id,
        proposalId: proposal.id,
        position: 0,
        ...overrides,
      });
    };

    const insertMilestone = async (overrides: Record<string, unknown>) => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id, {}, { milestones: [] });
      return db.insert(proposalMilestones).values({
        ...buildMilestones()[0]!,
        ownerId: ownerA.id,
        proposalId: proposal.id,
        position: 0,
        ...overrides,
      });
    };

    it.each([
      ["proposal_line_items_position_check", { position: 100 }],
      ["proposal_line_items_position_check", { position: -1 }],
      ["proposal_line_items_description_length_check", { description: "" }],
      ["proposal_line_items_description_length_check", { description: "a".repeat(1001) }],
      ["proposal_line_items_quantity_check", { quantity: "0" }],
      ["proposal_line_items_amounts_check", { unitAmount: -1 }],
      ["proposal_line_items_amounts_check", { amount: -1 }],
    ])("%s rejects %o", async (constraint, overrides) => {
      await expectCheck(insertLine(overrides), constraint);
    });

    it.each([
      ["proposal_milestones_position_check", { position: 50 }],
      ["proposal_milestones_title_length_check", { title: "" }],
      ["proposal_milestones_title_length_check", { title: "a".repeat(201) }],
      ["proposal_milestones_description_length_check", { description: "a".repeat(1001) }],
      ["proposal_milestones_amount_check", { amount: 0 }],
      ["proposal_milestones_due_on_check", { invoiceTrigger: "on_due_date", dueOn: null }],
    ])("%s rejects %o", async (constraint, overrides) => {
      await expectCheck(insertMilestone(overrides), constraint);
    });

    it("accepts on_due_date with a due date", async () => {
      await insertMilestone({ invoiceTrigger: "on_due_date", dueOn: "2027-04-01" });
      expect(await db.$count(proposalMilestones)).toBe(1);
    });
  });

  describe("draft writes", () => {
    it("updateDraftForOwner updates a draft and bumps updated_at", async () => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id, {
        updatedAt: new Date(Date.now() - 60_000),
      });

      const row = await repository.updateDraftForOwner(db, ownerA.id, proposal.id, {
        title: "Brand refresh v2",
        validUntilOn: "2027-04-01",
      });

      expect(row).toMatchObject({ title: "Brand refresh v2", validUntilOn: "2027-04-01" });
      expect(row!.updatedAt.getTime()).toBeGreaterThan(proposal.updatedAt.getTime());
    });

    it("updateDraftForOwner leaves a sent proposal alone", async () => {
      const { proposal } = await insertSentProposal(db, ownerA.id, clientA.id);

      expect(
        await repository.updateDraftForOwner(db, ownerA.id, proposal.id, { title: "X" }),
      ).toBeNull();
    });

    it("replaceLineItems swaps the whole list and numbers it by array order", async () => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id);

      const rows = await repository.replaceLineItems(db, ownerA.id, proposal.id, [
        { description: "Second", quantity: "0.5", unitAmount: 1000, amount: 500 },
        { description: "First", quantity: "3", unitAmount: 100, amount: 300 },
      ]);

      expect(rows?.map((r) => [r.position, r.description, r.quantity])).toEqual([
        [0, "Second", "0.500"],
        [1, "First", "3.000"],
      ]);
      expect(
        (await repository.findLineItemsForOwner(ownerA.id, proposal.id)).map((r) => r.description),
      ).toEqual(["Second", "First"]);
    });

    it("replaceMilestones swaps the whole list, and an empty list clears it", async () => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id);

      const rows = await repository.replaceMilestones(db, ownerA.id, proposal.id, [
        { title: "Deposit", amount: 90000, invoiceTrigger: "on_due_date", dueOn: "2027-04-01" },
        { title: "Delivery", amount: 100000 },
      ]);
      expect(rows?.map((r) => [r.position, r.title, r.invoiceTrigger])).toEqual([
        [0, "Deposit", "on_due_date"],
        [1, "Delivery", "on_completion"],
      ]);

      expect(await repository.replaceMilestones(db, ownerA.id, proposal.id, [])).toEqual([]);
      expect(await repository.findMilestonesForOwner(ownerA.id, proposal.id)).toEqual([]);
    });
  });

  describe("transitionForOwner", () => {
    it("sends a draft when its status is in from", async () => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id);
      const link = testPublicLinks.issue();

      const row = await repository.transitionForOwner(
        db,
        ownerA.id,
        proposal.id,
        allowedFrom("send"),
        {
          status: "sent",
          revision: proposal.revision + 1,
          sentAt: new Date(),
          clientSnapshot: buildClientSnapshot(),
          senderSnapshot: buildSenderSnapshot(),
          publicTokenHash: link.hash,
          publicTokenCiphertext: link.ciphertext,
        },
      );

      expect(row).toMatchObject({ status: "sent", revision: 1, publicTokenHash: link.hash });
      expect(row?.clientSnapshot).toEqual(buildClientSnapshot());
    });

    it("returns null when the status isn't in from", async () => {
      const { proposal } = await insertSentProposal(db, ownerA.id, clientA.id);

      const row = await repository.transitionForOwner(
        db,
        ownerA.id,
        proposal.id,
        allowedFrom("send"),
        { status: "sent" },
      );

      expect(row).toBeNull();
    });

    it("revises a sent proposal back to draft and revokes its token", async () => {
      const { proposal } = await insertSentProposal(db, ownerA.id, clientA.id);

      const row = await repository.transitionForOwner(
        db,
        ownerA.id,
        proposal.id,
        allowedFrom("revise"),
        { status: "draft", publicTokenRevokedAt: new Date(), viewedAt: null, expiresAt: null },
      );

      expect(row).toMatchObject({ status: "draft", revision: 1 });
      expect(row?.publicTokenRevokedAt).toBeInstanceOf(Date);
    });
  });

  describe("deleteDraftForOwner", () => {
    it("deletes a never-sent draft with its lines and milestones", async () => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id);

      expect(await repository.deleteDraftForOwner(db, ownerA.id, proposal.id)).toBe(true);
      expect(await db.$count(proposals)).toBe(0);
      expect(await db.$count(proposalLineItems)).toBe(0);
      expect(await db.$count(proposalMilestones)).toBe(0);
    });

    it("keeps a draft that was sent before, and a sent proposal", async () => {
      const { proposal: revised } = await insertProposal(db, ownerA.id, clientA.id, {
        revision: 1,
      });
      const { proposal: sent } = await insertSentProposal(db, ownerA.id, clientA.id);

      expect(await repository.deleteDraftForOwner(db, ownerA.id, revised.id)).toBe(false);
      expect(await repository.deleteDraftForOwner(db, ownerA.id, sent.id)).toBe(false);
      expect(await db.$count(proposals)).toBe(2);
    });
  });

  describe("system reads", () => {
    it("findByIdForSystem reads any owner's proposal", async () => {
      const { proposal } = await insertProposal(db, ownerB.id, clientB.id);

      expect(await repository.findByIdForSystem(proposal.id)).toEqual(proposal);
      expect(await repository.findByIdForSystem(UNKNOWN_ID)).toBeNull();
    });

    it("findByTokenHash finds the proposal behind a token", async () => {
      const { proposal, token } = await insertSentProposal(db, ownerA.id, clientA.id);

      expect(await repository.findByTokenHash(testPublicLinks.hashToken(token))).toEqual(proposal);
      expect(await repository.findByTokenHash("0".repeat(64))).toBeNull();
    });
  });

  describe("ownership isolation", () => {
    it("every owner-scoped method ignores owner B", async () => {
      const { proposal, lines, milestones } = await insertProposal(db, ownerA.id, clientA.id);
      const id = proposal.id;

      expect(await repository.findByIdForOwner(ownerB.id, id)).toBeNull();
      expect(await db.transaction((tx) => repository.lockForOwner(tx, ownerB.id, id))).toBeNull();
      expect(
        await repository.updateDraftForOwner(db, ownerB.id, id, { title: "Hijack" }),
      ).toBeNull();
      expect(await repository.replaceLineItems(db, ownerB.id, id, [])).toBeNull();
      expect(await repository.replaceMilestones(db, ownerB.id, id, [])).toBeNull();
      expect(await repository.findLineItemsForOwner(ownerB.id, id)).toEqual([]);
      expect(await repository.findMilestonesForOwner(ownerB.id, id)).toEqual([]);
      expect(
        await repository.transitionForOwner(db, ownerB.id, id, allowedFrom("edit"), {
          status: "draft",
        }),
      ).toBeNull();
      expect(await repository.deleteDraftForOwner(db, ownerB.id, id)).toBe(false);

      expect(await repository.findByIdForOwner(ownerA.id, id)).toEqual(proposal);
      expect(await repository.findLineItemsForOwner(ownerA.id, id)).toEqual(lines);
      expect(await repository.findMilestonesForOwner(ownerA.id, id)).toEqual(milestones);
    });

    it("unknown ids read as null", async () => {
      expect(await repository.findByIdForOwner(ownerA.id, UNKNOWN_ID)).toBeNull();
      expect(await repository.replaceLineItems(db, ownerA.id, UNKNOWN_ID, [])).toBeNull();
    });
  });

  describe("lockForOwner", () => {
    it("makes a second locker wait for the first to commit", async () => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id);
      const order: string[] = [];
      let locked!: () => void;
      const firstHasLock = new Promise<void>((resolve) => {
        locked = resolve;
      });

      const first = db.transaction(async (tx) => {
        await repository.lockForOwner(tx, ownerA.id, proposal.id);
        locked();
        await tx.execute(sql`select pg_sleep(0.2)`);
        await repository.updateDraftForOwner(tx, ownerA.id, proposal.id, { title: "First" });
        order.push("first committed");
      });

      await firstHasLock;
      const second = db.transaction(async (tx) => {
        const row = await repository.lockForOwner(tx, ownerA.id, proposal.id);
        order.push("second locked");
        return row;
      });

      const [, seen] = await Promise.all([first, second]);

      expect(order).toEqual(["first committed", "second locked"]);
      expect(seen?.title).toBe("First");
    });
  });

  describe("owner deletion", () => {
    // TRD §9 row 22
    it("takes the owner's proposals, lines, milestones, sequences and activity, nobody else's", async () => {
      const { proposal: draft } = await insertProposal(db, ownerA.id, clientA.id);
      const { token } = await insertSentProposal(db, ownerA.id, clientA.id);
      const { proposal: other } = await insertProposal(db, ownerB.id, clientB.id);
      await db.insert(documentSequences).values([
        { ownerId: ownerA.id, kind: "proposal", lastValue: 2 },
        { ownerId: ownerB.id, kind: "proposal", lastValue: 1 },
      ]);
      await db.insert(activityEvents).values(
        [draft, other].map((p) => ({
          ownerId: p.ownerId,
          subjectType: "proposal" as const,
          subjectId: p.id,
          action: "proposal.created",
          actor: "owner" as const,
          occurredAt: new Date(),
        })),
      );

      await db.delete(users).where(eq(users.id, ownerA.id));

      expect(await db.$count(proposals)).toBe(1);
      expect(await db.$count(proposalLineItems, eq(proposalLineItems.ownerId, ownerA.id))).toBe(0);
      expect(await db.$count(proposalMilestones, eq(proposalMilestones.ownerId, ownerA.id))).toBe(
        0,
      );
      expect(await db.$count(documentSequences, eq(documentSequences.ownerId, ownerA.id))).toBe(0);
      expect(await db.$count(activityEvents, eq(activityEvents.ownerId, ownerA.id))).toBe(0);
      expect(await repository.findByTokenHash(testPublicLinks.hashToken(token))).toBeNull();
      expect(await repository.findByIdForOwner(ownerB.id, other.id)).toEqual(other);
      expect(await db.$count(documentSequences)).toBe(1);
      expect(await db.$count(activityEvents)).toBe(1);
    });
  });
});
