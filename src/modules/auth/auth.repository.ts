import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, isNotNull, lt, or, type SQL, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Database } from "@/core/database/database.types.js";
import {
  authCodes,
  emailTokens,
  oidcLogins,
  refreshTokens,
  sessions,
  userSessions,
} from "./auth.tables.js";

export const REFRESH_TOKEN_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
export const REVOKED_SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface AuthPruneCounts {
  sessions: number;
  refreshTokens: number;
  oidcLogins: number;
  emailTokens: number;
  userSessions: number;
  authCodes: number;
}

@Injectable()
export class AuthRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  // system
  async pruneExpired(now: Date, batch: number): Promise<AuthPruneCounts> {
    const refreshCutoff = new Date(now.getTime() - REFRESH_TOKEN_GRACE_MS);
    const revokedCutoff = new Date(now.getTime() - REVOKED_SESSION_RETENTION_MS);
    return {
      sessions: await this.pruneTable(sessions, lt(sessions.expiresAt, now), batch),
      refreshTokens: await this.pruneTable(
        refreshTokens,
        or(lt(refreshTokens.familyExpiresAt, now), lt(refreshTokens.expiresAt, refreshCutoff))!,
        batch,
      ),
      oidcLogins: await this.pruneTable(oidcLogins, lt(oidcLogins.expiresAt, now), batch),
      emailTokens: await this.pruneTable(emailTokens, lt(emailTokens.expiresAt, now), batch),
      userSessions: await this.pruneTable(
        userSessions,
        or(
          lt(userSessions.expiresAt, now),
          and(isNotNull(userSessions.revokedAt), lt(userSessions.revokedAt, revokedCutoff)),
        )!,
        batch,
      ),
      authCodes: await this.pruneTable(authCodes, lt(authCodes.expiresAt, now), batch),
    };
  }

  private async pruneTable(table: PgTable, expired: SQL, batch: number): Promise<number> {
    let deleted = 0;
    for (;;) {
      const { rows } = await this.db.execute<{ deleted: number }>(
        sql`delete from ${table} where ${expired}
            and ctid in (select ctid from ${table} where ${expired} limit ${batch})
            returning 1 as deleted`,
      );
      const count = rows.length;
      deleted += count;
      if (count < batch) return deleted;
    }
  }
}
