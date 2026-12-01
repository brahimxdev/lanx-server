import { Test } from "@nestjs/testing";
import { InMemoryDisk, StorageModule } from "@nestjs/storage";
import { describe, expect, it } from "vitest";
import { storageConfig, type StorageConfig } from "@/config/index.js";
import { AppException, type DefinedError } from "@/core/errors/index.js";
import { FilesErrors } from "./files.errors.js";
import { FilesService } from "./files.service.js";

const PNG = Buffer.concat([
  Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]),
  Buffer.alloc(32),
]);

const config = {
  incomingPrefix: "incoming",
  uploadUrlExpiresIn: "5m",
  downloadUrlExpiresIn: "5m",
} as StorageConfig;

const setup = async () => {
  const signedUrls = { baseUrl: "https://api.test/files", keys: ["k".repeat(32)] };
  const disks = {
    public: new InMemoryDisk({ publicUrl: "https://cdn.test", signedUrls }),
    private: new InMemoryDisk({ signedUrls }),
  };

  const moduleRef = await Test.createTestingModule({
    imports: [StorageModule.forRoot({ default: "private", disks })],
    providers: [FilesService, { provide: storageConfig.KEY, useValue: config }],
  }).compile();

  return { service: moduleRef.get(FilesService), disks };
};

const expectError = async (promise: Promise<unknown>, error: DefinedError) => {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(AppException);
  expect((err as AppException).code).toBe(error.code);
};

describe("FilesService", () => {
  describe("createUpload", () => {
    it("signs an upload to the incoming prefix of the kind's disk", async () => {
      const { service } = await setup();

      const ticket = await service.createUpload({
        kind: "image",
        contentType: "image/png",
        size: 48,
      });

      expect(ticket.key).toMatch(/^incoming\/images\/[0-9a-f-]{36}\.png$/);
      expect(ticket.method).toBe("PUT");
    });

    it("rejects a type the kind doesn't accept", async () => {
      const { service } = await setup();

      await expectError(
        service.createUpload({ kind: "image", contentType: "image/svg+xml", size: 10 }),
        FilesErrors.FILE_TYPE_NOT_ALLOWED,
      );
    });

    it("rejects a file over the kind's size limit", async () => {
      const { service } = await setup();

      await expectError(
        service.createUpload({ kind: "image", contentType: "image/png", size: 6 * 1024 * 1024 }),
        FilesErrors.FILE_TOO_LARGE,
      );
    });
  });

  describe("completeUpload", () => {
    it("moves a verified upload out of incoming and returns its public url", async () => {
      const { service, disks } = await setup();
      const { key } = await service.createUpload({
        kind: "image",
        contentType: "image/png",
        size: PNG.length,
      });
      await disks.public.put(key, PNG, { contentType: "image/png" });

      const file = await service.completeUpload({ kind: "image", key });

      expect(file.key).toBe(key.replace("incoming/", ""));
      expect(file.url).toBe(`https://cdn.test/${file.key}`);
      expect(disks.public.keys()).toEqual([file.key]);
    });

    it("deletes an upload whose bytes don't match its declared type", async () => {
      const { service, disks } = await setup();
      const { key } = await service.createUpload({
        kind: "image",
        contentType: "image/png",
        size: 48,
      });
      await disks.public.put(key, Buffer.alloc(48, "<"), { contentType: "image/png" });

      await expectError(service.completeUpload({ kind: "image", key }), FilesErrors.FILE_TYPE_NOT_ALLOWED);
      expect(disks.public.keys()).toEqual([]);
    });

    it("refuses a key that was never uploaded", async () => {
      const { service } = await setup();
      const { key } = await service.createUpload({
        kind: "image",
        contentType: "image/png",
        size: 48,
      });

      await expectError(service.completeUpload({ kind: "image", key }), FilesErrors.FILE_UPLOAD_NOT_FOUND);
    });

    it("refuses a key outside the kind's incoming prefix", async () => {
      const { service } = await setup();

      await expectError(
        service.completeUpload({ kind: "image", key: "documents/secret.pdf" }),
        FilesErrors.FILE_UPLOAD_NOT_FOUND,
      );
    });
  });

  it("returns a signed url for a private file", async () => {
    const { service } = await setup();

    const url = await service.url("document", "documents/report.pdf");

    expect(url).toMatch(/^https:\/\/api\.test\/files\?/);
  });
});
