import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { lt, or, type SQL, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Database } from "@/core/database/database.types.js";
import { emailTokens, oidcLogins, refreshTokens, sessions } from "./auth.tables.js";

/** How long a single refresh token stays after its own expiry, while its family lives on. */
export const REFRESH_TOKEN_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

export interface AuthPruneCounts {
  sessions: number;
  refreshTokens: number;
  oidcLogins: number;
  emailTokens: number;
}

/** System maintenance of the authentication store's tables. The store owns the package writes. */
@Injectable()
export class AuthRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  /**
   * Deletes expired rows, `batch` at a time, until a batch comes up short. Deleting what is
   * already gone does nothing, so a second run deletes nothing.
   */
  // system
  async pruneExpired(now: Date, batch: number): Promise<AuthPruneCounts> {
    const refreshCutoff = new Date(now.getTime() - REFRESH_TOKEN_GRACE_MS);
    return {
      sessions: await this.pruneTable(sessions, lt(sessions.expiresAt, now), batch),
      refreshTokens: await this.pruneTable(
        refreshTokens,
        or(lt(refreshTokens.familyExpiresAt, now), lt(refreshTokens.expiresAt, refreshCutoff))!,
        batch,
      ),
      oidcLogins: await this.pruneTable(oidcLogins, lt(oidcLogins.expiresAt, now), batch),
      emailTokens: await this.pruneTable(emailTokens, lt(emailTokens.expiresAt, now), batch),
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
