import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getPgError, isUniqueViolation, PgErrorCode } from "@/core/database/errors/pg-errors.js";
import {
  insertBusinessProfile,
  insertUser,
  insertVerifiedUser,
} from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { UsersRepository } from "../users.repository.js";
import { businessProfiles, userIdentities, type UserRow, users } from "../users.tables.js";

const rejectionOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

const expectCheckViolation = async (promise: Promise<unknown>, constraint: string) => {
  const err = await rejectionOf(promise);
  expect(err, `expected ${constraint} to reject the write`).toBeDefined();
  expect(getPgError(err)).toMatchObject({ code: PgErrorCode.CheckViolation, constraint });
};

const expectUniqueViolation = async (promise: Promise<unknown>, constraint: string) => {
  const err = await rejectionOf(promise);
  expect(err, `expected ${constraint} to reject the write`).toBeDefined();
  expect(isUniqueViolation(err, constraint)).toBe(true);
};

const stateAfter = (promise: Promise<unknown>, ms: number) =>
  Promise.race([
    promise.then(() => "settled"),
    new Promise((resolve) => setTimeout(() => resolve("pending"), ms)),
  ]);

describe("UsersRepository", () => {
  let db: TestDatabase;
  let repository: UsersRepository;

  beforeAll(() => {
    db = connectTestDatabase();
    repository = new UsersRepository(db);
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
  });

  describe("users", () => {
    it("inserts a user and finds it by id", async () => {
      const user = await repository.insert(db, {
        email: "ada@example.com",
        firstName: "Ada",
        lastName: "Lovelace",
        timezone: "Africa/Lagos",
        passwordHash: "$scrypt$ln=17$x",
        emailVerifiedAt: null,
      });

      expect(await repository.findById(user.id)).toMatchObject({
        email: "ada@example.com",
        firstName: "Ada",
        lastName: "Lovelace",
        timezone: "Africa/Lagos",
        passwordHash: "$scrypt$ln=17$x",
        emailVerifiedAt: null,
        avatarFileId: null,
      });
      expect(await repository.findById(randomUUID())).toBeNull();
    });

    it("finds a user by email whatever its case (citext)", async () => {
      const user = await insertUser(db, { email: "ada@example.com" });

      expect((await repository.findByEmail("ADA@Example.com"))?.id).toBe(user.id);
      expect(await repository.findByEmail("grace@example.com")).toBeNull();
    });

    it("rejects an email that differs only in case with users_email_key (§9 row 2)", async () => {
      await insertUser(db, { email: "ada@example.com" });

      await expectUniqueViolation(
        repository.insert(db, {
          email: "Ada@example.com",
          firstName: "Ada again",
          passwordHash: null,
          emailVerifiedAt: null,
        }),
        "users_email_key",
      );
    });

    it("enforces the email, name and timezone length checks", async () => {
      await expectCheckViolation(
        insertUser(db, { email: `${"a".repeat(243)}@example.com` }),
        "users_email_length_check",
      );
      await expectCheckViolation(
        insertUser(db, { firstName: "" }),
        "users_first_name_length_check",
      );
      await expectCheckViolation(
        insertUser(db, { firstName: "n".repeat(101) }),
        "users_first_name_length_check",
      );
      await expectCheckViolation(
        insertUser(db, { lastName: "n".repeat(101) }),
        "users_last_name_length_check",
      );
      await expectCheckViolation(
        insertUser(db, { timezone: "t".repeat(65) }),
        "users_timezone_length_check",
      );

      await expect(
        insertUser(db, { firstName: "n".repeat(100), lastName: "n".repeat(100) }),
      ).resolves.toBeDefined();
      await expect(insertUser(db, { lastName: null })).resolves.toBeDefined();
    });

    it("updates the password hash and the profile", async () => {
      const user = await insertUser(db);

      await repository.updatePasswordHash(db, user.id, "$scrypt$new");
      const updated = await repository.updateProfile(db, user.id, {
        firstName: "Grace",
        lastName: "Hopper",
        timezone: "Europe/London",
      });

      expect(updated).toMatchObject({
        passwordHash: "$scrypt$new",
        firstName: "Grace",
        lastName: "Hopper",
        timezone: "Europe/London",
      });
      expect(updated!.updatedAt.getTime()).toBeGreaterThanOrEqual(user.updatedAt.getTime());
    });

    describe("markEmailVerified", () => {
      const AT = new Date("2026-12-12T10:00:00Z");

      it("verifies the current email once, then returns false", async () => {
        const user = await insertUser(db, { email: "ada@example.com" });

        expect(await repository.markEmailVerified(db, user.id, "ada@example.com", AT)).toBe(true);
        expect((await repository.findById(user.id))?.emailVerifiedAt).toEqual(AT);

        expect(await repository.markEmailVerified(db, user.id, "ada@example.com", new Date())).toBe(
          false,
        );
        expect((await repository.findById(user.id))?.emailVerifiedAt).toEqual(AT);
      });

      it("returns false when the email no longer matches", async () => {
        const user = await insertUser(db, { email: "new@example.com" });

        expect(await repository.markEmailVerified(db, user.id, "old@example.com", AT)).toBe(false);
        expect((await repository.findById(user.id))?.emailVerifiedAt).toBeNull();
      });

      it("returns false when the user is already verified", async () => {
        const user = await insertVerifiedUser(db, { email: "ada@example.com" });

        expect(await repository.markEmailVerified(db, user.id, "ada@example.com", AT)).toBe(false);
      });
    });

    describe("setAvatar", () => {
      it("returns the previous file id each time", async () => {
        const user = await insertUser(db);
        const first = randomUUID();
        const second = randomUUID();

        expect(await repository.setAvatar(db, user.id, first)).toEqual({ previousFileId: null });
        expect(await repository.setAvatar(db, user.id, second)).toEqual({
          previousFileId: first,
        });
        expect(await repository.setAvatar(db, user.id, null)).toEqual({ previousFileId: second });
        expect((await repository.findById(user.id))?.avatarFileId).toBeNull();
      });

      it("gives each of two concurrent transactions the correct previous id (§9 row 26)", async () => {
        const user = await insertUser(db);
        const initial = randomUUID();
        const fromA = randomUUID();
        const fromB = randomUUID();
        await repository.setAvatar(db, user.id, initial);

        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        let updatedInA!: () => void;
        const aUpdated = new Promise<void>((resolve) => (updatedInA = resolve));

        const txA = db.transaction(async (tx) => {
          const result = await repository.setAvatar(tx, user.id, fromA);
          updatedInA();
          await held;
          return result;
        });
        await aUpdated;

        const txB = db.transaction((tx) => repository.setAvatar(tx, user.id, fromB));
        expect(await stateAfter(txB, 200)).toBe("pending");

        release();
        expect(await txA).toEqual({ previousFileId: initial });
        expect(await txB).toEqual({ previousFileId: fromA });
        expect((await repository.findById(user.id))?.avatarFileId).toBe(fromB);
      });
    });
  });

  describe("business_profiles", () => {
    let owner: UserRow;

    beforeEach(async () => {
      owner = await insertUser(db, { firstName: "Ada" });
    });

    it("has no profile until one is written", async () => {
      expect(await repository.findBusinessProfile(owner.id)).toBeNull();
    });

    it("creates the profile on first upsert and patches it after", async () => {
      await repository.upsertBusinessProfile(db, owner.id, { businessName: "Ada Studio" });
      const patched = await repository.upsertBusinessProfile(db, owner.id, {
        city: "Lagos",
        country: "NG",
      });

      expect(patched).toMatchObject({
        ownerId: owner.id,
        businessName: "Ada Studio",
        city: "Lagos",
        country: "NG",
      });
      expect(await repository.findBusinessProfile(owner.id)).toEqual(patched);
    });

    it("enforces business_profiles_country_check", async () => {
      await expectCheckViolation(
        insertBusinessProfile(db, owner.id, { country: "ng" }),
        "business_profiles_country_check",
      );
      await expectCheckViolation(
        insertBusinessProfile(db, owner.id, { country: "N1" }),
        "business_profiles_country_check",
      );
    });

    it("enforces business_profiles_profession_check", async () => {
      await expectCheckViolation(
        insertBusinessProfile(db, owner.id, { profession: "Web developer" }),
        "business_profiles_profession_check",
      );
      await expectCheckViolation(
        insertBusinessProfile(db, owner.id, { profession: "a".repeat(51) }),
        "business_profiles_profession_length_check",
      );
    });

    it.each([null, "illustrator"])(
      "enforces business_profiles_profession_other_check with profession %j",
      async (profession) => {
        await expectCheckViolation(
          insertBusinessProfile(db, owner.id, { profession, professionOther: "Florist" }),
          "business_profiles_profession_other_check",
        );
      },
    );

    it("enforces business_profiles_payment_terms_days_check", async () => {
      for (const paymentTermsDays of [-1, 366]) {
        await expectCheckViolation(
          insertBusinessProfile(db, owner.id, { paymentTermsDays }),
          "business_profiles_payment_terms_days_check",
        );
      }
      await expect(
        insertBusinessProfile(db, owner.id, { paymentTermsDays: 365 }),
      ).resolves.toMatchObject({ paymentTermsDays: 365 });
    });

    it("allows profession_other with other, up to 100 characters", async () => {
      await expectCheckViolation(
        insertBusinessProfile(db, owner.id, {
          profession: "other",
          professionOther: "x".repeat(101),
        }),
        "business_profiles_profession_other_length_check",
      );
      await expect(
        insertBusinessProfile(db, owner.id, {
          profession: "other",
          professionOther: "x".repeat(100),
        }),
      ).resolves.toBeDefined();
    });

    it.each([
      ["business_name", "businessName", 200],
      ["legal_name", "legalName", 200],
      ["tax_id", "taxId", 50],
      ["address_line1", "addressLine1", 200],
      ["address_line2", "addressLine2", 200],
      ["city", "city", 100],
      ["region", "region", 100],
      ["postal_code", "postalCode", 20],
      ["phone", "phone", 40],
      ["website", "website", 200],
    ] as const)("enforces business_profiles_%s_length_check (≤ %i)", async (column, key, max) => {
      await expectCheckViolation(
        insertBusinessProfile(db, owner.id, { [key]: "x".repeat(max + 1) }),
        `business_profiles_${column}_length_check`,
      );
      await expect(
        insertBusinessProfile(db, owner.id, { [key]: "x".repeat(max) }),
      ).resolves.toBeDefined();
    });

    it("setLogo creates the profile and returns the previous file id", async () => {
      const first = randomUUID();
      const second = randomUUID();

      expect(await repository.setLogo(db, owner.id, first)).toEqual({ previousFileId: null });
      expect(await repository.setLogo(db, owner.id, second)).toEqual({ previousFileId: first });
      expect(await repository.setLogo(db, owner.id, null)).toEqual({ previousFileId: second });
      expect((await repository.findBusinessProfile(owner.id))?.logoFileId).toBeNull();
    });

    it("setLogo keeps the other columns of an existing profile", async () => {
      await insertBusinessProfile(db, owner.id, { businessName: "Ada Studio" });
      const logo = randomUUID();

      await repository.setLogo(db, owner.id, logo);

      expect(await repository.findBusinessProfile(owner.id)).toMatchObject({
        businessName: "Ada Studio",
        logoFileId: logo,
      });
    });
  });

  describe("user_identities", () => {
    let owner: UserRow;

    beforeEach(async () => {
      owner = await insertUser(db);
    });

    it("returns the same row when the same identity is linked twice (§9 row 16)", async () => {
      const input = {
        userId: owner.id,
        provider: "google" as const,
        subject: "google-sub-1",
        email: "Ada@Example.com",
      };

      const first = await repository.linkIdentity(db, input);
      const second = await repository.linkIdentity(db, input);

      expect(second).toEqual(first);
      expect(await repository.findIdentity("google", "google-sub-1")).toEqual(first);
      expect(await db.select().from(userIdentities)).toHaveLength(1);
    });

    it("returns the existing link when another user resolves the same identity", async () => {
      const other = await insertUser(db);
      const first = await repository.linkIdentity(db, {
        userId: owner.id,
        provider: "github",
        subject: "gh-1",
        email: null,
      });

      const second = await repository.linkIdentity(db, {
        userId: other.id,
        provider: "github",
        subject: "gh-1",
        email: null,
      });

      expect(second).toEqual(first);
      expect(second.userId).toBe(owner.id);
    });

    it("finds no identity for an unknown subject", async () => {
      expect(await repository.findIdentity("google", "nobody")).toBeNull();
    });

    it("enforces user_identities_provider_subject_key", async () => {
      const other = await insertUser(db);
      await db
        .insert(userIdentities)
        .values({ userId: owner.id, provider: "google", subject: "s-1" });

      await expectUniqueViolation(
        db.insert(userIdentities).values({ userId: other.id, provider: "google", subject: "s-1" }),
        "user_identities_provider_subject_key",
      );
    });

    it("allows one identity per provider per user (user_identities_user_provider_key)", async () => {
      await repository.linkIdentity(db, {
        userId: owner.id,
        provider: "google",
        subject: "s-1",
        email: null,
      });

      await expectUniqueViolation(
        repository.linkIdentity(db, {
          userId: owner.id,
          provider: "google",
          subject: "s-2",
          email: null,
        }),
        "user_identities_user_provider_key",
      );
      await expect(
        repository.linkIdentity(db, {
          userId: owner.id,
          provider: "github",
          subject: "s-2",
          email: null,
        }),
      ).resolves.toMatchObject({ provider: "github" });
    });

    it("enforces user_identities_subject_length_check", async () => {
      await expectCheckViolation(
        repository.linkIdentity(db, {
          userId: owner.id,
          provider: "google",
          subject: "s".repeat(256),
          email: null,
        }),
        "user_identities_subject_length_check",
      );
    });
  });

  it("deletes a user's identities and business profile with the user", async () => {
    const owner = await insertUser(db);
    const other = await insertUser(db);
    await insertBusinessProfile(db, owner.id);
    await insertBusinessProfile(db, other.id);
    await repository.linkIdentity(db, {
      userId: owner.id,
      provider: "google",
      subject: "s-1",
      email: null,
    });

    await db.delete(users).where(eq(users.id, owner.id));

    expect(await repository.findBusinessProfile(owner.id)).toBeNull();
    expect(await repository.findIdentity("google", "s-1")).toBeNull();
    expect(await repository.findBusinessProfile(other.id)).not.toBeNull();
    expect(await db.select().from(businessProfiles)).toHaveLength(1);
  });
});
