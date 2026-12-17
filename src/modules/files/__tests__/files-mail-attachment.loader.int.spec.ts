import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { InMemoryDisk } from "@nestjs/storage";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppException } from "@/core/errors/index.js";
import { MailAttachmentNotFoundError } from "@/core/mail/index.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { insertFile } from "../../../../test/factories/files.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { FilesMailAttachmentLoader } from "../files-mail-attachment.loader.js";
import { FilesRepository } from "../files.repository.js";
import { SystemFilesService } from "../system-files.service.js";

const readAll = async (stream: Readable): Promise<Buffer> =>
  Buffer.concat((await stream.toArray()) as Buffer[]);

describe("FilesMailAttachmentLoader", () => {
  let db: TestDatabase;
  let systemFiles: SystemFilesService;
  let loader: FilesMailAttachmentLoader;
  let owner: UserRow;

  beforeAll(() => {
    db = connectTestDatabase();
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    systemFiles = new SystemFilesService(
      db,
      new FilesRepository(db),
      new InMemoryDisk(),
      new InMemoryDisk(),
      new FakeClock(),
    );
    loader = new FilesMailAttachmentLoader(systemFiles);
    owner = await insertUser(db);
  });

  it("opens a stored system file", async () => {
    const pdf = Buffer.from("%PDF-1.7 signed contract");
    const { fileId } = await systemFiles.storeSystemFile({
      ownerId: owner.id,
      purpose: "contract_pdf",
      body: pdf,
      contentType: "application/pdf",
      fileName: "CON-0001-signed.pdf",
    });

    expect(await readAll(await loader.open(fileId))).toEqual(pdf);
  });

  it("answers MailAttachmentNotFoundError for an unknown file", async () => {
    const fileId = randomUUID();

    const error = await loader.open(fileId).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(MailAttachmentNotFoundError);
    expect(error).toMatchObject({ fileId });
  });

  it("passes other errors through for the mail job to retry", async () => {
    const file = await insertFile(db, owner.id, { status: "processing" });

    const error = await loader.open(file.id).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(AppException);
    expect(error).not.toBeInstanceOf(MailAttachmentNotFoundError);
  });
});
