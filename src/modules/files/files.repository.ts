import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import type { FilePurpose, FileVisibility, SystemPurpose } from "@/core/storage/file-purposes.js";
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

export interface NewSystemFile {
  ownerId: string;
  purpose: SystemPurpose;
  visibility: FileVisibility;
  originalName: string;
  declaredContentType: string;
  declaredSizeBytes: number;
}

/** The record a file is attached to, e.g. `{ type: "expense", id: expenseId }`. */
export interface FileAttachmentRef {
  type: string;
  id: string;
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

  /** A worker-generated file: unattached, `processing` until its object is written. */
  async insertSystemFile(tx: DbExecutor, data: NewSystemFile): Promise<FileRow> {
    const [row] = await tx
      .insert(files)
      .values({ ...data, source: "system", status: "processing" })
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
   * Attaches a `ready` file of `purpose` to `ref`, unless it's attached to another record.
   * Claiming it again for the same `ref` keeps the first `attached_at`. Returns `null` when
   * nothing matched, so the caller can reload the row to pick the error.
   */
  async claimForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    purpose: FilePurpose,
    ref: FileAttachmentRef,
    attachedAt: Date,
  ): Promise<FileRow | null> {
    const [row] = await tx
      .update(files)
      .set({
        attachedToType: ref.type,
        attachedToId: ref.id,
        attachedAt: sql`coalesce(${files.attachedAt}, ${attachedAt})`,
      })
      .where(
        and(
          eq(files.id, id),
          eq(files.ownerId, ownerId),
          eq(files.purpose, purpose),
          eq(files.status, "ready"),
          or(
            isNull(files.attachedToId),
            and(eq(files.attachedToType, ref.type), eq(files.attachedToId, ref.id)),
          ),
        ),
      )
      .returning();
    return row ?? null;
  }

  /**
   * Moves the file to `deleted` if its status is in `from`. With `unattachedOnly`, an attached
   * file doesn't match. Returns `null` when nothing matched.
   */
  async markDeletedForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    from: readonly FileStatus[],
    deletedAt: Date,
    { unattachedOnly = false }: { unattachedOnly?: boolean } = {},
  ): Promise<FileRow | null> {
    const [row] = await tx
      .update(files)
      .set({ status: "deleted", deletedAt })
      .where(
        and(
          eq(files.id, id),
          eq(files.ownerId, ownerId),
          inArray(files.status, [...from]),
          unattachedOnly ? isNull(files.attachedToId) : undefined,
        ),
      )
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

  /**
   * `processing` rows not updated since `updatedBefore`, in id order. Re-enqueuing an upload
   * leaves its row unchanged, so the caller pages with `afterId` (the last id it saw) instead
   * of selecting the same rows again.
   */
  // system
  async findStuckProcessing(
    updatedBefore: Date,
    limit: number,
    afterId: string | null = null,
    tx: DbExecutor = this.db,
  ): Promise<FileRow[]> {
    return tx
      .select()
      .from(files)
      .where(
        and(
          eq(files.status, "processing"),
          lt(files.updatedAt, updatedBefore),
          afterId ? gt(files.id, afterId) : undefined,
        ),
      )
      .orderBy(asc(files.id))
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

  /**
   * Unattached `ready` files, uploads and system files alike: a generated PDF stays unattached
   * until its owning module claims it.
   */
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
        and(eq(files.status, "ready"), isNull(files.attachedToId), lt(files.readyAt, readyBefore)),
      )
      .orderBy(asc(files.readyAt))
      .limit(limit);
  }

  /**
   * Moves an unattached `ready` file to `deleted`. The attachment is checked in the same
   * statement, so a file claimed since it was selected doesn't match and `null` is returned.
   */
  // system
  async deleteOrphan(tx: DbExecutor, id: string, deletedAt: Date): Promise<FileRow | null> {
    const [row] = await tx
      .update(files)
      .set({ status: "deleted", deletedAt })
      .where(and(eq(files.id, id), eq(files.status, "ready"), isNull(files.attachedToId)))
      .returning();
    return row ?? null;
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
