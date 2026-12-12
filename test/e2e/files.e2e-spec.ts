import { randomUUID } from "node:crypto";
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
import { Test, type TestingModule } from "@nestjs/testing";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "@/app.module.js";
import { AppConfigModule } from "@/config/config.module.js";
import { storageConfig, type StorageConfig } from "@/config/index.js";
import { DatabaseModule } from "@/core/database/database.module.js";
import type { Database } from "@/core/database/database.types.js";
import type { AuthenticatedUser } from "@/core/http/index.js";
import { AppStorageModule, DISKS, type UploadPurpose, publicUrl } from "@/core/storage/index.js";
import { TimeModule } from "@/core/time/index.js";
import { FileProcessingService } from "@/modules/files/file-processing.service.js";
import { FilesRepository } from "@/modules/files/files.repository.js";
import { type FileRow, files } from "@/modules/files/files.tables.js";
import type {
  CreateUploadResponse,
  DownloadUrlResponse,
  FileResponse,
} from "@/modules/files/files.schemas.js";
import { users } from "@/modules/users/users.tables.js";
import { insertUser } from "../factories/users.js";
import { fileFixture } from "../fixtures/files/fixtures.js";

const TEST_OWNER_HEADER = "x-test-owner-id";

/** Upload, process and serve: several round trips to real storage and its CDN. */
const PROCESSING_TIMEOUT_MS = 30_000;

/** Longer than a 1-second signed URL lives, with room for clock skew between us and the store. */
const EXPIRED_URL_WAIT_MS = 4_000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
 * Runs against the storage configured by `STORAGE_*` (the R2 dev buckets today) and the
 * database in `DB_URL`, which must be migrated. The storage token must reach both buckets, as
 * the worker's does. Cleans up its rows and objects.
 */
