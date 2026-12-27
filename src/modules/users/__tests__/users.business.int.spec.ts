import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { publicUrl } from "@/core/storage/index.js";
import { type FileRow, files } from "@/modules/files/files.tables.js";
import { UsersService } from "@/modules/users/users.service.js";
import {
  type BusinessProfileRow,
  businessProfiles,
  type UserRow,
} from "@/modules/users/users.tables.js";
import { TEST_STORAGE_CONFIG } from "../../../../test/fakes/storage-config.js";
import { insertFile, insertReadyFile } from "../../../../test/factories/files.js";
import { insertUser } from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";

const EMPTY_PROFILE = {
  businessName: null,
  legalName: null,
  taxId: null,
  addressLine1: null,
  addressLine2: null,
  city: null,
  region: null,
  postalCode: null,
  country: null,
  phone: null,
  website: null,
  profession: null,
  professionOther: null,
  professionLabel: null,
  paymentTermsDays: 14,
  logoUrl: null,
  logoFileId: null,
  updatedAt: null,
};

// TRD §9 rows 25–27
describe("Business settings and logo", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let owner: UserRow;
  let token: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app } = await createAuthTestApp(db, { profile: true }));
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    owner = await insertUser(db, {
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
    });
    token = await issueAccessToken(app, owner.id);
  });

  const http = () => request(app.getHttpServer());
  const getBusiness = (as = token) => http().get("/me/business").set(authHeader(as));
  const patchBusiness = (body: Record<string, unknown>, as = token) =>
    http().patch("/me/business").set(authHeader(as)).send(body);

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  const reloadProfile = async (ownerId = owner.id): Promise<BusinessProfileRow | null> => {
    const [row] = await db
      .select()
      .from(businessProfiles)
      .where(eq(businessProfiles.ownerId, ownerId));
    return row ?? null;
  };

  const reloadFile = async (file: FileRow): Promise<FileRow> => {
    const [row] = await db.select().from(files).where(eq(files.id, file.id));
    if (!row) throw new Error(`File ${file.id} disappeared`);
    return row;
  };

  const logoUrlOf = (file: FileRow) =>
    publicUrl(TEST_STORAGE_CONFIG.buckets.public.baseUrl, file.storageKey!);

  const readyLogo = (ownerId = owner.id) => insertReadyFile(db, ownerId, "logo");

  describe("GET /me/business", () => {
    it("returns null fields and the default payment terms before any update", async () => {
      const res = await getBusiness();

      expect(res.status).toBe(200);
      expect(res.body).toEqual(EMPTY_PROFILE);
      expect(await reloadProfile()).toBeNull();
    });

    it("answers 401 without a token", async () => {
      expectProblem(await http().get("/me/business"), "UNAUTHORIZED", 401);
    });
  });

  describe("PATCH /me/business", () => {
    it("creates the row the first time", async () => {
      const body = {
        businessName: "Lovelace Analytics",
        legalName: "Lovelace Analytics Ltd",
        taxId: "GB123456789",
        addressLine1: "1 Analytical St",
        city: "London",
        postalCode: "N1 1AA",
        country: "GB",
        phone: "+44 20 0000 0000",
        website: "https://lovelace.dev",
      };

      const res = await patchBusiness(body);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        ...EMPTY_PROFILE,
        ...body,
        updatedAt: expect.any(String),
      });
      expect(await reloadProfile()).toMatchObject(body);
      expect((await getBusiness()).body).toEqual(res.body);
    });

    it("updates only the given fields afterwards", async () => {
      await patchBusiness({ businessName: "Lovelace Analytics", city: "London" }).expect(200);

      const res = await patchBusiness({ city: "Lagos", country: "NG" });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        businessName: "Lovelace Analytics",
        city: "Lagos",
        country: "NG",
      });
      expect(await reloadProfile()).toMatchObject({
        businessName: "Lovelace Analytics",
        city: "Lagos",
        country: "NG",
      });
    });

    it("clears a field with null and stores an empty string as null", async () => {
      await patchBusiness({ businessName: "Lovelace", taxId: "GB1", phone: "+44" }).expect(200);

      const res = await patchBusiness({ taxId: null, phone: "", businessName: "  " });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ taxId: null, phone: null, businessName: null });
      expect(await reloadProfile()).toMatchObject({
        taxId: null,
        phone: null,
        businessName: null,
      });
    });

    describe("profession", () => {
      it("stores a listed profession and returns its label", async () => {
        const res = await patchBusiness({ profession: "ui_ux_designer" });

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
          profession: "ui_ux_designer",
          professionOther: null,
          professionLabel: "UI/UX designer",
        });
        expect(await reloadProfile()).toMatchObject({ profession: "ui_ux_designer" });
      });

      it("labels other with the owner's own words", async () => {
        const res = await patchBusiness({
          profession: "other",
          professionOther: " Tattoo artist ",
        });

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
          profession: "other",
          professionOther: "Tattoo artist",
          professionLabel: "Tattoo artist",
        });
      });

      it("labels other as Other without words", async () => {
        const res = await patchBusiness({ profession: "other" });

        expect(res.body).toMatchObject({ professionOther: null, professionLabel: "Other" });
      });

      it("accepts professionOther alone while the profession is other", async () => {
        await patchBusiness({ profession: "other", professionOther: "Tattoo artist" }).expect(200);

        const res = await patchBusiness({ professionOther: "Florist" });

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ profession: "other", professionLabel: "Florist" });
      });

      it.each(["illustrator", null])(
        "clears professionOther when the profession becomes %j",
        async (profession) => {
          await patchBusiness({ profession: "other", professionOther: "Tattoo artist" }).expect(
            200,
          );

          const res = await patchBusiness({ profession });

          expect(res.status).toBe(200);
          expect(res.body).toMatchObject({ profession, professionOther: null });
          expect(await reloadProfile()).toMatchObject({ profession, professionOther: null });
        },
      );

      it.each([
        ["alone, with a listed profession", { professionOther: "Florist" }],
        ["with a listed profession", { profession: "illustrator", professionOther: "Florist" }],
      ])("refuses professionOther %s with 422 professionOther", async (_, body) => {
        await patchBusiness({ profession: "copywriter", city: "London" }).expect(200);

        const res = await patchBusiness({ ...body, city: "Lagos" });

        expectProblem(res, "VALIDATION_FAILED", 422);
        expect(res.body.errors).toEqual([
          { path: "professionOther", message: 'Only allowed with profession "other"' },
        ]);
        expect(await reloadProfile()).toMatchObject({
          profession: "copywriter",
          professionOther: null,
          city: "London",
        });
      });

      it("refuses professionOther without any profession", async () => {
        expectProblem(
          await patchBusiness({ professionOther: "Florist" }),
          "VALIDATION_FAILED",
          422,
        );
        expect(await reloadProfile()).toBeNull();
      });
    });

    describe("payment terms", () => {
      const savedTerms = () => app.get(UsersService).getPaymentTermsDays(owner.id);

      it("default to 14 days without a row and in a row that never set them", async () => {
        expect(await savedTerms()).toBe(14);

        await patchBusiness({ city: "London" }).expect(200);

        expect((await getBusiness()).body.paymentTermsDays).toBe(14);
        expect(await savedTerms()).toBe(14);
      });

      it.each([0, 30, 365])("saves %i days and keeps them on a later update", async (days) => {
        const res = await patchBusiness({ paymentTermsDays: days });

        expect(res.status).toBe(200);
        expect(res.body.paymentTermsDays).toBe(days);
        await patchBusiness({ city: "London" }).expect(200);
        expect((await getBusiness()).body.paymentTermsDays).toBe(days);
        expect(await savedTerms()).toBe(days);
      });

      it("reads inside the caller's transaction", async () => {
        await db.transaction(async (tx) => {
          await tx.insert(businessProfiles).values({ ownerId: owner.id, paymentTermsDays: 7 });

          expect(await app.get(UsersService).getPaymentTermsDays(owner.id, tx)).toBe(7);
          expect(await savedTerms()).toBe(14);
        });
      });

      it.each([-1, 366, 1.5, null])("refuses %j with 422 paymentTermsDays", async (days) => {
        const res = await patchBusiness({ paymentTermsDays: days });

        expectProblem(res, "VALIDATION_FAILED", 422);
        expect(res.body.errors).toEqual([
          { path: "paymentTermsDays", message: expect.any(String) },
        ]);
        expect(await reloadProfile()).toBeNull();
      });
    });

    it("an empty body creates the empty row", async () => {
      const res = await patchBusiness({});

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ...EMPTY_PROFILE, updatedAt: expect.any(String) });
      expect(await reloadProfile()).not.toBeNull();
    });

    it.each([
      ["a lowercase country", { country: "gb" }],
      ["a three-letter country", { country: "GBR" }],
      ["a country that is not an ISO code", { country: "UK" }],
      ["an ftp website", { website: "ftp://lovelace.dev" }],
      ["a business name over 200 characters", { businessName: "a".repeat(201) }],
      ["an unknown field", { currency: "GBP" }],
      ["an unknown profession", { profession: "wizard" }],
      ["a profession label instead of its code", { profession: "Web developer" }],
      [
        "a 101-character professionOther",
        { profession: "other", professionOther: "a".repeat(101) },
      ],
    ])("refuses %s with 422 VALIDATION_FAILED", async (_, body) => {
      await patchBusiness({ city: "London" }).expect(200);

      expectProblem(await patchBusiness({ ...body, city: "Lagos" }), "VALIDATION_FAILED", 422);
      expect((await reloadProfile())?.city).toBe("London");
    });

    describe("logo (avatar pattern, ref user_logo)", () => {
      it("claims a ready logo and returns its URL", async () => {
        const logo = await readyLogo();

        const res = await patchBusiness({ logoFileId: logo.id, businessName: "Lovelace" });

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
          businessName: "Lovelace",
          logoFileId: logo.id,
          logoUrl: logoUrlOf(logo),
        });
        expect((await reloadProfile())?.logoFileId).toBe(logo.id);
        expect(await reloadFile(logo)).toMatchObject({
          status: "ready",
          attachedToType: "user_logo",
          attachedToId: owner.id,
        });
        expect((await getBusiness()).body.logoUrl).toBe(logoUrlOf(logo));
      });

      it("replaces the logo and releases the old file", async () => {
        const first = await readyLogo();
        const second = await readyLogo();
        await patchBusiness({ logoFileId: first.id }).expect(200);

        const res = await patchBusiness({ logoFileId: second.id });

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ logoFileId: second.id, logoUrl: logoUrlOf(second) });
        expect((await reloadFile(first)).status).toBe("deleted");
        expect(await reloadFile(second)).toMatchObject({
          status: "ready",
          attachedToType: "user_logo",
          attachedToId: owner.id,
        });
      });

      it("removes the logo with null and releases the file, keeping the other fields", async () => {
        const logo = await readyLogo();
        await patchBusiness({ logoFileId: logo.id, businessName: "Lovelace" }).expect(200);

        const res = await patchBusiness({ logoFileId: null });

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
          logoFileId: null,
          logoUrl: null,
          businessName: "Lovelace",
        });
        expect((await reloadProfile())?.logoFileId).toBeNull();
        expect((await reloadFile(logo)).status).toBe("deleted");
      });

      it("treats the current logo id as a no-op", async () => {
        const logo = await readyLogo();
        await patchBusiness({ logoFileId: logo.id }).expect(200);

        const res = await patchBusiness({ logoFileId: logo.id, city: "London" });

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ city: "London", logoFileId: logo.id });
        expect(await reloadFile(logo)).toMatchObject({
          status: "ready",
          attachedToType: "user_logo",
        });
      });

      it("removing an absent logo is a no-op", async () => {
        const res = await patchBusiness({ logoFileId: null });

        expect(res.status).toBe(200);
        expect(res.body.logoFileId).toBeNull();
      });

      it("getSenderProfile returns the logo URL and id", async () => {
        const logo = await readyLogo();
        await patchBusiness({ logoFileId: logo.id, businessName: "Lovelace" }).expect(200);

        const sender = await app.get(UsersService).getSenderProfile(owner.id);

        expect(sender).toMatchObject({
          businessName: "Lovelace",
          logoFileId: logo.id,
          logoUrl: logoUrlOf(logo),
        });
      });

      describe("claim errors roll back the whole update (§9 row 25)", () => {
        beforeEach(async () => {
          await patchBusiness({ city: "London" }).expect(200);
        });

        const expectUnchanged = async (previousLogo: string | null = null) => {
          expect(await reloadProfile()).toMatchObject({ city: "London", logoFileId: previousLogo });
        };

        it("a wrong-purpose file (avatar) → 422 FILE_PURPOSE_MISMATCH", async () => {
          const avatar = await insertReadyFile(db, owner.id, "avatar");

          expectProblem(
            await patchBusiness({ city: "Lagos", logoFileId: avatar.id }),
            "FILE_PURPOSE_MISMATCH",
            422,
          );
          await expectUnchanged();
          expect((await reloadFile(avatar)).attachedToId).toBeNull();
        });

        it("an unknown file → 404 NOT_FOUND", async () => {
          expectProblem(
            await patchBusiness({ city: "Lagos", logoFileId: randomUUID() }),
            "NOT_FOUND",
            404,
          );
          await expectUnchanged();
        });

        it("a processing file → 409 FILE_NOT_READY", async () => {
          const processing = await insertFile(db, owner.id, {
            purpose: "logo",
            visibility: "public",
            status: "processing",
          });

          expectProblem(
            await patchBusiness({ city: "Lagos", logoFileId: processing.id }),
            "FILE_NOT_READY",
            409,
          );
          await expectUnchanged();
        });

        it("a file attached elsewhere → 409 FILE_ALREADY_ATTACHED, and the old logo stays", async () => {
          const current = await readyLogo();
          await patchBusiness({ logoFileId: current.id }).expect(200);
          const attached = await insertReadyFile(db, owner.id, "logo", {
            attachedToType: "user_avatar",
            attachedToId: owner.id,
            attachedAt: new Date(),
          });

          expectProblem(
            await patchBusiness({ city: "Lagos", logoFileId: attached.id }),
            "FILE_ALREADY_ATTACHED",
            409,
          );
          await expectUnchanged(current.id);
          expect((await reloadFile(current)).status).toBe("ready");
        });
      });
    });

    describe("ownership isolation (§9 row 27)", () => {
      let userB: UserRow;
      let tokenB: string;

      beforeEach(async () => {
        userB = await insertUser(db);
        tokenB = await issueAccessToken(app, userB.id);
      });

      it("B's PATCH writes B's row and never touches A's", async () => {
        await patchBusiness({ businessName: "Lovelace", city: "London" }).expect(200);

        const res = await patchBusiness({ businessName: "Mallory Ltd", city: null }, tokenB);

        expect(res.status).toBe(200);
        expect(await reloadProfile()).toMatchObject({ businessName: "Lovelace", city: "London" });
        expect(await reloadProfile(userB.id)).toMatchObject({ businessName: "Mallory Ltd" });
        expect((await getBusiness(tokenB)).body.businessName).toBe("Mallory Ltd");
        expect((await getBusiness()).body.businessName).toBe("Lovelace");
      });

      it("B can't claim A's logo → 404 NOT_FOUND, and A's logo stays", async () => {
        const logo = await readyLogo();
        await patchBusiness({ logoFileId: logo.id }).expect(200);

        expectProblem(
          await patchBusiness({ businessName: "Mallory", logoFileId: logo.id }, tokenB),
          "NOT_FOUND",
          404,
        );
        expect(await reloadProfile(userB.id)).toBeNull();
        expect((await reloadProfile())?.logoFileId).toBe(logo.id);
        expect(await reloadFile(logo)).toMatchObject({
          status: "ready",
          attachedToType: "user_logo",
          attachedToId: owner.id,
        });
      });

      it("B can't claim A's unattached logo either", async () => {
        const logo = await readyLogo();

        expectProblem(await patchBusiness({ logoFileId: logo.id }, tokenB), "NOT_FOUND", 404);
        expect((await reloadFile(logo)).attachedToId).toBeNull();
      });
    });
  });
});
