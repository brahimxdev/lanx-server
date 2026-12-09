import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import type { FilePurpose, FileVisibility } from "@/core/storage/file-purposes.js";
import type { FileStatus } from "./domain/file-status.js";
import { QUOTA_STATUSES } from "./domain/quota.js";
import { type FileRow, files, type NewFileRow } from "./files.tables.js";

export interface NewPendingFile {
  id: string;
  ownerId: string;
  purpose: FilePurpose;
  visibility: FileVisibility;
  originalName: string;
  declaredContentType: string;
  declaredSizeBytes: number;
  stagingKey: string;
  uploadExpiresAt: Date;
}

export type FileStatusPatch = { status: FileStatus } & Partial<
  Pick<
    NewFileRow,
    | "contentType"
    | "sizeBytes"
    | "checksumSha256"
    | "width"
    | "height"
    | "stagingKey"
    | "storageKey"
    | "rejectionReason"
    | "attachedToType"
    | "attachedToId"
    | "attachedAt"
    | "completedAt"
    | "readyAt"
    | "deletedAt"
    | "purgedAt"
  >
>;

@Injectable()
export class FilesRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  // system
  async newId(tx: DbExecutor = this.db): Promise<string> {
    const result = await tx.execute<{ id: string }>(sql`select uuidv7() as id`);
    const id = result.rows[0]?.id;
    if (!id) throw new Error("uuidv7() returned no row");
    return id;
  }

  async insertPending(tx: DbExecutor, data: NewPendingFile): Promise<FileRow> {
    const [row] = await tx
      .insert(files)
      .values({ ...data, source: "upload", status: "pending" })
      .returning();
    if (!row) throw new Error("Insert into files returned no row");
    return row;
  }

  async findByIdForOwner(
    ownerId: string,
    id: string,
    tx: DbExecutor = this.db,
  ): Promise<FileRow | null> {
    const [row] = await tx
      .select()
      .from(files)
      .where(and(eq(files.id, id), eq(files.ownerId, ownerId)))
      .limit(1);
    return row ?? null;
  }

  // system
  async findById(id: string, tx: DbExecutor = this.db): Promise<FileRow | null> {
    const [row] = await tx.select().from(files).where(eq(files.id, id)).limit(1);
    return row ?? null;
  }

  // system
  /**
   * The concurrency guard for every transition: updates the row only while its status is
   * still one of `from`. Returns the updated row, or `null` when the row is missing or has
   * already moved on, which the caller treats as a repeat. Owner-facing callers load the
   * row with `findByIdForOwner` first, in the same transaction.
   */
  async updateStatus(
    tx: DbExecutor,
    id: string,
    from: readonly FileStatus[],
    patch: FileStatusPatch,
  ): Promise<FileRow | null> {
    const [row] = await tx
      .update(files)
      .set(patch)
      .where(and(eq(files.id, id), inArray(files.status, [...from])))
      .returning();
    return row ?? null;
  }

  /**
   * Serialises upload intents per owner until `tx` ends, so parallel requests can't both
   * pass the pending-count and quota checks. The first key namespaces the lock to this use.
   */
  async lockOwnerUploads(tx: DbExecutor, ownerId: string): Promise<void> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('files:uploads'), hashtext(${ownerId}))`,
    );
  }

  async countPendingForOwner(ownerId: string, tx: DbExecutor = this.db): Promise<number> {
    return tx.$count(files, and(eq(files.ownerId, ownerId), eq(files.status, "pending")));
  }

  async sumQuotaBytesForOwner(ownerId: string, tx: DbExecutor = this.db): Promise<number> {
    const [row] = await tx
      .select({
        total: sql<number>`coalesce(sum(
          case when ${files.status} = 'ready'
            then coalesce(${files.sizeBytes}, ${files.declaredSizeBytes})
            else ${files.declaredSizeBytes}
          end), 0)`.mapWith(Number),
      })
      .from(files)
      .where(and(eq(files.ownerId, ownerId), inArray(files.status, [...QUOTA_STATUSES])));
    return row?.total ?? 0;
  }

  // system
  async findStuckProcessing(
    updatedBefore: Date,
    limit: number,
    tx: DbExecutor = this.db,
  ): Promise<FileRow[]> {
    return tx
      .select()
      .from(files)
      .where(and(eq(files.status, "processing"), lt(files.updatedAt, updatedBefore)))
      .orderBy(asc(files.updatedAt))
      .limit(limit);
  }

  // system
  async findExpiredPending(
    expiredBefore: Date,
    limit: number,
    tx: DbExecutor = this.db,
  ): Promise<FileRow[]> {
    return tx
      .select()
      .from(files)
      .where(and(eq(files.status, "pending"), lt(files.uploadExpiresAt, expiredBefore)))
      .orderBy(asc(files.uploadExpiresAt))
      .limit(limit);
  }

  // system
  async findOrphans(
    readyBefore: Date,
    limit: number,
    tx: DbExecutor = this.db,
  ): Promise<FileRow[]> {
    return tx
      .select()
      .from(files)
      .where(
        and(
          eq(files.status, "ready"),
          eq(files.source, "upload"),
          isNull(files.attachedToId),
          lt(files.readyAt, readyBefore),
        ),
      )
      .orderBy(asc(files.readyAt))
      .limit(limit);
  }

  // system
  async findPurgeable(
    deletedBefore: Date,
    limit: number,
    tx: DbExecutor = this.db,
  ): Promise<FileRow[]> {
    return tx
      .select()
      .from(files)
      .where(
        and(
          eq(files.status, "deleted"),
          isNull(files.purgedAt),
          lt(files.deletedAt, deletedBefore),
        ),
      )
      .orderBy(asc(files.deletedAt))
      .limit(limit);
  }
}
