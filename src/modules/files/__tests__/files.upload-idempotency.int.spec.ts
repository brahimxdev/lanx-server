import {
  type CanActivate,
  type ExecutionContext,
  Global,
  type INestApplication,
  Module,
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { NodeAdapter } from "@nestjs/platform-node";
import { getDiskToken, InMemoryDisk } from "@nestjs/storage";
import { Test } from "@nestjs/testing";
import { eq } from "drizzle-orm";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { filesConfig, storageConfig } from "@/config/index.js";
import { AppException, ErrorsModule } from "@/core/errors/index.js";
import type { AuthenticatedUser } from "@/core/http/index.js";
import { IdempotencyCoreModule } from "@/core/idempotency/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import { DISKS } from "@/core/storage/index.js";
import { Clock } from "@/core/time/index.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { TEST_STORAGE_CONFIG } from "../../../../test/fakes/storage-config.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  testDatabaseModule,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { FilesController } from "../files.controller.js";
import { FilesErrors } from "../files.errors.js";
import { FilesMapper } from "../files.mapper.js";
import { FilesRepository } from "../files.repository.js";
import { FilesService } from "../files.service.js";
import { files } from "../files.tables.js";

const TEST_OWNER_HEADER = "x-test-owner-id";
const MiB = 1024 * 1024;

/** Stands in for the authentication guard: the owner comes from a test-only header. */
class TestOwnerGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      user?: AuthenticatedUser;
    }>();
    const ownerId = req.headers[TEST_OWNER_HEADER];
    if (typeof ownerId === "string") req.user = { id: ownerId, emailVerified: true };
    return true;
  }
}

const receipt = {
  purpose: "receipt",
  fileName: "fuel.pdf",
  contentType: "application/pdf",
  sizeBytes: 482_113,
};

/** Resolves when `release` is called: holds a handler mid-flight. */
const gate = () => {
  let release!: () => void;
  const opened = new Promise<void>((resolve) => (release = resolve));
  return { opened, release };
};

/**
 * The optional `Idempotency-Key` on `POST /files/uploads` (02-03), through the real interceptor,
 * the Postgres store and the real Files service.
 */
