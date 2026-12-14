import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import type { Database } from "@/core/database/database.types.js";
import { isUniqueViolation } from "@/core/database/errors/pg-errors.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { FilesService } from "@/modules/files/files.service.js";
import { isEmailVerified } from "./domain/email-verification.js";
import type { AuthProvider } from "./domain/identity.js";
import { UsersRepository } from "./users.repository.js";
import type { UserIdentityRow, UserRow } from "./users.tables.js";

export interface SenderAddress {
  line1: string | null;
  line2: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  country: string | null;
}

export interface SenderProfile {
  name: string;
  email: string;
  timezone: string;
  businessName: string;
  legalName: string | null;
  taxId: string | null;
  address: SenderAddress;
  logoUrl: string | null;
  logoFileId: string | null;
}

export interface NewPasswordUser {
  email: string;
  name: string;
  timezone?: string;
  passwordHash: string;
}

export interface ProviderIdentity {
  provider: AuthProvider;
  subject: string;
  /** The email the provider gave, kept for support (TRD §4.3). */
  email: string | null;
}

export interface NewProviderUser {
  email: string;
  name: string;
  identity: ProviderIdentity;
}

/**
 * The identity a new provider user was to get is already linked to another user (a concurrent
 * callback won). The transaction rolls back; the caller decides again (TRD §9 row 16).
 */
export class ProviderIdentityTakenError extends Error {
  override readonly name = "ProviderIdentityTakenError";
}

const EMAIL_UNIQUE_CONSTRAINT = "users_email_key";

@Injectable()
export class UsersService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly usersRepository: UsersRepository,
    private readonly filesService: FilesService,
  ) {}

  /** The user, or `null`: for the authentication guard, which treats a missing user as a bad token. */
  async findById(id: string): Promise<UserRow | null> {
    return this.usersRepository.findById(id);
  }

  /** By email, case-insensitively (`email` is citext). */
  async findByEmail(email: string): Promise<UserRow | null> {
    return this.usersRepository.findByEmail(email);
  }

  /**
   * Creates an unverified user with a password. Returns `null` when the email is taken, including
   * by a sign-up racing this one (TRD §9 row 2): the caller treats both as "exists".
   */
  async createWithPassword(data: NewPasswordUser): Promise<UserRow | null> {
    try {
      return await this.db.transaction((tx) =>
        this.usersRepository.insert(tx, { ...data, emailVerifiedAt: null }),
      );
    } catch (err) {
      if (isUniqueViolation(err, EMAIL_UNIQUE_CONSTRAINT)) return null;
      throw err;
    }
  }

  /** The link of `(provider, subject)`, or `null`. */
  async findIdentity(provider: AuthProvider, subject: string): Promise<UserIdentityRow | null> {
    return this.usersRepository.findIdentity(provider, subject);
  }

  /**
   * Creates a user from a provider sign-in, verified at `verifiedAt` and without a password, and
   * links the identity, in one transaction (TRD §5.1, §5.2). Throws on a unique violation (the
   * email or the identity was taken meanwhile) and `ProviderIdentityTakenError`: the caller
   * decides again.
   */
  async createFromProvider(
    { email, name, identity }: NewProviderUser,
    verifiedAt: Date,
  ): Promise<UserRow> {
    return this.db.transaction(async (tx) => {
      const user = await this.usersRepository.insert(tx, {
        email,
        name,
        passwordHash: null,
        emailVerifiedAt: verifiedAt,
      });
      const linked = await this.usersRepository.linkIdentity(tx, { ...identity, userId: user.id });
      if (linked.userId !== user.id) throw new ProviderIdentityTakenError();
      return user;
    });
  }

  /**
   * Links the identity to the user. A concurrent link of the same identity is absorbed
   * (`ON CONFLICT DO NOTHING` + reload): the row returned says who holds it.
   */
  async linkIdentity(userId: string, identity: ProviderIdentity): Promise<UserIdentityRow> {
    return this.db.transaction((tx) =>
      this.usersRepository.linkIdentity(tx, { ...identity, userId }),
    );
  }

  async updatePasswordHash(id: string, hash: string): Promise<void> {
    await this.usersRepository.updatePasswordHash(this.db, id, hash);
  }

  /**
   * Records `email` as verified for the user, if it is still their address (TRD §5.1). `true` also
   * when it already was verified, so a retried link answers the same (§9 row 9). `false` when the
   * address changed since the link was sent, or the user is gone.
   */
  async markEmailVerified(id: string, email: string, at: Date): Promise<boolean> {
    if (await this.usersRepository.markEmailVerified(this.db, id, email, at)) return true;
    const user = await this.usersRepository.findById(id);
    return user !== null && sameEmail(user.email, email) && isEmailVerified(user);
  }

  /** The avatar's public URL, or `null` without one. */
  async avatarUrlFor(user: Pick<UserRow, "id" | "avatarFileId">): Promise<string | null> {
    if (!user.avatarFileId) return null;
    return this.filesService.publicUrlFor(user.id, user.avatarFileId);
  }

  async getById(id: string): Promise<UserRow> {
    const user = await this.usersRepository.findById(id);
    if (!user) throw notFound();
    return user;
  }

  async getTimezone(ownerId: string): Promise<string> {
    return (await this.getById(ownerId)).timezone;
  }

  async getSenderProfile(ownerId: string): Promise<SenderProfile> {
    const row = await this.usersRepository.findSenderProfile(ownerId);
    if (!row) throw notFound();
    const { user, business } = row;
    const logoFileId = business?.logoFileId ?? null;

    return {
      name: user.name,
      email: user.email,
      timezone: user.timezone,
      businessName: business?.businessName ?? user.name,
      legalName: business?.legalName ?? null,
      taxId: business?.taxId ?? null,
      address: {
        line1: business?.addressLine1 ?? null,
        line2: business?.addressLine2 ?? null,
        city: business?.city ?? null,
        region: business?.region ?? null,
        postalCode: business?.postalCode ?? null,
        country: business?.country ?? null,
      },
      logoUrl: logoFileId ? await this.filesService.publicUrlFor(ownerId, logoFileId) : null,
      logoFileId,
    };
  }
}

/** `users.email` is citext: compare as Postgres does. */
const sameEmail = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

const notFound = () => new AppException(PlatformErrors.NOT_FOUND, { detail: "User not found." });
