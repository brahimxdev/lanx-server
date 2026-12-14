import { randomUUID } from "node:crypto";
import { InMemoryDisk } from "@nestjs/storage";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppException } from "@/core/errors/index.js";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import { publicUrl } from "@/core/storage/index.js";
import { FilesRepository } from "@/modules/files/files.repository.js";
import { FilesService } from "@/modules/files/files.service.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { TEST_STORAGE_CONFIG } from "../../../../test/fakes/storage-config.js";
import { insertFile, insertReadyFile } from "../../../../test/factories/files.js";
import { insertBusinessProfile, insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  testDatabaseModule,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { UsersRepository } from "../users.repository.js";
import { UsersService } from "../users.service.js";

const MiB = 1024 * 1024;

describe("UsersService sender profile and timezone", () => {
  let db: TestDatabase;
  let moduleRef: TestingModule;
  let service: UsersService;

  beforeAll(async () => {
    db = connectTestDatabase();
    moduleRef = await Test.createTestingModule({
      imports: [testDatabaseModule(db), OutboxCoreModule.forRoot("api")],
    }).compile();
    const filesService = new FilesService(
      db,
      new FilesRepository(db),
      new InMemoryDisk(),
      new FakeClock(),
      TEST_STORAGE_CONFIG,
      { ownerQuotaBytes: 1024 * MiB, maxPendingUploads: 20 },
      moduleRef.get(DomainEvents),
    );
    service = new UsersService(db, new UsersRepository(db), filesService);
  });

  afterAll(async () => {
    await moduleRef.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
  });

  it("falls back to the full name for businessName without a business row", async () => {
    const owner = await insertUser(db, {
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      timezone: "Africa/Lagos",
    });

    expect(await service.getSenderProfile(owner.id)).toEqual({
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      timezone: "Africa/Lagos",
      businessName: "Ada Lovelace",
      legalName: null,
      taxId: null,
      profession: null,
      address: {
        line1: null,
        line2: null,
        city: null,
        region: null,
        postalCode: null,
        country: null,
      },
      logoUrl: null,
      logoFileId: null,
    });
  });

  it("falls back to the full name when the business row has no name", async () => {
    const owner = await insertUser(db, { firstName: "Ada", lastName: "Lovelace" });
    await insertBusinessProfile(db, owner.id, { businessName: null, city: "Lagos" });

    expect(await service.getSenderProfile(owner.id)).toMatchObject({
      businessName: "Ada Lovelace",
      address: { city: "Lagos" },
    });
  });

  it("falls back to the first name alone when there is no last name", async () => {
    const owner = await insertUser(db, { firstName: "Ada", lastName: null });

    expect(await service.getSenderProfile(owner.id)).toMatchObject({
      firstName: "Ada",
      lastName: null,
      businessName: "Ada",
    });
  });

  it("returns the business details and the public URL of a ready logo", async () => {
    const owner = await insertUser(db, { firstName: "Ada", lastName: "Lovelace" });
    const logo = await insertReadyFile(db, owner.id, "logo", {
      attachedToType: "user_logo",
      attachedToId: owner.id,
      attachedAt: new Date(),
    });
    await insertBusinessProfile(db, owner.id, {
      businessName: "Ada Studio",
      legalName: "Ada Studio Ltd",
      taxId: "VAT-1",
      addressLine1: "1 Marina",
      addressLine2: "Floor 2",
      city: "Lagos",
      region: "Lagos State",
      postalCode: "101001",
      country: "NG",
      profession: "photographer",
      logoFileId: logo.id,
    });

    expect(await service.getSenderProfile(owner.id)).toMatchObject({
      firstName: "Ada",
      lastName: "Lovelace",
      businessName: "Ada Studio",
      legalName: "Ada Studio Ltd",
      taxId: "VAT-1",
      profession: "Photographer",
      address: {
        line1: "1 Marina",
        line2: "Floor 2",
        city: "Lagos",
        region: "Lagos State",
        postalCode: "101001",
        country: "NG",
      },
      logoUrl: publicUrl(TEST_STORAGE_CONFIG.buckets.public.baseUrl, logo.storageKey!),
      logoFileId: logo.id,
    });
  });

  it("prints the owner's own words for other", async () => {
    const owner = await insertUser(db, { firstName: "Ada" });
    await insertBusinessProfile(db, owner.id, { profession: "other", professionOther: "Florist" });

    expect(await service.getSenderProfile(owner.id)).toMatchObject({ profession: "Florist" });
  });

  it("has no logo URL while the logo file isn't ready", async () => {
    const owner = await insertUser(db);
    const logo = await insertFile(db, owner.id, {
      purpose: "logo",
      visibility: "public",
      status: "processing",
    });
    await insertBusinessProfile(db, owner.id, { logoFileId: logo.id });

    expect(await service.getSenderProfile(owner.id)).toMatchObject({
      logoUrl: null,
      logoFileId: logo.id,
    });
  });

  it("returns the owner's timezone", async () => {
    const owner = await insertUser(db, { timezone: "Europe/London" });

    expect(await service.getTimezone(owner.id)).toBe("Europe/London");
  });

  it("answers NOT_FOUND for an unknown user", async () => {
    const id = randomUUID();

    for (const call of [
      () => service.getSenderProfile(id),
      () => service.getTimezone(id),
      () => service.getById(id),
    ]) {
      const err = await call().then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(err).toBeInstanceOf(AppException);
      expect((err as AppException).code).toBe("NOT_FOUND");
    }
  });
});
