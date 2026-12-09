import {
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  Injectable,
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { getDrizzleToken } from "@nestjs/drizzle";
import { NodeAdapter } from "@nestjs/platform-node";
import { getDiskToken, type StorageDisk } from "@nestjs/storage";
import { Test } from "@nestjs/testing";
import { eq } from "drizzle-orm";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "@/app.module.js";
import type { Database } from "@/core/database/database.types.js";
import type { AuthenticatedUser } from "@/core/http/index.js";
import { DISKS } from "@/core/storage/index.js";
import { files } from "@/modules/files/files.tables.js";
import type { CreateUploadResponse } from "@/modules/files/files.schemas.js";
import { users } from "@/modules/users/users.tables.js";
import { insertUser } from "../factories/users.js";

const TEST_OWNER_HEADER = "x-test-owner-id";

/** Stands in for the auth guard until it exists: the owner comes from a test-only header. */
@Injectable()
class TestOwnerGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      user?: AuthenticatedUser;
    }>();
    const ownerId = req.headers[TEST_OWNER_HEADER];
    if (typeof ownerId === "string") req.user = { id: ownerId };
    return true;
  }
}

/**
 * Runs against the storage configured by `STORAGE_*` (the R2 dev bucket today) and the
 * database in `DB_URL`, which must be migrated. Cleans up its rows and staging objects.
 */
describe("Files uploads (e2e)", () => {
  let app: INestApplication<App>;
  let db: Database;
  let privateDisk: StorageDisk;
  let ownerId: string;
  const stagingKeys: string[] = [];

  const body = Buffer.from("%PDF-1.7\n% e2e upload intent test\n%%EOF\n");

  const createUpload = async (): Promise<CreateUploadResponse> => {
    const res = await request(app.getHttpServer())
      .post("/files/uploads")
      .set(TEST_OWNER_HEADER, ownerId)
      .send({
        purpose: "receipt",
        fileName: "fuel.pdf",
        contentType: "application/pdf",
        sizeBytes: body.length,
      });
    expect(res.status).toBe(201);
    const created = res.body as CreateUploadResponse;
    stagingKeys.push(`staging/${ownerId}/${created.file.id}`);
    return created;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      providers: [{ provide: APP_GUARD, useClass: TestOwnerGuard }],
    }).compile();
    app = moduleRef.createNestApplication(new NodeAdapter());
    await app.init();

    db = app.get<Database>(getDrizzleToken());
    privateDisk = app.get<StorageDisk>(getDiskToken(DISKS.private));
    ownerId = (await insertUser(db)).id;
  });

  afterAll(async () => {
    if (ownerId) {
      await privateDisk.delete(stagingKeys).catch(() => undefined);
      await db.delete(files).where(eq(files.ownerId, ownerId));
      await db.delete(users).where(eq(users.id, ownerId));
    }
    await app?.close();
  });

  it("creates an intent whose URL accepts exactly the declared upload", async () => {
    const { file, upload } = await createUpload();

    expect(file).toMatchObject({ purpose: "receipt", status: "pending", originalName: "fuel.pdf" });
    expect(upload).toMatchObject({
      method: "PUT",
      headers: { "Content-Type": "application/pdf", "Content-Length": String(body.length) },
    });

    const put = await fetch(upload.url, { method: upload.method, headers: upload.headers, body });
    expect(put.status).toBe(200);
  });

  it("refuses a PUT with a different Content-Type than the one signed", async () => {
    const { upload } = await createUpload();
    const headers = new Headers(upload.headers);
    headers.set("Content-Type", "image/png");

    const put = await fetch(upload.url, { method: upload.method, headers, body });
    expect(put.status).toBe(403);
  });

  it("answers 401 without an authenticated owner", async () => {
    const res = await request(app.getHttpServer()).post("/files/uploads").send({
      purpose: "receipt",
      fileName: "fuel.pdf",
      contentType: "application/pdf",
      sizeBytes: 10,
    });
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ errorCode: "UNAUTHORIZED" });
  });

  it("answers 422 VALIDATION_FAILED for an unknown field", async () => {
    const res = await request(app.getHttpServer())
      .post("/files/uploads")
      .set(TEST_OWNER_HEADER, ownerId)
      .send({
        purpose: "receipt",
        fileName: "a.pdf",
        contentType: "application/pdf",
        sizeBytes: 10,
        bucket: "x",
      });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ errorCode: "VALIDATION_FAILED" });
  });

  it("answers 422 FILE_PURPOSE_NOT_UPLOADABLE for a system purpose", async () => {
    const res = await request(app.getHttpServer())
      .post("/files/uploads")
      .set(TEST_OWNER_HEADER, ownerId)
      .send({
        purpose: "invoice_pdf",
        fileName: "a.pdf",
        contentType: "application/pdf",
        sizeBytes: 10,
      });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ errorCode: "FILE_PURPOSE_NOT_UPLOADABLE" });
  });
});
