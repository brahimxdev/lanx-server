import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import type { AuthProvider } from "./domain/identity.js";
import {
  type BusinessProfileRow,
  businessProfiles,
  type NewBusinessProfileRow,
  type UserIdentityRow,
  type UserRow,
  userIdentities,
  users,
} from "./users.tables.js";

export interface NewUser {
  email: string;
  firstName: string;
  lastName?: string | null;
  timezone?: string;
  passwordHash: string | null;
  emailVerifiedAt: Date | null;
}

export type UserProfilePatch = Partial<Pick<UserRow, "firstName" | "lastName" | "timezone">>;

export type BusinessProfilePatch = Partial<
  Omit<NewBusinessProfileRow, "ownerId" | "logoFileId" | "createdAt" | "updatedAt">
>;

export interface NewUserIdentity {
  userId: string;
  provider: AuthProvider;
  subject: string;
  email: string | null;
}

/** The column a `set*` call replaced: the caller releases the previous file. */
export interface PreviousFile {
  previousFileId: string | null;
}

/** A user and their business profile, as one row (`business` is null without a profile). */
export interface SenderProfileRow {
  user: Pick<UserRow, "id" | "firstName" | "lastName" | "email" | "timezone">;
  business: BusinessProfileRow | null;
}

@Injectable()
export class UsersRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async insert(tx: DbExecutor, data: NewUser): Promise<UserRow> {
    const [row] = await tx.insert(users).values(data).returning();
    if (!row) throw new Error("Insert into users returned no row");
    return row;
  }

  async findById(id: string, tx: DbExecutor = this.db): Promise<UserRow | null> {
    const [row] = await tx.select().from(users).where(eq(users.id, id)).limit(1);
    return row ?? null;
  }

  async findByEmail(email: string, tx: DbExecutor = this.db): Promise<UserRow | null> {
    const [row] = await tx.select().from(users).where(eq(users.email, email)).limit(1);
    return row ?? null;
  }

  async updatePasswordHash(tx: DbExecutor, id: string, hash: string): Promise<UserRow | null> {
    const [row] = await tx
      .update(users)
      .set({ passwordHash: hash })
      .where(eq(users.id, id))
      .returning();
    return row ?? null;
  }

  async markEmailVerified(tx: DbExecutor, id: string, email: string, at: Date): Promise<boolean> {
    const rows = await tx
      .update(users)
      .set({ emailVerifiedAt: at })
      .where(and(eq(users.id, id), eq(users.email, email), isNull(users.emailVerifiedAt)))
      .returning({ id: users.id });
    return rows.length > 0;
  }

  async updateProfile(
    tx: DbExecutor,
    id: string,
    patch: UserProfilePatch,
  ): Promise<UserRow | null> {
    const [row] = await tx.update(users).set(patch).where(eq(users.id, id)).returning();
    return row ?? null;
  }

  async setAvatar(tx: DbExecutor, id: string, fileId: string | null): Promise<PreviousFile> {
    const { rows } = await tx.execute<{ previous_file_id: string | null }>(sql`
      with previous as (
        select ${users.id} as id, ${users.avatarFileId} as file_id
        from ${users} where ${users.id} = ${id} for update
      )
      update ${users} set avatar_file_id = ${fileId}, updated_at = now()
      from previous where ${users}.id = previous.id
      returning previous.file_id as previous_file_id`);
    return { previousFileId: rows[0]?.previous_file_id ?? null };
  }

  async findBusinessProfile(
    ownerId: string,
    tx: DbExecutor = this.db,
  ): Promise<BusinessProfileRow | null> {
    const [row] = await tx
      .select()
      .from(businessProfiles)
      .where(eq(businessProfiles.ownerId, ownerId))
      .limit(1);
    return row ?? null;
  }

  async upsertBusinessProfile(
    tx: DbExecutor,
    ownerId: string,
    patch: BusinessProfilePatch,
  ): Promise<BusinessProfileRow> {
    const [row] = await tx
      .insert(businessProfiles)
      .values({ ...patch, ownerId })
      .onConflictDoUpdate({
        target: businessProfiles.ownerId,
        set: { ...patch, updatedAt: sql`now()` },
      })
      .returning();
    if (!row) throw new Error("Upsert into business_profiles returned no row");
    return row;
  }

  async setLogo(tx: DbExecutor, ownerId: string, fileId: string | null): Promise<PreviousFile> {
    const { rows } = await tx.execute<{ previous_file_id: string | null }>(sql`
      with previous as (
        select ${businessProfiles.logoFileId} as file_id
        from ${businessProfiles} where ${businessProfiles.ownerId} = ${ownerId} for update
      ), upserted as (
        insert into ${businessProfiles} (owner_id, logo_file_id) values (${ownerId}, ${fileId})
        on conflict (owner_id) do update set logo_file_id = excluded.logo_file_id, updated_at = now()
      )
      select (select file_id from previous) as previous_file_id`);
    return { previousFileId: rows[0]?.previous_file_id ?? null };
  }

  async findIdentity(
    provider: AuthProvider,
    subject: string,
    tx: DbExecutor = this.db,
  ): Promise<UserIdentityRow | null> {
    const [row] = await tx
      .select()
      .from(userIdentities)
      .where(and(eq(userIdentities.provider, provider), eq(userIdentities.subject, subject)))
      .limit(1);
    return row ?? null;
  }

  async linkIdentity(tx: DbExecutor, data: NewUserIdentity): Promise<UserIdentityRow> {
    await tx
      .insert(userIdentities)
      .values(data)
      .onConflictDoNothing({ target: [userIdentities.provider, userIdentities.subject] });
    const row = await this.findIdentity(data.provider, data.subject, tx);
    if (!row) throw new Error("linkIdentity found no row after insert");
    return row;
  }

  async findSenderProfile(
    ownerId: string,
    tx: DbExecutor = this.db,
  ): Promise<SenderProfileRow | null> {
    const [row] = await tx
      .select({
        user: {
          id: users.id,
          firstName: users.firstName,
          lastName: users.lastName,
          email: users.email,
          timezone: users.timezone,
        },
        business: businessProfiles,
      })
      .from(users)
      .leftJoin(businessProfiles, eq(businessProfiles.ownerId, users.id))
      .where(eq(users.id, ownerId))
      .limit(1);
    return row ?? null;
  }
}
