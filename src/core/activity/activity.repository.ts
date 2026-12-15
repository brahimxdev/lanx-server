import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, eq } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { afterKey, type KeysetCursor, keysetOrder } from "@/core/database/keyset.js";
import type { ActivitySubjectType } from "./activity-types.js";
import {
  type ActivityEventRow,
  activityEvents,
  type NewActivityEventRow,
} from "./activity.tables.js";

export interface ListActivityOptions {
  limit: number;
  after?: KeysetCursor | undefined;
}

const COLUMNS = { id: activityEvents.id };

@Injectable()
export class ActivityRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async insert(tx: DbExecutor, data: NewActivityEventRow): Promise<ActivityEventRow> {
    const [row] = await tx.insert(activityEvents).values(data).returning();
    if (!row) throw new Error("activity_events insert returned no row");
    return row;
  }

  // Fetches limit + 1. The owner filter always applies, so a forged cursor only moves within these rows.
  async listForSubjectForOwner(
    ownerId: string,
    subjectType: ActivitySubjectType,
    subjectId: string,
    options: ListActivityOptions,
    tx: DbExecutor = this.db,
  ): Promise<ActivityEventRow[]> {
    return tx
      .select()
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.ownerId, ownerId),
          eq(activityEvents.subjectType, subjectType),
          eq(activityEvents.subjectId, subjectId),
          options.after === undefined ? undefined : afterKey(COLUMNS, "desc", options.after),
        ),
      )
      .orderBy(...keysetOrder(COLUMNS, "desc"))
      .limit(options.limit + 1);
  }

  async deleteForSubjectForOwner(
    tx: DbExecutor,
    ownerId: string,
    subjectType: ActivitySubjectType,
    subjectId: string,
  ): Promise<number> {
    const rows = await tx
      .delete(activityEvents)
      .where(
        and(
          eq(activityEvents.ownerId, ownerId),
          eq(activityEvents.subjectType, subjectType),
          eq(activityEvents.subjectId, subjectId),
        ),
      )
      .returning({ id: activityEvents.id });
    return rows.length;
  }
}
