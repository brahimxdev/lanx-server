import { Injectable } from "@nestjs/common";
import type { DbExecutor } from "@/core/database/database.types.js";
import { decodeCursor, encodeCursor, type Page, toPage } from "@/core/http/index.js";
import { Clock } from "@/core/time/index.js";
import type { ActivityActor, ActivityData, ActivitySubjectType } from "./activity-types.js";
import { ActivityRepository } from "./activity.repository.js";
import type { ActivityEventRow } from "./activity.tables.js";

export interface RecordActivityInput {
  ownerId: string;
  subjectType: ActivitySubjectType;
  subjectId: string;
  action: string;
  actor: ActivityActor;
  data?: ActivityData | undefined;
}

export interface ActivityPageQuery {
  limit: number;
  cursor?: string | undefined;
}

const SORT = "newest";

@Injectable()
export class ActivityRecorder {
  constructor(
    private readonly repository: ActivityRepository,
    private readonly clock: Clock,
  ) {}

  async record(tx: DbExecutor, input: RecordActivityInput): Promise<ActivityEventRow> {
    return this.repository.insert(tx, {
      ownerId: input.ownerId,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      action: input.action,
      actor: input.actor,
      data: input.data ?? {},
      occurredAt: this.clock.now(),
    });
  }

  async listForSubjectForOwner(
    ownerId: string,
    subjectType: ActivitySubjectType,
    subjectId: string,
    query: ActivityPageQuery,
  ): Promise<Page<ActivityEventRow>> {
    const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor, SORT, null);
    const rows = await this.repository.listForSubjectForOwner(ownerId, subjectType, subjectId, {
      limit: query.limit,
      after: after === undefined ? undefined : { id: after.id },
    });
    return toPage(rows, query.limit, (last) => encodeCursor(SORT, { id: last.id }));
  }

  async deleteForSubjectForOwner(
    tx: DbExecutor,
    ownerId: string,
    subjectType: ActivitySubjectType,
    subjectId: string,
  ): Promise<number> {
    return this.repository.deleteForSubjectForOwner(tx, ownerId, subjectType, subjectId);
  }
}
