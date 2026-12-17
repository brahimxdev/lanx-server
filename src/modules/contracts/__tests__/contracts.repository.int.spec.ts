import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getPgError, PgErrorCode } from "@/core/database/errors/pg-errors.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { users, type UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  buildContract,
  buildContractClientSnapshot,
  buildContractSenderSnapshot,
  buildScheduleItems,
  insertContract,
  insertSentContract,
} from "../../../../test/factories/contracts.js";
import { insertReadyFile } from "../../../../test/factories/files.js";
import { insertProposal, testPublicLinks } from "../../../../test/factories/proposals.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { ContractsRepository, type NewContractSignature } from "../contracts.repository.js";
import { contractSignatures, contracts } from "../contracts.tables.js";
import { CONSENT_VERSION } from "../domain/consent.js";
import { allowedFrom } from "../domain/contract-status.js";

const UNKNOWN_ID = "0193b3f4-0000-7000-8000-000000000000";
const HASH = "a".repeat(64);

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

describe("ContractsRepository", () => {
  let db: TestDatabase;
  let repository: ContractsRepository;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let clientB: ClientRow;

  const signature = (
    contractId: string,
    overrides: Partial<NewContractSignature> = {},
  ): NewContractSignature => ({
    ownerId: ownerA.id,
    contractId,
    revision: 1,
    party: "client",
    signerName: "Ada Obi",
    signerEmail: "ada@acme.example",
    signedAt: new Date(),
    ip: "2001:db8::1",
    userAgent: "Mozilla/5.0",
    consentVersion: CONSENT_VERSION,
    contentHash: HASH,
    ...overrides,
  });

  beforeAll(() => {
    db = connectTestDatabase();
    repository = new ContractsRepository(db);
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
        number: "CON-0001",
        title: "Brand refresh agreement",
        currency: "USD",
      });

      expect(row.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(row).toMatchObject({
        status: "draft",
        revision: 0,
        proposalId: null,
        billingType: "fixed",
        totalAmount: 0,
        taxRateBps: 0,
        milestoneSchedule: [],
        clientSnapshot: null,
        senderSnapshot: null,
        contentHash: null,
        publicTokenHash: null,
        signedPdfFileId: null,
      });
    });

    it("round-trips the schedule and big amounts", async () => {
      const row = await repository.insert(
        db,
        buildContract(ownerA.id, clientA.id, { totalAmount: 900_000_000_000_000 }),
      );
      expect(row.totalAmount).toBe(900_000_000_000_000);
      expect(row.milestoneSchedule).toEqual(buildScheduleItems());
    });

    it("refuses an unknown owner, client or proposal", async () => {
      for (const data of [
        buildContract(UNKNOWN_ID, clientA.id),
        buildContract(ownerA.id, UNKNOWN_ID),
        buildContract(ownerA.id, clientA.id, { proposalId: UNKNOWN_ID }),
      ]) {
        const err = await repository.insert(db, data).catch((error: unknown) => error);
        expect(getPgError(err)?.code).toBe(PgErrorCode.ForeignKeyViolation);
      }
    });
  });

  describe("unique indexes", () => {
    it("numbers are unique per owner, not globally", async () => {
      await repository.insert(db, buildContract(ownerA.id, clientA.id, { number: "CON-0001" }));
      await repository.insert(db, buildContract(ownerB.id, clientB.id, { number: "CON-0001" }));

      await expectUnique(
        repository.insert(db, buildContract(ownerA.id, clientA.id, { number: "CON-0001" })),
        "contracts_owner_number_key",
      );
    });

    it("token hashes are unique across owners and many drafts have none", async () => {
      const { contract } = await insertSentContract(db, ownerA.id, clientA.id);
      await insertContract(db, ownerA.id, clientA.id);
      await insertContract(db, ownerA.id, clientA.id);

      await expectUnique(
        insertSentContract(db, ownerB.id, clientB.id, {
          publicTokenHash: contract.publicTokenHash,
        }),
        "contracts_public_token_hash_key",
      );
    });

    it("a proposal becomes at most one contract, across owners, and many have none", async () => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id);
      await insertContract(db, ownerA.id, clientA.id, { proposalId: proposal.id });
      await insertContract(db, ownerA.id, clientA.id);
      await insertContract(db, ownerA.id, clientA.id);

      await expectUnique(
        insertContract(db, ownerA.id, clientA.id, { proposalId: proposal.id }),
        "contracts_proposal_id_key",
      );
      await expectUnique(
        insertContract(db, ownerB.id, clientB.id, { proposalId: proposal.id }),
        "contracts_proposal_id_key",
      );
    });

    it("one signature per party per revision; the same party can sign revision 1 and 2", async () => {
      const { contract } = await insertSentContract(db, ownerA.id, clientA.id);

      await expectUnique(
        repository.insertSignature(db, signature(contract.id, { party: "owner" })),
        "contract_signatures_contract_revision_party_key",
      );
      await repository.insertSignature(db, signature(contract.id, { party: "client" }));
      await repository.insertSignature(db, signature(contract.id, { party: "owner", revision: 2 }));
      await repository.insertSignature(
        db,
        signature(contract.id, { party: "client", revision: 2 }),
      );

      expect(await db.$count(contractSignatures)).toBe(4);
    });
  });

  describe("contracts checks", () => {
    const insertWith = (overrides: Parameters<typeof insertContract>[3]) =>
      insertContract(db, ownerA.id, clientA.id, overrides);

    it.each([
      ["number", { number: "C".repeat(21) }],
      ["title", { title: "" }],
      ["title", { title: "a".repeat(201) }],
      ["scope", { scope: "a".repeat(120001) }],
      ["terms", { terms: "a".repeat(10001) }],
      ["void_reason", { voidReason: "a".repeat(1001) }],
    ])("rejects a bad %s length", async (column, overrides) => {
      await expectCheck(insertWith(overrides), `contracts_${column}_length_check`);
    });

    it("accepts every bounded text at its limit", async () => {
      const row = await insertWith({
        number: "C".repeat(20),
        title: "a".repeat(200),
        scope: "a".repeat(120000),
        terms: "a".repeat(10000),
        status: "void",
        voidedAt: new Date(),
        voidReason: "a".repeat(1000),
      });
      expect(row.scope).toHaveLength(120000);
    });

    it.each([
      ["contracts_currency_check", { currency: "usd" }],
      ["contracts_tax_rate_bps_check", { taxRateBps: 10001 }],
      ["contracts_tax_rate_bps_check", { taxRateBps: -1 }],
      ["contracts_revision_check", { revision: -1 }],
      ["contracts_total_amount_check", { totalAmount: -1 }],
      ["contracts_public_token_hash_check", { publicTokenHash: "A".repeat(64) }],
      ["contracts_public_token_hash_check", { publicTokenHash: "a".repeat(63) }],
      ["contracts_draft_check", { contentHash: HASH }],
      ["contracts_signed_check", { signedAt: new Date() }],
      ["contracts_void_check", { voidedAt: new Date() }],
      ["contracts_void_check", { status: "void" as const }],
    ])("%s rejects %o on a draft", async (constraint, overrides) => {
      await expectCheck(insertWith(overrides), constraint);
    });

    it("contracts_content_hash_check rejects a malformed hash", async () => {
      await expectCheck(
        insertSentContract(db, ownerA.id, clientA.id, { contentHash: "G".repeat(64) }),
        "contracts_content_hash_check",
      );
    });

    it.each([
      ["no sent_at", { sentAt: null }],
      ["no client snapshot", { clientSnapshot: null }],
      ["no sender snapshot", { senderSnapshot: null }],
      ["no content hash", { contentHash: null }],
      ["no token hash", { publicTokenHash: null }],
      ["no token ciphertext", { publicTokenCiphertext: null }],
      ["a revoked token", { publicTokenRevokedAt: new Date() }],
      ["revision 0", { revision: 0 }],
    ])("contracts_sent_check rejects a sent contract with %s", async (_label, overrides) => {
      await expectCheck(
        insertSentContract(db, ownerA.id, clientA.id, overrides),
        "contracts_sent_check",
      );
    });

    it("contracts_sent_check applies to signed, not to void", async () => {
      await expectCheck(
        insertWith({ status: "signed", signedAt: new Date() }),
        "contracts_sent_check",
      );
      const voided = await insertWith({
        status: "void",
        voidedAt: new Date(),
        revision: 1,
        publicTokenRevokedAt: new Date(),
      });
      expect(voided.status).toBe("void");
    });

    it("contracts_signed_check needs signed_at when signed", async () => {
      await expectCheck(
        insertSentContract(db, ownerA.id, clientA.id, { status: "signed" }),
        "contracts_signed_check",
      );
    });

    it("contracts_pdf_check allows a PDF only on a signed contract", async () => {
      const file = await insertReadyFile(db, ownerA.id);

      await expectCheck(
        insertSentContract(db, ownerA.id, clientA.id, { signedPdfFileId: file.id }),
        "contracts_pdf_check",
      );
      const { contract } = await insertSentContract(db, ownerA.id, clientA.id, {
        status: "signed",
        signedAt: new Date(),
        signedPdfFileId: file.id,
      });
      expect(contract.signedPdfFileId).toBe(file.id);
    });

    it("stores a sent contract with its snapshots", async () => {
      const { contract } = await insertSentContract(db, ownerA.id, clientA.id);
      expect(contract.clientSnapshot).toEqual(buildContractClientSnapshot());
      expect(contract.senderSnapshot).toEqual(buildContractSenderSnapshot());
      expect(contract.contentHash).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe("contract_signatures checks", () => {
    const insertSig = async (overrides: Partial<NewContractSignature>) => {
      const contract = await insertContract(db, ownerA.id, clientA.id);
      return repository.insertSignature(db, signature(contract.id, overrides));
    };

    it.each([
      ["contract_signatures_revision_check", { revision: 0 }],
      ["contract_signatures_signer_name_length_check", { signerName: "" }],
      ["contract_signatures_signer_name_length_check", { signerName: "a".repeat(201) }],
      ["contract_signatures_signer_email_length_check", { signerEmail: "a".repeat(321) }],
      ["contract_signatures_user_agent_length_check", { userAgent: "a".repeat(513) }],
      ["contract_signatures_consent_version_length_check", { consentVersion: "a".repeat(33) }],
      ["contract_signatures_content_hash_check", { contentHash: "A".repeat(64) }],
    ])("%s rejects %o", async (constraint, overrides) => {
      await expectCheck(insertSig(overrides), constraint);
    });

    it("stores a signature with an inet and no optional evidence", async () => {
      const row = await insertSig({ ip: null, userAgent: null });
      expect(row).toMatchObject({ ip: null, userAgent: null, party: "client" });
      expect((await insertSig({ ip: "203.0.113.9" })).ip).toBe("203.0.113.9");
    });

    it("rejects a malformed IP", async () => {
      const err = await insertSig({ ip: "not-an-ip" }).catch((error: unknown) => error);
      expect(getPgError(err)?.code).toBe("22P02");
    });
  });

  describe("draft writes", () => {
    it("updateDraftForOwner updates a draft and bumps updated_at", async () => {
      const contract = await insertContract(db, ownerA.id, clientA.id, {
        updatedAt: new Date(Date.now() - 60_000),
      });

      const row = await repository.updateDraftForOwner(db, ownerA.id, contract.id, {
        title: "Agreement v2",
        milestoneSchedule: [],
      });

      expect(row).toMatchObject({ title: "Agreement v2", milestoneSchedule: [] });
      expect(row!.updatedAt.getTime()).toBeGreaterThan(contract.updatedAt.getTime());
    });

    it("updateDraftForOwner leaves a sent contract alone", async () => {
      const { contract } = await insertSentContract(db, ownerA.id, clientA.id);

      expect(
        await repository.updateDraftForOwner(db, ownerA.id, contract.id, { title: "X" }),
      ).toBeNull();
    });
  });

  describe("transitionForOwner", () => {
    it("sends a draft when its status is in from", async () => {
      const contract = await insertContract(db, ownerA.id, clientA.id);
      const link = testPublicLinks.issue();

      const row = await repository.transitionForOwner(
        db,
        ownerA.id,
        contract.id,
        allowedFrom("send"),
        {
          status: "sent",
          revision: contract.revision + 1,
          sentAt: new Date(),
          clientSnapshot: buildContractClientSnapshot(),
          senderSnapshot: buildContractSenderSnapshot(),
          contentHash: HASH,
          publicTokenHash: link.hash,
          publicTokenCiphertext: link.ciphertext,
        },
      );

      expect(row).toMatchObject({ status: "sent", revision: 1, contentHash: HASH });
    });

    it("returns null when the status isn't in from", async () => {
      const { contract } = await insertSentContract(db, ownerA.id, clientA.id);

      expect(
        await repository.transitionForOwner(db, ownerA.id, contract.id, allowedFrom("send"), {
          status: "sent",
        }),
      ).toBeNull();
    });

    it("revises a sent contract back to draft, keeping its signatures", async () => {
      const { contract } = await insertSentContract(db, ownerA.id, clientA.id);

      const row = await repository.transitionForOwner(
        db,
        ownerA.id,
        contract.id,
        allowedFrom("revise"),
        { status: "draft", publicTokenRevokedAt: new Date(), contentHash: null, viewedAt: null },
      );

      expect(row).toMatchObject({ status: "draft", revision: 1, contentHash: null });
      expect(await repository.findSignaturesForOwner(ownerA.id, contract.id, 1)).toHaveLength(1);
    });
  });

  describe("deleteDraftForOwner", () => {
    it("deletes a never-sent manual draft", async () => {
      const contract = await insertContract(db, ownerA.id, clientA.id);

      expect(await repository.deleteDraftForOwner(db, ownerA.id, contract.id)).toBe(true);
      expect(await db.$count(contracts)).toBe(0);
    });

    it("keeps a draft sent before, a draft from a proposal, and a sent contract", async () => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id);
      const revised = await insertContract(db, ownerA.id, clientA.id, { revision: 1 });
      const drafted = await insertContract(db, ownerA.id, clientA.id, { proposalId: proposal.id });
      const { contract: sent } = await insertSentContract(db, ownerA.id, clientA.id);

      for (const contract of [revised, drafted, sent]) {
        expect(await repository.deleteDraftForOwner(db, ownerA.id, contract.id)).toBe(false);
      }
      expect(await db.$count(contracts)).toBe(3);
    });
  });

  describe("signatures", () => {
    it("findSignaturesForOwner returns one revision's signatures in signing order", async () => {
      const { contract, signature: ownerSig } = await insertSentContract(db, ownerA.id, clientA.id);
      const clientSig = await repository.insertSignature(
        db,
        signature(contract.id, { signedAt: new Date(ownerSig.signedAt.getTime() + 1000) }),
      );
      await repository.insertSignature(db, signature(contract.id, { revision: 2, party: "owner" }));

      expect(await repository.findSignaturesForOwner(ownerA.id, contract.id, 1)).toEqual([
        ownerSig,
        clientSig,
      ]);
      expect(await repository.findSignaturesForOwner(ownerA.id, contract.id, 3)).toEqual([]);
    });
  });

  describe("system reads", () => {
    it("findByIdForSystem reads any owner's contract", async () => {
      const contract = await insertContract(db, ownerB.id, clientB.id);

      expect(await repository.findByIdForSystem(contract.id)).toEqual(contract);
      expect(await repository.findByIdForSystem(UNKNOWN_ID)).toBeNull();
    });
  });

  describe("ownership isolation", () => {
    it("every owner-scoped method ignores owner B", async () => {
      const { contract, signature: ownerSig } = await insertSentContract(db, ownerA.id, clientA.id);
      const draft = await insertContract(db, ownerA.id, clientA.id);

      expect(await repository.findByIdForOwner(ownerB.id, contract.id)).toBeNull();
      expect(
        await db.transaction((tx) => repository.lockForOwner(tx, ownerB.id, contract.id)),
      ).toBeNull();
      expect(
        await repository.updateDraftForOwner(db, ownerB.id, draft.id, { title: "Hijack" }),
      ).toBeNull();
      expect(
        await repository.transitionForOwner(db, ownerB.id, contract.id, allowedFrom("void"), {
          status: "void",
          voidedAt: new Date(),
          publicTokenRevokedAt: new Date(),
        }),
      ).toBeNull();
      expect(await repository.deleteDraftForOwner(db, ownerB.id, draft.id)).toBe(false);
      expect(await repository.findSignaturesForOwner(ownerB.id, contract.id, 1)).toEqual([]);

      expect(await repository.findByIdForOwner(ownerA.id, contract.id)).toEqual(contract);
      expect(await repository.findByIdForOwner(ownerA.id, draft.id)).toEqual(draft);
      expect(await repository.findSignaturesForOwner(ownerA.id, contract.id, 1)).toEqual([
        ownerSig,
      ]);
    });

    it("unknown ids read as null", async () => {
      expect(await repository.findByIdForOwner(ownerA.id, UNKNOWN_ID)).toBeNull();
      expect(
        await db.transaction((tx) => repository.lockForOwner(tx, ownerA.id, UNKNOWN_ID)),
      ).toBeNull();
    });
  });

  describe("lockForOwner", () => {
    it("makes a second locker wait for the first to commit", async () => {
      const contract = await insertContract(db, ownerA.id, clientA.id);
      const order: string[] = [];
      let locked!: () => void;
      const firstHasLock = new Promise<void>((resolve) => {
        locked = resolve;
      });

      const first = db.transaction(async (tx) => {
        await repository.lockForOwner(tx, ownerA.id, contract.id);
        locked();
        await tx.execute(sql`select pg_sleep(0.2)`);
        await repository.updateDraftForOwner(tx, ownerA.id, contract.id, { title: "First" });
        order.push("first committed");
      });

      await firstHasLock;
      const second = db.transaction(async (tx) => {
        const row = await repository.lockForOwner(tx, ownerA.id, contract.id);
        order.push("second locked");
        return row;
      });

      const [, seen] = await Promise.all([first, second]);

      expect(order).toEqual(["first committed", "second locked"]);
      expect(seen?.title).toBe("First");
    });
  });

  describe("owner deletion", () => {
    it("takes the owner's contracts and signatures, nobody else's", async () => {
      await insertSentContract(db, ownerA.id, clientA.id, {
        status: "signed",
        signedAt: new Date(),
      });
      await insertContract(db, ownerA.id, clientA.id);
      const { contract: other } = await insertSentContract(db, ownerB.id, clientB.id);

      await db.delete(users).where(eq(users.id, ownerA.id));

      expect(await db.$count(contracts)).toBe(1);
      expect(await db.$count(contractSignatures, eq(contractSignatures.ownerId, ownerA.id))).toBe(
        0,
      );
      expect(await db.$count(contractSignatures)).toBe(1);
      expect(await repository.findByIdForOwner(ownerB.id, other.id)).toEqual(other);
    });
  });
});