describe("Files uploads (e2e)", () => {
  let app: INestApplication<App>;
  let db: Database;
  let privateDisk: StorageDisk;
  let publicDisk: StorageDisk;
  let worker: TestingModule;
  let processing: FileProcessingService;
  let publicBaseUrl: string;
  let ownerId: string;
  const stagingKeys: string[] = [];
  const publicKeys: string[] = [];
  const privateKeys: string[] = [];
  const fileIds: string[] = [];

  const body = Buffer.from("%PDF-1.7\n% e2e upload intent test\n%%EOF\n");

  interface UploadSpec {
    purpose: UploadPurpose;
    fileName: string;
    contentType: string;
    bytes: Buffer;
  }

  const receipt: UploadSpec = {
    purpose: "receipt",
    fileName: "fuel.pdf",
    contentType: "application/pdf",
    bytes: body,
  };

  const createUpload = async (spec: UploadSpec = receipt): Promise<CreateUploadResponse> => {
    const res = await request(app.getHttpServer())
      .post("/files/uploads")
      .set(TEST_OWNER_HEADER, ownerId)
      .send({
        purpose: spec.purpose,
        fileName: spec.fileName,
        contentType: spec.contentType,
        sizeBytes: spec.bytes.length,
      });
    expect(res.status).toBe(201);
    const created = res.body as CreateUploadResponse;
    stagingKeys.push(`staging/${ownerId}/${created.file.id}`);
    fileIds.push(created.file.id);
    return created;
  };

  /** Intent → PUT → complete → the worker's processing, as the queue would run it. */
  const uploadAndProcess = async (spec: UploadSpec): Promise<FileRow> => {
    const { file, upload } = await createUpload(spec);
    const put = await fetch(upload.url, {
      method: upload.method,
      headers: upload.headers,
      body: spec.bytes,
    });
    expect(put.status).toBe(200);

    const completed = await request(app.getHttpServer())
      .post(`/files/${file.id}/complete`)
      .set(TEST_OWNER_HEADER, ownerId);
    expect(completed.status).toBe(200);

    await processing.process(file.id, { isLastAttempt: false });

    const [row] = await db.select().from(files).where(eq(files.id, file.id));
    if (!row) throw new Error(`File ${file.id} is gone`);
    if (row.storageKey) {
      (row.visibility === "public" ? publicKeys : privateKeys).push(row.storageKey);
    }
    return row;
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
    publicBaseUrl = app.get<StorageConfig>(storageConfig.KEY).buckets.public.baseUrl;
    ownerId = (await insertUser(db)).id;

    // The worker's side, without Redis or the outbox relay: the test calls process() itself.
    worker = await Test.createTestingModule({
      imports: [
        AppConfigModule,
        TimeModule,
        DatabaseModule.forRoot("worker"),
        AppStorageModule.forRoot("worker"),
      ],
      providers: [FilesRepository, FileProcessingService],
    }).compile();
    await worker.init();
    processing = worker.get(FileProcessingService);
    publicDisk = worker.get<StorageDisk>(getDiskToken(DISKS.public));
  });

  afterAll(async () => {
    if (ownerId) {
      await privateDisk.delete([...stagingKeys, ...privateKeys]).catch(() => undefined);
      if (publicKeys.length > 0) await publicDisk.delete(publicKeys).catch(() => undefined);
      if (fileIds.length > 0) {
        await db.execute(sql`delete from nest_outbox.messages where key in ${fileIds}`);
      }
      await db.delete(files).where(eq(files.ownerId, ownerId));
      await db.delete(users).where(eq(users.id, ownerId));
    }
    await worker?.close();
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

  it("completes an uploaded file and moves it to processing", async () => {
    const { file, upload } = await createUpload();
    const put = await fetch(upload.url, { method: upload.method, headers: upload.headers, body });
    expect(put.status).toBe(200);

    const res = await request(app.getHttpServer())
      .post(`/files/${file.id}/complete`)
      .set(TEST_OWNER_HEADER, ownerId);

    expect(res.status).toBe(200);
    expect(res.body as FileResponse).toMatchObject({ id: file.id, status: "processing" });
  });

  it("processes an uploaded avatar into a public WebP", async () => {
    const file = await uploadAndProcess({
      purpose: "avatar",
      fileName: "me.jpg",
      contentType: "image/jpeg",
      bytes: fileFixture("photo.jpg"),
    });

    expect(file).toMatchObject({
      status: "ready",
      storageKey: `avatar/${file.id}.webp`,
      contentType: "image/webp",
      width: 512,
      height: 512,
      stagingKey: null,
    });

    const served = await fetch(publicUrl(publicBaseUrl, `avatar/${file.id}.webp`));
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/webp");
    await served.arrayBuffer();
  }, PROCESSING_TIMEOUT_MS);

  it("rejects an EXE renamed to .png as type_not_allowed", async () => {
    const file = await uploadAndProcess({
      purpose: "avatar",
      fileName: "me.png",
      contentType: "image/png",
      bytes: fileFixture("renamed-exe.png"),
    });

    expect(file).toMatchObject({
      status: "rejected",
      rejectionReason: "type_not_allowed",
      stagingKey: null,
      storageKey: null,
    });
  }, PROCESSING_TIMEOUT_MS);

  const processedReceipt = () =>
    uploadAndProcess({
      purpose: "receipt",
      fileName: "fuel.pdf",
      contentType: "application/pdf",
      bytes: fileFixture("receipt.pdf"),
    });

  it("polls a processed receipt as ready and downloads it through a signed URL", async () => {
    const file = await processedReceipt();

    const polled = await request(app.getHttpServer())
      .get(`/files/${file.id}`)
      .set(TEST_OWNER_HEADER, ownerId);
    expect(polled.status).toBe(200);
    expect(polled.body as FileResponse).toMatchObject({
      id: file.id,
      status: "ready",
      contentType: "application/pdf",
      sizeBytes: fileFixture("receipt.pdf").length,
      url: null,
    });

    const res = await request(app.getHttpServer())
      .post(`/files/${file.id}/download-url`)
      .set(TEST_OWNER_HEADER, ownerId)
      .send({ disposition: "attachment" });
    expect(res.status).toBe(200);
    const { url, expiresAt } = res.body as DownloadUrlResponse;
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());

    const download = await fetch(url);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toMatch(/^attachment;.*fuel\.pdf/);
    expect(Buffer.from(await download.arrayBuffer())).toEqual(fileFixture("receipt.pdf"));
  }, PROCESSING_TIMEOUT_MS);

  it("refuses a signed download URL once it has expired", async () => {
    const file = await processedReceipt();
    if (!file.storageKey) throw new Error(`File ${file.id} has no storage key`);
    const url = await privateDisk.signedUrl(file.storageKey, { expiresIn: "1s" });

    await wait(EXPIRED_URL_WAIT_MS);

    const download = await fetch(url);
    expect(download.status).toBe(403);
    await download.arrayBuffer();
  }, PROCESSING_TIMEOUT_MS + EXPIRED_URL_WAIT_MS);

  it("answers 404 NOT_FOUND on both read routes for another owner's file", async () => {
    const { file } = await createUpload();
    const otherOwnerId = randomUUID();

    const read = await request(app.getHttpServer())
      .get(`/files/${file.id}`)
      .set(TEST_OWNER_HEADER, otherOwnerId);
    const download = await request(app.getHttpServer())
      .post(`/files/${file.id}/download-url`)
      .set(TEST_OWNER_HEADER, otherOwnerId)
      .send({});

    for (const res of [read, download]) {
      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ errorCode: "NOT_FOUND" });
    }
  });

  it("answers 409 FILE_NOT_READY for a download before processing", async () => {
    const { file } = await createUpload();

    const res = await request(app.getHttpServer())
      .post(`/files/${file.id}/download-url`)
      .set(TEST_OWNER_HEADER, ownerId)
      .send({});
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ errorCode: "FILE_NOT_READY" });
  });

  it("answers 422 VALIDATION_FAILED for a file id that isn't a UUID", async () => {
    const res = await request(app.getHttpServer())
      .post("/files/not-a-uuid/complete")
      .set(TEST_OWNER_HEADER, ownerId);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ errorCode: "VALIDATION_FAILED" });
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
