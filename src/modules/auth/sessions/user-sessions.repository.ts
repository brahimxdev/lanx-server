import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, desc, eq, gt, inArray, isNull, lt, ne, type SQL, sql } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import {
  refreshTokens,
  type SessionRevokeReason,
  type SignInMethod,
  type UserSessionRow,
  userSessions,
} from "../auth.tables.js";

export interface SessionStart {
  userId: string;
  deviceIdHash: string;
  signInMethod: SignInMethod;
  userAgent: string | null;
  deviceLabel: string | null;
  ip: string | null;
  now: Date;
  expiresAt: Date;
}

export type SessionRevokeScope =
  | { userId: string; sessionId: string }
  | { userId: string; exceptSessionId: string }
  | { userId: string }
  | { sessionId: string };

const sessionIdClaim = sql<string | null>`${refreshTokens.claims}->>'sid'`;

const scopeWhere = (scope: SessionRevokeScope): SQL[] => [
  ...("userId" in scope ? [eq(userSessions.userId, scope.userId)] : []),
  ...("sessionId" in scope ? [eq(userSessions.id, scope.sessionId)] : []),
  ...("exceptSessionId" in scope ? [ne(userSessions.id, scope.exceptSessionId)] : []),
];

@Injectable()
export class UserSessionsRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  // The device's previous refresh family is retired in the same transaction, so a device holds one family.
  async startForDevice(start: SessionStart): Promise<string> {
    const { now, expiresAt, ...device } = start;
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(userSessions)
        .values({
          ...device,
          createdAt: now,
          lastSignedInAt: now,
          lastActiveAt: now,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: [userSessions.userId, userSessions.deviceIdHash],
          targetWhere: isNull(userSessions.revokedAt),
          set: {
            signInMethod: device.signInMethod,
            userAgent: device.userAgent,
            deviceLabel: device.deviceLabel,
            ip: device.ip,
            lastSignedInAt: now,
            lastActiveAt: now,
            expiresAt,
          },
        })
        .returning({ id: userSessions.id });
      const sessionId = row!.id;
      await this.revokeRefreshTokensOf([sessionId], tx);
      return sessionId;
    });
  }

  async findActive(sessionId: string, now: Date): Promise<UserSessionRow | undefined> {
    const [row] = await this.db
      .select()
      .from(userSessions)
      .where(
        and(
          eq(userSessions.id, sessionId),
          isNull(userSessions.revokedAt),
          gt(userSessions.expiresAt, now),
        ),
      );
    return row;
  }

  async listActive(userId: string, now: Date): Promise<UserSessionRow[]> {
    return this.db
      .select()
      .from(userSessions)
      .where(
        and(
          eq(userSessions.userId, userId),
          isNull(userSessions.revokedAt),
          gt(userSessions.expiresAt, now),
        ),
      )
      .orderBy(desc(userSessions.lastActiveAt), desc(userSessions.id));
  }

  async touch(sessionId: string, now: Date, staleBefore: Date): Promise<void> {
    await this.db
      .update(userSessions)
      .set({ lastActiveAt: now })
      .where(and(eq(userSessions.id, sessionId), lt(userSessions.lastActiveAt, staleBefore)));
  }

  async revoke(
    scope: SessionRevokeScope,
    reason: SessionRevokeReason,
    now: Date,
  ): Promise<string[]> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .update(userSessions)
        .set({ revokedAt: now, revokedReason: reason })
        .where(and(isNull(userSessions.revokedAt), ...scopeWhere(scope)))
        .returning({ id: userSessions.id });
      const ids = rows.map((r) => r.id);
      await this.revokeRefreshTokensOf(ids, tx);
      return ids;
    });
  }

  async sessionIdOfRefreshToken(tokenId: string): Promise<string | undefined> {
    const [row] = await this.db
      .select({ sessionId: sessionIdClaim })
      .from(refreshTokens)
      .where(eq(refreshTokens.id, tokenId));
    return row?.sessionId ?? undefined;
  }

  async sessionIdOfFamily(familyId: string): Promise<string | undefined> {
    const [row] = await this.db
      .select({ sessionId: sessionIdClaim })
      .from(refreshTokens)
      .where(and(eq(refreshTokens.familyId, familyId), sql`${sessionIdClaim} is not null`))
      .limit(1);
    return row?.sessionId ?? undefined;
  }

  private async revokeRefreshTokensOf(sessionIds: string[], executor: DbExecutor): Promise<void> {
    if (sessionIds.length === 0) return;
    await executor
      .update(refreshTokens)
      .set({ revoked: true })
      .where(and(inArray(sessionIdClaim, sessionIds), eq(refreshTokens.revoked, false)));
  }
}
