import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { publicUrl } from "@/core/storage/index.js";
import { type FileRow, files } from "@/modules/files/files.tables.js";
import { type UserRow, users } from "@/modules/users/users.tables.js";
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

/** `GET/PATCH /me` (TRD §6), §9 rows 25–27. */
describe("Profile and avatar", () => {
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
      timezone: "Europe/London",
      passwordHash: "scrypt$not-a-real-hash",
    });
    token = await issueAccessToken(app, owner.id);
  });

  const http = () => request(app.getHttpServer());
  const getMe = () => http().get("/me").set(authHeader(token));
  const patchMe = (body: Record<string, unknown>, as = token) =>
    http().patch("/me").set(authHeader(as)).send(body);

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  const reloadUser = async (): Promise<UserRow> => {
    const [row] = await db.select().from(users).where(eq(users.id, owner.id));
    if (!row) throw new Error("owner disappeared");
    return row;
  };

  const reloadFile = async (file: FileRow): Promise<FileRow> => {
    const [row] = await db.select().from(files).where(eq(files.id, file.id));
    if (!row) throw new Error(`File ${file.id} disappeared`);
    return row;
  };

  const avatarUrlOf = (file: FileRow) =>
    publicUrl(TEST_STORAGE_CONFIG.buckets.public.baseUrl, file.storageKey!);

  const readyAvatar = (ownerId = owner.id) => insertReadyFile(db, ownerId, "avatar");

  describe("GET /me", () => {
    it("returns the user response without the password hash", async () => {
      const res = await getMe();

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        id: owner.id,
        email: "ada@example.com",
        firstName: "Ada",
        lastName: "Lovelace",
        timezone: "Europe/London",
        emailVerified: false,
        emailVerifiedAt: null,
        hasPassword: true,
        avatarUrl: null,
        avatarFileId: null,
        createdAt: owner.createdAt.toISOString(),
      });
      expect(JSON.stringify(res.body)).not.toContain("scrypt");
      expect(res.body).not.toHaveProperty("passwordHash");
    });

    it("answers 401 without a token", async () => {
      expectProblem(await http().get("/me"), "UNAUTHORIZED", 401);
    });
  });

  describe("PATCH /me", () => {
    it("updates the names and timezone", async () => {
      const res = await patchMe({
        firstName: "  Augusta ",
        lastName: "King",
        timezone: "Africa/Lagos",
      });

      expect(res.status).toBe(200);
      const changed = { firstName: "Augusta", lastName: "King", timezone: "Africa/Lagos" };
      expect(res.body).toMatchObject(changed);
      expect(await reloadUser()).toMatchObject(changed);
    });

    it.each([null, ""])("clears the last name with %j", async (lastName) => {
      const res = await patchMe({ lastName });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ firstName: "Ada", lastName: null });
      expect(await reloadUser()).toMatchObject({ firstName: "Ada", lastName: null });
    });

    it("accepts UTC", async () => {
      const res = await patchMe({ timezone: "UTC" });

      expect(res.status).toBe(200);
      expect((await reloadUser()).timezone).toBe("UTC");
    });

    it.each([
      ["an unknown timezone", { timezone: "Mars/Olympus_Mons" }],
      ["an empty body", {}],
      ["an unknown field", { email: "eve@example.com" }],
      ["a blank first name", { firstName: "  " }],
      ["a null first name", { firstName: null }],
      ["the old name field", { name: "Ada" }],
    ])("refuses %s with 422 VALIDATION_FAILED", async (_, body) => {
      expectProblem(await patchMe(body), "VALIDATION_FAILED", 422);
      expect(await reloadUser()).toMatchObject({
        firstName: "Ada",
        lastName: "Lovelace",
        timezone: "Europe/London",
      });
    });

    it("claims a ready avatar and returns its URL", async () => {
      const avatar = await readyAvatar();

      const res = await patchMe({ avatarFileId: avatar.id });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ avatarFileId: avatar.id, avatarUrl: avatarUrlOf(avatar) });
      expect((await reloadUser()).avatarFileId).toBe(avatar.id);
      expect(await reloadFile(avatar)).toMatchObject({
        status: "ready",
        attachedToType: "user_avatar",
        attachedToId: owner.id,
      });
      expect((await getMe()).body.avatarUrl).toBe(avatarUrlOf(avatar));
    });

    it("replaces the avatar and releases the old file", async () => {
      const first = await readyAvatar();
      const second = await readyAvatar();
      await patchMe({ avatarFileId: first.id }).expect(200);

      const res = await patchMe({ avatarFileId: second.id });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ avatarFileId: second.id, avatarUrl: avatarUrlOf(second) });
      expect((await reloadFile(first)).status).toBe("deleted");
      expect(await reloadFile(second)).toMatchObject({
        status: "ready",
        attachedToType: "user_avatar",
        attachedToId: owner.id,
      });
    });

    it("removes the avatar with null and releases the file", async () => {
      const avatar = await readyAvatar();
      await patchMe({ avatarFileId: avatar.id }).expect(200);

      const res = await patchMe({ avatarFileId: null });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ avatarFileId: null, avatarUrl: null });
      expect((await reloadUser()).avatarFileId).toBeNull();
      expect((await reloadFile(avatar)).status).toBe("deleted");
    });

    it("treats the current avatar id as a no-op", async () => {
      const avatar = await readyAvatar();
      await patchMe({ avatarFileId: avatar.id }).expect(200);

      const res = await patchMe({ avatarFileId: avatar.id, firstName: "Augusta" });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ firstName: "Augusta", avatarFileId: avatar.id });
      expect(await reloadFile(avatar)).toMatchObject({
        status: "ready",
        attachedToType: "user_avatar",
      });
    });

    it("removing an absent avatar is a no-op", async () => {
      const res = await patchMe({ avatarFileId: null });

      expect(res.status).toBe(200);
      expect(res.body.avatarFileId).toBeNull();
    });

    describe("claim errors roll back the whole update (§9 row 25)", () => {
      const expectUnchanged = async (previousAvatar: string | null = null) => {
        expect(await reloadUser()).toMatchObject({
          firstName: "Ada",
          lastName: "Lovelace",
          timezone: "Europe/London",
          avatarFileId: previousAvatar,
        });
      };

      it("another owner's file → 404 NOT_FOUND (ownership isolation)", async () => {
        const other = await insertUser(db);
        const theirs = await readyAvatar(other.id);

        expectProblem(
          await patchMe({ firstName: "Mallory", avatarFileId: theirs.id }),
          "NOT_FOUND",
          404,
        );
        await expectUnchanged();
        expect((await reloadFile(theirs)).attachedToId).toBeNull();
      });

      it("an unknown file → 404 NOT_FOUND", async () => {
        expectProblem(
          await patchMe({ firstName: "Augusta", avatarFileId: randomUUID() }),
          "NOT_FOUND",
          404,
        );
        await expectUnchanged();
      });

      it("a receipt → 422 FILE_PURPOSE_MISMATCH", async () => {
        const receipt = await insertReadyFile(db, owner.id, "receipt");

        expectProblem(
          await patchMe({ firstName: "Augusta", avatarFileId: receipt.id }),
          "FILE_PURPOSE_MISMATCH",
          422,
        );
        await expectUnchanged();
        expect((await reloadFile(receipt)).attachedToId).toBeNull();
      });

      it("a processing file → 409 FILE_NOT_READY", async () => {
        const processing = await insertFile(db, owner.id, {
          purpose: "avatar",
          visibility: "public",
          status: "processing",
        });

        expectProblem(
          await patchMe({ firstName: "Augusta", avatarFileId: processing.id }),
          "FILE_NOT_READY",
          409,
        );
        await expectUnchanged();
      });

      it("a file attached elsewhere → 409 FILE_ALREADY_ATTACHED, and the old avatar stays", async () => {
        const current = await readyAvatar();
        await patchMe({ avatarFileId: current.id }).expect(200);
        const attached = await insertReadyFile(db, owner.id, "avatar", {
          attachedToType: "user_logo",
          attachedToId: owner.id,
          attachedAt: new Date(),
        });

        expectProblem(
          await patchMe({ firstName: "Augusta", avatarFileId: attached.id }),
          "FILE_ALREADY_ATTACHED",
          409,
        );
        await expectUnchanged(current.id);
        expect((await reloadFile(current)).status).toBe("ready");
      });
    });

    it("user B can't claim user A's avatar, and A's profile is untouched (§9 row 27)", async () => {
      const avatar = await readyAvatar();
      await patchMe({ avatarFileId: avatar.id }).expect(200);
      const userB = await insertUser(db);
      const tokenB = await issueAccessToken(app, userB.id);

      expectProblem(await patchMe({ avatarFileId: avatar.id }, tokenB), "NOT_FOUND", 404);
      const meB = await http().get("/me").set(authHeader(tokenB));
      expect(meB.body).toMatchObject({ id: userB.id, avatarFileId: null });
      expect((await reloadUser()).avatarFileId).toBe(avatar.id);
    });

    it("two concurrent avatar changes leave one avatar set and the other unattached (§9 row 26)", async () => {
      const a = await readyAvatar();
      const b = await readyAvatar();

      const responses = await Promise.all([
        patchMe({ avatarFileId: a.id }),
        patchMe({ avatarFileId: b.id }),
      ]);

      expect(responses.map((r) => r.status)).toEqual([200, 200]);
      const winner = (await reloadUser()).avatarFileId;
      expect([a.id, b.id]).toContain(winner);
      const loser = winner === a.id ? b : a;
      expect(await reloadFile(winner === a.id ? a : b)).toMatchObject({
        status: "ready",
        attachedToType: "user_avatar",
      });
      expect((await reloadFile(loser)).status).toBe("deleted");
    });
  });
});
