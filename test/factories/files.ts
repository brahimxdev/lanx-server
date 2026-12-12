import { randomUUID } from "node:crypto";
import type { DbExecutor } from "@/core/database/database.types.js";
import { type FilePurpose, getPurpose, isPublicPurpose } from "@/core/storage/file-purposes.js";
import { privateKey, publicKey, stagingKey } from "@/core/storage/storage-keys.js";
import { type FileRow, files, type NewFileRow } from "@/modules/files/files.tables.js";
import type { NewPendingFile } from "@/modules/files/files.repository.js";

const HOUR_MS = 60 * 60 * 1000;

/** Input for `FilesRepository.insertPending`: a 10-minute receipt upload. */
export const buildPendingFile = (
  ownerId: string,
  overrides: Partial<NewPendingFile> = {},
): NewPendingFile => {
  const id = overrides.id ?? randomUUID();
  return {
    ownerId,
    purpose: "receipt",
    visibility: "private",
    originalName: "fuel.pdf",
    declaredContentType: "application/pdf",
    declaredSizeBytes: 482_113,
    stagingKey: stagingKey(ownerId, id),
    uploadExpiresAt: new Date(Date.now() + HOUR_MS / 6),
    ...overrides,
    id,
  };
};

/** Inserts a row in any state, for tests that need one the API can't create directly. */
export const insertFile = async (
  db: DbExecutor,
  ownerId: string,
  overrides: Partial<NewFileRow> = {},
): Promise<FileRow> => {
  const [row] = await db
    .insert(files)
    .values({ ...buildPendingFile(ownerId), source: "upload", ...overrides })
    .returning();
  if (!row) throw new Error("insertFile returned no row");
  return row;
};

/** The fields a `ready` row must carry (TRD §4.3 check constraint). */
export const readyFields = (ownerId: string, id: string) => ({
  status: "ready" as const,
  storageKey: privateKey(ownerId, "receipt", id),
  contentType: "application/pdf",
  sizeBytes: 480_000,
  checksumSha256: "a".repeat(64),
  readyAt: new Date(),
  stagingKey: null,
});

/**
 * Inserts a `ready` file of `purpose`, keyed and typed as the worker would leave it: public
 * purposes as WebP in the public bucket, private ones as PDFs under the owner's prefix.
 */
export const insertReadyFile = async (
  db: DbExecutor,
  ownerId: string,
  purpose: FilePurpose = "receipt",
  overrides: Partial<NewFileRow> = {},
): Promise<FileRow> => {
  const id = overrides.id ?? randomUUID();
  const isPublic = isPublicPurpose(purpose);
  return insertFile(db, ownerId, {
    ...readyFields(ownerId, id),
    id,
    purpose,
    visibility: getPurpose(purpose).visibility,
    storageKey: isPublic ? publicKey(purpose, id) : privateKey(ownerId, purpose, id),
    contentType: isPublic ? "image/webp" : "application/pdf",
    ...overrides,
  });
};
