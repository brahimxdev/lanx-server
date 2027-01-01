import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { applyMigrations, MIGRATIONS_FOLDER } from "../../../test/setup/migrations.js";

const databaseUrlFor = (name: string) => {
  const url = new URL(inject("databaseUrl"));
  url.pathname = `/${name}`;
  return url.toString();
};

const withDatabase = async <T>(
  url: string,
  run: (db: ReturnType<typeof drizzle>) => Promise<T>,
) => {
  const db = drizzle({ connection: { connectionString: url, max: 1 } });
  try {
    return await run(db);
  } finally {
    await db.$client.end();
  }
};

const tableNames = (url: string, schema = "public") =>
  withDatabase(url, async (db) => {
    const { rows } = await db.execute<{ tablename: string }>(
      sql`select tablename from pg_tables where schemaname = ${schema} order by tablename`,
    );
    return rows.map((row) => row.tablename);
  });

const APP_TABLES = [
  "activity_events",
  "auth_codes",
  "business_profiles",
  "clients",
  "contract_signatures",
  "contracts",
  "document_sequences",
  "email_tokens",
  "files",
  "idempotency_keys",
  "invoice_line_items",
  "invoices",
  "milestones",
  "oidc_logins",
  "payment_accounts",
  "payment_checkouts",
  "payment_disputes",
  "payment_refunds",
  "payments",
  "projects",
  "proposal_line_items",
  "proposal_milestones",
  "proposals",
  "refresh_tokens",
  "sessions",
  "user_identities",
  "user_sessions",
  "users",
];
const OUTBOX_TABLES = ["dead_letters", "inbox", "messages", "migrations"];

/** Each test migrates its own fresh database, so it never sees the shared test schema. */
describe("migrations", () => {
  const suffix = Date.now().toString(36);
  const emptyDb = `migrate_empty_${suffix}`;
  const earlierDb = `migrate_earlier_${suffix}`;
  const manualPaymentsDb = `migrate_payments_${suffix}`;
  const migrationNames = readdirSync(MIGRATIONS_FOLDER, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  beforeAll(async () => {
    await withDatabase(inject("databaseUrl"), async (db) => {
      await db.execute(sql.raw(`create database ${emptyDb}`));
      await db.execute(sql.raw(`create database ${earlierDb}`));
      await db.execute(sql.raw(`create database ${manualPaymentsDb}`));
    });
  });

  afterAll(async () => {
    await withDatabase(inject("databaseUrl"), async (db) => {
      await db.execute(sql.raw(`drop database if exists ${emptyDb} with (force)`));
      await db.execute(sql.raw(`drop database if exists ${earlierDb} with (force)`));
      await db.execute(sql.raw(`drop database if exists ${manualPaymentsDb} with (force)`));
    });
  });

  it("apply cleanly to an empty database, and re-running is a no-op", async () => {
    const url = databaseUrlFor(emptyDb);

    await applyMigrations(url);
    await applyMigrations(url);

    expect(await tableNames(url)).toEqual(APP_TABLES);
    expect(await tableNames(url, "nest_outbox")).toEqual(OUTBOX_TABLES);
  });

  it("roll forward from the earlier migrations without touching existing data", async () => {
    const url = databaseUrlFor(earlierDb);
    const earlierFolder = mkdtempSync(join(tmpdir(), "lanx-migrations-"));
    try {
      const [first] = migrationNames;
      cpSync(join(MIGRATIONS_FOLDER, first!), join(earlierFolder, first!), { recursive: true });
      await applyMigrations(url, earlierFolder);
      await withDatabase(url, (db) =>
        db.execute(
          sql`insert into users (email, first_name) values ('early@example.test', 'Early')`,
        ),
      );

      await applyMigrations(url);

      expect(await tableNames(url)).toEqual(APP_TABLES);
      expect(await tableNames(url, "nest_outbox")).toEqual(OUTBOX_TABLES);
      const { rows } = await withDatabase(url, (db) =>
        db.execute<{ email: string }>(sql`select email from users`),
      );
      expect(rows).toEqual([{ email: "early@example.test" }]);
      // The existing email became citext: found whatever its case.
      const { rows: found } = await withDatabase(url, (db) =>
        db.execute<{ first_name: string }>(
          sql`select first_name from users where email = 'EARLY@Example.test'`,
        ),
      );
      expect(found).toEqual([{ first_name: "Early" }]);
    } finally {
      rmSync(earlierFolder, { recursive: true, force: true });
    }
  });

  it("add the Bachs payment tables to a database holding manual payments, in one run", async () => {
    const url = databaseUrlFor(manualPaymentsDb);
    const earlierFolder = mkdtempSync(join(tmpdir(), "lanx-migrations-"));
    try {
      const lastEarlier = migrationNames.findIndex((name) => name.endsWith("_create_payments"));
      for (const name of migrationNames.slice(0, lastEarlier + 1)) {
        cpSync(join(MIGRATIONS_FOLDER, name), join(earlierFolder, name), { recursive: true });
      }
      await applyMigrations(url, earlierFolder);
      await withDatabase(url, async (db) => {
        await db.execute(
          sql`insert into users (email, first_name) values ('owner@example.test', 'Owner')`,
        );
        await db.execute(
          sql`insert into clients (owner_id, company_name, email)
              select id, 'Acme', 'acme@example.test' from users`,
        );
        await db.execute(
          sql`insert into invoices (owner_id, client_id, number, currency)
              select owner_id, id, 'INV-0001', 'USD' from clients`,
        );
        await db.execute(
          sql`insert into payments (owner_id, invoice_id, provider, method, amount, currency, paid_at)
              select owner_id, id, 'manual', 'cash', 5000, 'USD', now() from invoices`,
        );
      });

      await applyMigrations(url);

      const { rows } = await withDatabase(url, (db) =>
        db.execute<Record<string, unknown>>(
          sql`select provider, method, amount, provider_charge_id, checkout_id, refunded_amount,
                     lost_amount, provider_updated_at from payments`,
        ),
      );
      expect(rows).toEqual([
        {
          provider: "manual",
          method: "cash",
          amount: "5000",
          provider_charge_id: null,
          checkout_id: null,
          refunded_amount: "0",
          lost_amount: "0",
          provider_updated_at: null,
        },
      ]);
    } finally {
      rmSync(earlierFolder, { recursive: true, force: true });
    }
  });
});
