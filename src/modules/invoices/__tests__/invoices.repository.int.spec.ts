import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getPgError, PgErrorCode } from "@/core/database/errors/pg-errors.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { users, type UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertReadyFile } from "../../../../test/factories/files.js";
import {
  buildInvoice,
  buildInvoiceLines,
  insertInvoice,
  insertOpenInvoice,
  insertPaidInvoice,
  insertVoidInvoice,
} from "../../../../test/factories/invoices.js";
import { insertProject } from "../../../../test/factories/projects.js";
import {
  buildClientSnapshot,
  buildSenderSnapshot,
  testPublicLinks,
} from "../../../../test/factories/proposals.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { allowedFrom } from "../domain/invoice-status.js";
import { InvoicesRepository, type NewInvoiceLine } from "../invoices.repository.js";
import { clientSnapshotSchema, senderSnapshotSchema } from "../invoices.schemas.js";
import { invoiceLineItems, invoices, type NewInvoiceLineItemRow } from "../invoices.tables.js";

const UNKNOWN_ID = "0193b3f4-0000-7000-8000-000000000000";
const HASH = "a".repeat(64);

const MILESTONE_LINE: NewInvoiceLine = {
  kind: "milestone",
  description: "Design",
  quantity: "1.000",
  unitAmount: 50000,
  amount: 50000,
};

const customLine = (description: string) => ({
  description,
  quantity: "2.000",
  unitAmount: 1500,
  amount: 3000,
});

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

