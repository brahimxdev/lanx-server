import { randomUUID } from "node:crypto";
import {
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  Module,
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { NodeAdapter } from "@nestjs/platform-node";
import { Test } from "@nestjs/testing";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorsModule } from "@/core/errors/index.js";
import { type AuthenticatedUser, ThrottlingModule } from "@/core/http/index.js";
import {
  connectTestRedis,
  flushTestRedis,
  testRedisConfigModule,
} from "../../../../test/setup/redis.js";
import { FilesController } from "../files.controller.js";
import { FilesMapper } from "../files.mapper.js";
import { FilesService } from "../files.service.js";

const TEST_OWNER_HEADER = "x-test-owner-id";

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

/** Registered before ThrottlingModule, as HttpCoreModule is in AppModule. */
@Module({ providers: [{ provide: APP_GUARD, useClass: TestOwnerGuard }] })
class TestAuthModule {}

const uploadBody = {
  purpose: "receipt",
  fileName: "fuel.pdf",
  contentType: "application/pdf",
  sizeBytes: 1_000,
};

/**
 * The Files per-user limits (Files TRD §9, 02 TRD §10) through the real guard chain and Redis.
 * The service is stubbed: this is about the throttler, not about uploads.
 */
describe("FilesController rate limits", () => {
  let redis: Redis;
  let app: INestApplication<App>;

  beforeAll(async () => {
    redis = connectTestRedis();
    const moduleRef = await Test.createTestingModule({
      imports: [testRedisConfigModule(), TestAuthModule, ErrorsModule, ThrottlingModule],
      controllers: [FilesController],
      providers: [
        {
          provide: FilesService,
          useValue: {
            createUpload: vi.fn(async () => ({})),
            completeUpload: vi.fn(async () => ({})),
          },
        },
        {
          provide: FilesMapper,
          useValue: {
            toCreateUploadResponse: () => ({ ok: true }),
            toFileResponse: () => ({ ok: true }),
          },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication(new NodeAdapter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
  });

  beforeEach(async () => {
    await flushTestRedis(redis);
  });

  const createUpload = (ownerId: string) =>
    request(app.getHttpServer())
      .post("/files/uploads")
      .set(TEST_OWNER_HEADER, ownerId)
      .send(uploadBody);

  const complete = (ownerId: string) =>
    request(app.getHttpServer())
      .post(`/files/${randomUUID()}/complete`)
      .set(TEST_OWNER_HEADER, ownerId);

  it("refuses the 31st upload intent from one user in a minute; another user is unaffected", async () => {
    const userA = randomUUID();
    const userB = randomUUID();

    for (let i = 0; i < 30; i++) expect((await createUpload(userA)).status).toBe(201);

    const refused = await createUpload(userA);
    expect(refused.status).toBe(429);
    expect(refused.headers["retry-after"]).toBe("60");
    expect(refused.body).toMatchObject({ errorCode: "TOO_MANY_REQUESTS", statusCode: 429 });

    // Same IP, another user: the per-user count is separate (and the IP's 100 isn't reached).
    expect((await createUpload(userB)).status).toBe(201);
  });

  it("allows 60 completions per user per minute", async () => {
    const user = randomUUID();
    for (let i = 0; i < 60; i++) expect((await complete(user)).status).toBe(200);
    expect((await complete(user)).status).toBe(429);
  });
});