describe("POST /files/uploads with Idempotency-Key", () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let service: FilesService;
  let ownerA: UserRow;
  let ownerB: UserRow;

  beforeAll(async () => {
    db = connectTestDatabase();
    const clock = new FakeClock();

    @Global()
    @Module({
      providers: [
        { provide: Clock, useValue: clock },
        { provide: APP_GUARD, useClass: TestOwnerGuard },
        {
          provide: getDiskToken(DISKS.private),
          useValue: new InMemoryDisk({
            signedUrls: { baseUrl: "https://api.example.test/storage", keys: ["k".repeat(32)] },
          }),
        },
        { provide: storageConfig.KEY, useValue: TEST_STORAGE_CONFIG },
        {
          provide: filesConfig.KEY,
          useValue: { ownerQuotaBytes: 1024 * MiB, maxPendingUploads: 20 },
        },
      ],
      exports: [Clock, getDiskToken(DISKS.private), storageConfig.KEY, filesConfig.KEY],
    })
    class TestEnvironmentModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        testDatabaseModule(db),
        TestEnvironmentModule,
        ErrorsModule,
        OutboxCoreModule.forRoot("api"),
        IdempotencyCoreModule.forRoot("api"),
      ],
      controllers: [FilesController],
      providers: [FilesService, FilesRepository, FilesMapper],
    }).compile();

    service = moduleRef.get(FilesService);
    app = moduleRef.createNestApplication(new NodeAdapter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    ownerA = await insertUser(db);
    ownerB = await insertUser(db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const createUpload = (ownerId: string, key: string | undefined, body: object = receipt) => {
    const req = request(app.getHttpServer()).post("/files/uploads").set(TEST_OWNER_HEADER, ownerId);
    if (key !== undefined) req.set("Idempotency-Key", key);
    return req.send(body);
  };

  const fileRowsOf = (ownerId: string) => db.select().from(files).where(eq(files.ownerId, ownerId));

  it("replays the first 201 for a retry with the same key and body, creating one file", async () => {
    const first = await createUpload(ownerA.id, "key-1");
    const second = await createUpload(ownerA.id, "key-1");

    expect(first.status).toBe(201);
    expect(first.headers["idempotent-replayed"]).toBeUndefined();
    expect(second.status).toBe(201);
    expect(second.headers["idempotent-replayed"]).toBe("true");
    expect(second.body).toEqual(first.body);
    expect(await fileRowsOf(ownerA.id)).toHaveLength(1);
  });

  it("refuses the same key with a different body: 422 IDEMPOTENCY_KEY_REUSED", async () => {
    expect((await createUpload(ownerA.id, "key-1")).status).toBe(201);

    const reused = await createUpload(ownerA.id, "key-1", { ...receipt, fileName: "other.pdf" });

    expect(reused.status).toBe(422);
    expect(reused.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(reused.body).toMatchObject({ errorCode: "IDEMPOTENCY_KEY_REUSED", statusCode: 422 });
    expect(await fileRowsOf(ownerA.id)).toHaveLength(1);
  });

  it("answers 409 IDEMPOTENCY_KEY_IN_USE with Retry-After while the first request runs", async () => {
    const hold = gate();
    const entered = gate();
    const original = service.createUpload.bind(service);
    vi.spyOn(service, "createUpload").mockImplementationOnce(async (...args) => {
      entered.release();
      await hold.opened;
      return original(...args);
    });

    const first = createUpload(ownerA.id, "key-1").then((res) => res);
    await entered.opened;

    const duplicate = await createUpload(ownerA.id, "key-1");
    expect(duplicate.status).toBe(409);
    expect(duplicate.headers["retry-after"]).toBe("1");
    expect(duplicate.body).toMatchObject({ errorCode: "IDEMPOTENCY_KEY_IN_USE", statusCode: 409 });

    hold.release();
    expect((await first).status).toBe(201);
    expect(await fileRowsOf(ownerA.id)).toHaveLength(1);
  });

  it("behaves as before without a key: every request creates a file", async () => {
    const first = await createUpload(ownerA.id, undefined);
    const second = await createUpload(ownerA.id, undefined);

    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.headers["idempotent-replayed"]).toBeUndefined();
    expect(second.body.file.id).not.toBe(first.body.file.id);
    expect(await fileRowsOf(ownerA.id)).toHaveLength(2);
  });

  it("scopes keys to the owner: user B's identical key and body don't replay A's response", async () => {
    const forA = await createUpload(ownerA.id, "shared-key");
    const forB = await createUpload(ownerB.id, "shared-key");

    expect([forA.status, forB.status]).toEqual([201, 201]);
    expect(forB.headers["idempotent-replayed"]).toBeUndefined();
    expect(forB.body.file.id).not.toBe(forA.body.file.id);
    expect(await fileRowsOf(ownerA.id)).toHaveLength(1);
    expect(await fileRowsOf(ownerB.id)).toHaveLength(1);
  });

  it.each([
    ["too long", "k".repeat(256)],
    ["non-ASCII", "clé"],
  ])("refuses a %s key: 400 IDEMPOTENCY_KEY_INVALID", async (_label, key) => {
    const res = await createUpload(ownerA.id, key);

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ errorCode: "IDEMPOTENCY_KEY_INVALID", statusCode: 400 });
    expect(await fileRowsOf(ownerA.id)).toHaveLength(0);
  });

  it("doesn't store a 4xx: it keeps its own code, and a retry with the key runs again", async () => {
    vi.spyOn(service, "createUpload").mockRejectedValueOnce(
      new AppException(FilesErrors.FILE_QUOTA_EXCEEDED),
    );

    const refused = await createUpload(ownerA.id, "key-1");
    expect(refused.status).toBe(FilesErrors.FILE_QUOTA_EXCEEDED.status);
    expect(refused.body).toMatchObject({ errorCode: "FILE_QUOTA_EXCEEDED" });

    const retried = await createUpload(ownerA.id, "key-1");
    expect(retried.status).toBe(201);
    expect(retried.headers["idempotent-replayed"]).toBeUndefined();
    expect(await fileRowsOf(ownerA.id)).toHaveLength(1);
  });
});
