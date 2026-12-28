import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { asc, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { milestones } from "@/modules/projects/projects.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertInvoice } from "../../../../test/factories/invoices.js";
import { insertArchivedProject, insertProject } from "../../../../test/factories/projects.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { MIGRATIONS_FOLDER } from "../../../../test/setup/migrations.js";

const migrationSql = (name: string) => {
  const folder = readdirSync(MIGRATIONS_FOLDER).find((entry) => entry.endsWith(`_${name}`));
  if (!folder) throw new Error(`No migration named ${name}`);
  return readFileSync(join(MIGRATIONS_FOLDER, folder, "migration.sql"), "utf8");
};

const COMPLETED_AT = new Date("2027-01-02T09:00:00.000Z");
const done = { status: "completed", completedAt: COMPLETED_AT, amount: 1000 } as const;

// TRD §9 row 9
describe("backfill_completed_milestones", () => {
  let db: TestDatabase;

  beforeAll(() => {
    db = connectTestDatabase();
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
  });

  it("marks only completed on_completion milestones that have no invoice", async () => {
    const owner = await insertUser(db);
    const client = await insertClient(db, owner.id);
    const { invoice } = await insertInvoice(db, owner.id, client.id);
    await insertProject(db, owner.id, client.id, {
      milestones: [
        { ...done, position: 0, title: "a: completed", invoiceTrigger: "on_completion" },
        { position: 1, title: "b: pending", amount: 1000, invoiceTrigger: "on_completion" },
        {
          ...done,
          position: 2,
          title: "c: due date",
          invoiceTrigger: "on_due_date",
          dueOn: "2027-01-01",
        },
        {
          ...done,
          position: 3,
          title: "d: invoiced",
          invoiceTrigger: "on_completion",
          invoiceId: invoice.id,
        },
        {
          ...done,
          position: 4,
          title: "e: handled",
          invoiceTrigger: "on_completion",
          autoInvoiceHandledAt: COMPLETED_AT,
        },
      ],
    });
    await insertArchivedProject(db, owner.id, client.id, {
      milestones: [{ ...done, position: 0, title: "f: archived", invoiceTrigger: "on_completion" }],
    });
    const all = () => db.select().from(milestones).orderBy(asc(milestones.title));
    const before = await all();

    await db.execute(sql.raw(migrationSql("backfill_completed_milestones")));

    const marked = { autoInvoiceHandledAt: expect.any(Date), invoiceId: null };
    expect(await all()).toEqual(
      before.map((row) => (/^[af]:/.test(row.title) ? { ...row, ...marked } : row)),
    );
  });
});