describe("InvoicesRepository", () => {
  let db: TestDatabase;
  let repository: InvoicesRepository;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let clientB: ClientRow;

  beforeAll(() => {
    db = connectTestDatabase();
    repository = new InvoicesRepository(db);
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
        number: "INV-0001",
        currency: "USD",
      });

      expect(row.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(row).toMatchObject({
        status: "draft",
        projectId: null,
        discount: 0,
        taxRateBps: 0,
        subtotal: 0,
        tax: 0,
        total: 0,
        amountPaid: 0,
        amountDue: 0,
        dueOn: null,
        notes: null,
        publicTokenHash: null,
        pdfFileId: null,
      });
    });

    it("refuses an unknown owner, client or project", async () => {
      for (const data of [
        buildInvoice(UNKNOWN_ID, clientA.id),
        buildInvoice(ownerA.id, UNKNOWN_ID),
        buildInvoice(ownerA.id, clientA.id, { projectId: UNKNOWN_ID }),
      ]) {
        const err = await repository.insert(db, data).catch((error: unknown) => error);
        expect(getPgError(err)?.code).toBe(PgErrorCode.ForeignKeyViolation);
      }
    });
  });

  describe("factories", () => {
    it("insert one row per status", async () => {
      const inserted = [
        await insertInvoice(db, ownerA.id, clientA.id),
        await insertOpenInvoice(db, ownerA.id, clientA.id),
        await insertPaidInvoice(db, ownerA.id, clientA.id),
        await insertVoidInvoice(db, ownerA.id, clientA.id),
      ];

      expect(inserted.map(({ invoice }) => invoice.status)).toEqual([
        "draft",
        "open",
        "paid",
        "void",
      ]);
      for (const { lines } of inserted) expect(lines).toHaveLength(2);
    });

    it("store snapshots in the schemas' shapes", async () => {
      const { invoice } = await insertOpenInvoice(db, ownerA.id, clientA.id);

      expect(clientSnapshotSchema.parse(invoice.clientSnapshot)).toEqual(invoice.clientSnapshot);
      expect(senderSnapshotSchema.parse(invoice.senderSnapshot)).toEqual(invoice.senderSnapshot);
    });
  });

  describe("unique indexes", () => {
    it("allows a number for two owners and refuses it twice for one", async () => {
      await repository.insert(db, buildInvoice(ownerA.id, clientA.id, { number: "INV-0001" }));
      await repository.insert(db, buildInvoice(ownerB.id, clientB.id, { number: "INV-0001" }));

      await expectUnique(
        repository.insert(db, buildInvoice(ownerA.id, clientA.id, { number: "INV-0001" })),
        "invoices_owner_number_key",
      );
    });

    it("token hashes are unique across owners and many drafts have none", async () => {
      const { invoice } = await insertOpenInvoice(db, ownerA.id, clientA.id);
      await insertInvoice(db, ownerA.id, clientA.id);
      await insertInvoice(db, ownerA.id, clientA.id);

      await expectUnique(
        insertOpenInvoice(db, ownerB.id, clientB.id, { publicTokenHash: invoice.publicTokenHash }),
        "invoices_public_token_hash_key",
      );
    });
  });

  describe("invoices checks", () => {
    const insertDraft = (overrides: Parameters<typeof insertInvoice>[3]) =>
      insertInvoice(db, ownerA.id, clientA.id, overrides);
    const insertOpen = (overrides: Parameters<typeof insertInvoice>[3]) =>
      insertOpenInvoice(db, ownerA.id, clientA.id, overrides);
    const insertPaid = (overrides: Parameters<typeof insertInvoice>[3]) =>
      insertPaidInvoice(db, ownerA.id, clientA.id, overrides);
    const insertVoid = (overrides: Parameters<typeof insertInvoice>[3]) =>
      insertVoidInvoice(db, ownerA.id, clientA.id, overrides);

    it.each([
      ["invoices_number_length_check", { number: "I".repeat(21) }],
      ["invoices_notes_length_check", { notes: "a".repeat(5001) }],
      ["invoices_void_reason_length_check", { voidReason: "a".repeat(1001) }],
      ["invoices_currency_check", { currency: "usd" }],
      ["invoices_tax_rate_bps_check", { taxRateBps: -1 }],
      ["invoices_tax_rate_bps_check", { taxRateBps: 10001 }],
      ["invoices_amounts_check", { discount: -1, total: 214251, amountDue: 214251 }],
      ["invoices_amounts_check", { subtotal: -1, discount: 0, tax: 1, total: 0, amountDue: 0 }],
      ["invoices_amounts_check", { tax: -1, total: 189999, amountDue: 189999 }],
      ["invoices_amounts_check", { discount: 200001, total: 14249, amountDue: 14249 }],
      ["invoices_amounts_check", { total: 204251, amountDue: 204251 }],
      ["invoices_balance_check", { amountDue: 204249 }],
      ["invoices_unpaid_check", { amountPaid: 1, amountDue: 204249 }],
      ["invoices_draft_check", { sentAt: new Date() }],
      ["invoices_draft_check", { publicTokenHash: HASH }],
      ["invoices_paid_check", { paidAt: new Date() }],
      ["invoices_void_check", { voidedAt: new Date() }],
    ])("%s rejects %o on a draft", async (constraint, overrides) => {
      await expectCheck(insertDraft(overrides), constraint);
    });

    it.each(["A".repeat(64), "a".repeat(63)])(
      "invoices_public_token_hash_check rejects %s",
      async (publicTokenHash) => {
        await expectCheck(insertOpen({ publicTokenHash }), "invoices_public_token_hash_check");
      },
    );

    it("invoices_draft_check rejects a PDF on a draft", async () => {
      const file = await insertReadyFile(db, ownerA.id);

      await expectCheck(insertDraft({ pdfFileId: file.id }), "invoices_draft_check");
      const { invoice } = await insertOpen({ pdfFileId: file.id });
      expect(invoice.pdfFileId).toBe(file.id);
    });

    it.each([
      ["below zero", { amountPaid: -1, amountDue: 204251 }],
      ["over the total", { amountPaid: 204251, amountDue: -1 }],
    ])("invoices_balance_check rejects an amount paid %s", async (_label, overrides) => {
      await expectCheck(insertOpen(overrides), "invoices_balance_check");
    });

    it("invoices_unpaid_check rejects a void invoice with a payment", async () => {
      await expectCheck(insertVoid({ amountPaid: 1, amountDue: 204249 }), "invoices_unpaid_check");
    });

    it.each([
      ["no sent_at", { sentAt: null }],
      ["no due date", { dueOn: null }],
      ["no client snapshot", { clientSnapshot: null }],
      ["no sender snapshot", { senderSnapshot: null }],
      ["no token hash", { publicTokenHash: null }],
      ["no token ciphertext", { publicTokenCiphertext: null }],
    ])("invoices_sent_check rejects open, paid and void with %s", async (_label, overrides) => {
      await expectCheck(insertOpen(overrides), "invoices_sent_check");
      await expectCheck(insertPaid(overrides), "invoices_sent_check");
      await expectCheck(insertVoid(overrides), "invoices_sent_check");
    });

    // An open or paid zero total may fail invoices_paid_check first; only void isolates this one.
    it("invoices_sent_check rejects a zero total", async () => {
      await expectCheck(
        insertVoid({ subtotal: 0, discount: 0, tax: 0, total: 0, amountDue: 0 }),
        "invoices_sent_check",
      );
    });

    it("invoices_paid_check ties paid to paid_at and a settled balance", async () => {
      await expectCheck(insertPaid({ paidAt: null }), "invoices_paid_check");
      await expectCheck(insertPaid({ amountPaid: 204249, amountDue: 1 }), "invoices_paid_check");
      await expectCheck(insertOpen({ amountPaid: 204250, amountDue: 0 }), "invoices_paid_check");
      await expectCheck(insertOpen({ paidAt: new Date() }), "invoices_paid_check");
    });

    it("invoices_void_check ties void to voided_at and a revoked link", async () => {
      await expectCheck(insertVoid({ voidedAt: null }), "invoices_void_check");
      await expectCheck(insertVoid({ publicTokenRevokedAt: null }), "invoices_void_check");
      await expectCheck(insertOpen({ voidedAt: new Date() }), "invoices_void_check");
    });

    it("accepts bounded text at its limit and a zero-total draft", async () => {
      const { invoice } = await insertVoid({
        number: "I".repeat(20),
        notes: "a".repeat(5000),
        voidReason: "a".repeat(1000),
      });
      expect(invoice.notes).toHaveLength(5000);
      await insertDraft({ discount: 200000, tax: 0, total: 0, amountDue: 0 });
    });

    it("accepts a partly paid open invoice", async () => {
      const { invoice } = await insertOpen({ amountPaid: 4250, amountDue: 200000 });
      expect(invoice).toMatchObject({ status: "open", amountPaid: 4250, amountDue: 200000 });
    });
  });

  describe("invoice_line_items constraints", () => {
    const insertLine = async (overrides: Partial<NewInvoiceLineItemRow>) => {
      const { invoice } = await insertInvoice(db, ownerA.id, clientA.id, {}, { lines: [] });
      return db.insert(invoiceLineItems).values({
        kind: "custom",
        position: 0,
        ...customLine("Stock photos"),
        ...overrides,
        ownerId: ownerA.id,
        invoiceId: invoice.id,
      });
    };

    it.each<[string, Partial<NewInvoiceLineItemRow>]>([
      ["invoice_line_items_position_check", { position: -1 }],
      ["invoice_line_items_position_check", { position: 100 }],
      ["invoice_line_items_description_length_check", { description: "" }],
      ["invoice_line_items_description_length_check", { description: "a".repeat(1001) }],
      ["invoice_line_items_quantity_check", { quantity: "0" }],
      ["invoice_line_items_amounts_check", { unitAmount: -1 }],
      ["invoice_line_items_amounts_check", { amount: -1 }],
      ["invoice_line_items_milestone_check", { ...MILESTONE_LINE, position: 1 }],
      ["invoice_line_items_milestone_check", { ...MILESTONE_LINE, quantity: "2" }],
    ])("%s rejects %o", async (constraint, overrides) => {
      await expectCheck(insertLine(overrides), constraint);
    });

    it("one line per position in an invoice", async () => {
      const { invoice } = await insertInvoice(db, ownerA.id, clientA.id);

      await expectUnique(
        repository.insertLines(db, ownerA.id, invoice.id, buildInvoiceLines()),
        "invoice_line_items_invoice_position_key",
      );
    });

    // Both milestone lines must sit at position 0, so the position index would reject them first.
    it("one milestone line per invoice", async () => {
      const { invoice } = await insertInvoice(
        db,
        ownerA.id,
        clientA.id,
        {},
        { lines: [MILESTONE_LINE] },
      );

      await expectUnique(
        db.transaction(async (tx) => {
          await tx.execute(sql`drop index invoice_line_items_invoice_position_key`);
          await repository.insertLines(tx, ownerA.id, invoice.id, [MILESTONE_LINE]);
        }),
        "invoice_line_items_milestone_key",
      );
    });
  });

  describe("lines", () => {
    it("insertLines numbers lines from 0 in the given order", async () => {
      const { invoice } = await insertInvoice(db, ownerA.id, clientA.id, {}, { lines: [] });

      await repository.insertLines(db, ownerA.id, invoice.id, [
        MILESTONE_LINE,
        { kind: "custom", ...customLine("Stock photos") },
      ]);

      expect(await repository.findLinesForOwner(ownerA.id, invoice.id)).toMatchObject([
        { position: 0, kind: "milestone", description: "Design" },
        { position: 1, kind: "custom", description: "Stock photos", quantity: "2.000" },
      ]);
      expect(await repository.insertLines(db, ownerA.id, invoice.id, [])).toEqual([]);
    });

    it("replaceCustomLines replaces every line of a custom invoice from position 0", async () => {
      const { invoice } = await insertInvoice(db, ownerA.id, clientA.id);

      await repository.replaceCustomLines(db, ownerA.id, invoice.id, [customLine("Fonts")]);

      expect(await repository.findLinesForOwner(ownerA.id, invoice.id)).toMatchObject([
        { position: 0, kind: "custom", description: "Fonts" },
      ]);
      expect(await repository.replaceCustomLines(db, ownerA.id, invoice.id, [])).toEqual([]);
      expect(await repository.findLinesForOwner(ownerA.id, invoice.id)).toEqual([]);
    });

    it("replaceCustomLines keeps the milestone line and follows it", async () => {
      const { invoice, lines } = await insertInvoice(
        db,
        ownerA.id,
        clientA.id,
        {},
        { lines: [MILESTONE_LINE, { kind: "custom", ...customLine("Old") }] },
      );

      await repository.replaceCustomLines(db, ownerA.id, invoice.id, [
        customLine("Fonts"),
        customLine("Photos"),
      ]);

      const after = await repository.findLinesForOwner(ownerA.id, invoice.id);
      expect(after[0]).toEqual(lines[0]);
      expect(after.slice(1)).toMatchObject([
        { position: 1, kind: "custom", description: "Fonts" },
        { position: 2, kind: "custom", description: "Photos" },
      ]);
      expect(after).toHaveLength(3);
    });
  });

  describe("draft writes", () => {
    it("updateDraftForOwner updates a draft and bumps updated_at", async () => {
      const { invoice } = await insertInvoice(db, ownerA.id, clientA.id, {
        updatedAt: new Date(Date.now() - 60_000),
      });

      const row = await repository.updateDraftForOwner(db, ownerA.id, invoice.id, {
        notes: "Net 14",
        dueOn: "2027-01-14",
      });

      expect(row).toMatchObject({ notes: "Net 14", dueOn: "2027-01-14" });
      expect(row!.updatedAt.getTime()).toBeGreaterThan(invoice.updatedAt.getTime());
    });

    it("deleteDraftForOwner deletes a draft with its lines", async () => {
      const { invoice } = await insertInvoice(db, ownerA.id, clientA.id);

      expect(await repository.deleteDraftForOwner(db, ownerA.id, invoice.id)).toBe(true);
      expect(await db.$count(invoices)).toBe(0);
      expect(await db.$count(invoiceLineItems)).toBe(0);
    });

    it("leaves open, paid and void invoices alone", async () => {
      for (const insert of [insertOpenInvoice, insertPaidInvoice, insertVoidInvoice]) {
        const { invoice } = await insert(db, ownerA.id, clientA.id);

        expect(
          await repository.updateDraftForOwner(db, ownerA.id, invoice.id, { notes: "X" }),
        ).toBeNull();
        expect(await repository.deleteDraftForOwner(db, ownerA.id, invoice.id)).toBe(false);
        expect(await repository.findByIdForOwner(ownerA.id, invoice.id)).toEqual(invoice);
      }
    });
  });

  describe("transitionForOwner", () => {
    it("sends a draft when its status is in from", async () => {
      const { invoice } = await insertInvoice(db, ownerA.id, clientA.id);
      const link = testPublicLinks.issue();

      const row = await repository.transitionForOwner(
        db,
        ownerA.id,
        invoice.id,
        allowedFrom("send"),
        {
          status: "open",
          sentAt: new Date(),
          dueOn: "2027-01-14",
          clientSnapshot: buildClientSnapshot(),
          senderSnapshot: { ...buildSenderSnapshot(), logoFileId: null },
          publicTokenHash: link.hash,
          publicTokenCiphertext: link.ciphertext,
        },
      );

      expect(row).toMatchObject({ status: "open", dueOn: "2027-01-14" });
    });

    it("moves the balance with the status, both ways", async () => {
      const { invoice } = await insertOpenInvoice(db, ownerA.id, clientA.id);

      const paid = await repository.transitionForOwner(
        db,
        ownerA.id,
        invoice.id,
        allowedFrom("record_payment"),
        { status: "paid", amountPaid: invoice.total, amountDue: 0, paidAt: new Date() },
      );
      expect(paid).toMatchObject({ status: "paid", amountDue: 0 });

      const reopened = await repository.transitionForOwner(
        db,
        ownerA.id,
        invoice.id,
        allowedFrom("remove_payment"),
        { status: "open", amountPaid: 0, amountDue: invoice.total, paidAt: null },
      );
      expect(reopened).toMatchObject({ status: "open", amountPaid: 0, paidAt: null });
    });

    it("returns null when the status isn't in from", async () => {
      const { invoice } = await insertPaidInvoice(db, ownerA.id, clientA.id);

      expect(
        await repository.transitionForOwner(db, ownerA.id, invoice.id, allowedFrom("void"), {
          status: "void",
        }),
      ).toBeNull();
      expect(await repository.findByIdForOwner(ownerA.id, invoice.id)).toEqual(invoice);
    });
  });

  describe("ownership isolation", () => {
    it("every owner-scoped method ignores owner B", async () => {
      const { invoice: draft, lines } = await insertInvoice(db, ownerA.id, clientA.id);
      const { invoice: open } = await insertOpenInvoice(db, ownerA.id, clientA.id);

      expect(await repository.findByIdForOwner(ownerB.id, draft.id)).toBeNull();
      expect(await repository.findLinesForOwner(ownerB.id, draft.id)).toEqual([]);
      expect(
        await db.transaction((tx) => repository.lockForOwner(tx, ownerB.id, draft.id)),
      ).toBeNull();
      expect(await repository.insertLines(db, ownerB.id, draft.id, buildInvoiceLines())).toBeNull();
      expect(
        await repository.replaceCustomLines(db, ownerB.id, draft.id, [customLine("Hijack")]),
      ).toBeNull();
      expect(
        await repository.updateDraftForOwner(db, ownerB.id, draft.id, { notes: "Hijack" }),
      ).toBeNull();
      expect(
        await repository.transitionForOwner(db, ownerB.id, open.id, allowedFrom("void"), {
          status: "void",
          voidedAt: new Date(),
          publicTokenRevokedAt: new Date(),
        }),
      ).toBeNull();
      expect(await repository.deleteDraftForOwner(db, ownerB.id, draft.id)).toBe(false);

      expect(await repository.findByIdForOwner(ownerA.id, draft.id)).toEqual(draft);
      expect(await repository.findByIdForOwner(ownerA.id, open.id)).toEqual(open);
      expect(await repository.findLinesForOwner(ownerA.id, draft.id)).toEqual(lines);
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
      const { invoice } = await insertInvoice(db, ownerA.id, clientA.id);
      const order: string[] = [];
      let locked!: () => void;
      const firstHasLock = new Promise<void>((resolve) => {
        locked = resolve;
      });

      const first = db.transaction(async (tx) => {
        await repository.lockForOwner(tx, ownerA.id, invoice.id);
        locked();
        await tx.execute(sql`select pg_sleep(0.2)`);
        await repository.updateDraftForOwner(tx, ownerA.id, invoice.id, { notes: "First" });
        order.push("first committed");
      });

      await firstHasLock;
      const second = db.transaction(async (tx) => {
        const row = await repository.lockForOwner(tx, ownerA.id, invoice.id);
        order.push("second locked");
        return row;
      });

      const [, seen] = await Promise.all([first, second]);

      expect(order).toEqual(["first committed", "second locked"]);
      expect(seen?.notes).toBe("First");
    });
  });

  describe("deleting parents", () => {
    it("a project with an invoice can't be deleted", async () => {
      const { project } = await insertProject(db, ownerA.id, clientA.id);
      await insertInvoice(db, ownerA.id, clientA.id, { projectId: project.id });

      await expectViolation(
        db.execute(sql`delete from projects where id = ${project.id}`),
        PgErrorCode.ForeignKeyViolation,
        "invoices_project_id_projects_id_fkey",
      );
    });

    it("deleting an owner takes their invoices and lines, nobody else's", async () => {
      await insertOpenInvoice(db, ownerA.id, clientA.id);
      const { invoice: other } = await insertOpenInvoice(db, ownerB.id, clientB.id);

      await db.delete(users).where(eq(users.id, ownerA.id));

      expect(await db.$count(invoices)).toBe(1);
      expect(await db.$count(invoiceLineItems, eq(invoiceLineItems.ownerId, ownerA.id))).toBe(0);
      expect(await repository.findByIdForOwner(ownerB.id, other.id)).toEqual(other);
    });
  });
});
