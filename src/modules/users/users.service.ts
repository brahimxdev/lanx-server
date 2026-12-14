import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { isCheckViolation, isUniqueViolation } from "@/core/database/errors/pg-errors.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { OTHER_PROFESSION, professionLabel } from "@/core/reference/index.js";
import { FilesService } from "@/modules/files/files.service.js";
import { isEmailVerified } from "./domain/email-verification.js";
import { fullName } from "./domain/person-name.js";
import type { AuthProvider } from "./domain/identity.js";
import { toBusinessProfilePatch } from "./users.mapper.js";
import {
  type BusinessProfilePatch,
  type UserProfilePatch,
  UsersRepository,
} from "./users.repository.js";
import {
  PROFESSION_OTHER_NEEDS_OTHER,
  type UpdateBusinessProfileRequest,
  type UpdateProfileRequest,
} from "./users.schemas.js";
import type { BusinessProfileRow, UserIdentityRow, UserRow } from "./users.tables.js";

export interface SenderAddress {
  line1: string | null;
  line2: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  country: string | null;
}

export interface SenderProfile {
  firstName: string;
  lastName: string | null;
  email: string;
  timezone: string;
  businessName: string;
  legalName: string | null;
  taxId: string | null;
  /** The profession as documents print it (`Web developer`, or the owner's own words). */
  profession: string | null;
  address: SenderAddress;
  logoUrl: string | null;
  logoFileId: string | null;
}

/** A user with their avatar's public URL, for `toUserResponse`. */
export interface UserProfile {
  user: UserRow;
  avatarUrl: string | null;
}

/** The business profile (`null` before the first `PATCH`) with its logo's public URL. */
export interface BusinessProfile {
  profile: BusinessProfileRow | null;
  logoUrl: string | null;
}

export interface NewPasswordUser {
  email: string;
  firstName: string;
  lastName?: string | null;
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
  firstName: string;
  lastName: string | null;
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
    { email, firstName, lastName, identity }: NewProviderUser,
    verifiedAt: Date,
  ): Promise<UserRow> {
    return this.db.transaction(async (tx) => {
      const user = await this.usersRepository.insert(tx, {
        email,
        firstName,
        lastName,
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

  async getProfile(ownerId: string): Promise<UserProfile> {
    const user = await this.getById(ownerId);
    return { user, avatarUrl: await this.avatarUrlFor(user) };
  }

  /**
   * Updates the name, timezone and avatar in one transaction (TRD §6). A new avatar is claimed before
   * the column is written and the previous one released; a claim error rolls the whole update
   * back (§9 row 25). Under concurrent changes `setAvatar` locks the row and returns the id it
   * replaced, so each request releases what it actually displaced (§9 row 26).
   */
  async updateProfile(
    ownerId: string,
    { firstName, lastName, timezone, avatarFileId }: UpdateProfileRequest,
  ): Promise<UserProfile> {
    const user = await this.db.transaction(async (tx) => {
      const current = await this.usersRepository.findById(ownerId, tx);
      if (!current) throw notFound();

      const patch: UserProfilePatch = {
        ...(firstName !== undefined && { firstName }),
        ...(lastName !== undefined && { lastName: lastName || null }),
        ...(timezone !== undefined && { timezone }),
      };
      if (Object.keys(patch).length > 0) {
        await this.usersRepository.updateProfile(tx, ownerId, patch);
      }

      if (avatarFileId !== undefined && avatarFileId !== current.avatarFileId) {
        if (avatarFileId !== null) {
          await this.filesService.claim(tx, {
            ownerId,
            fileId: avatarFileId,
            purpose: "avatar",
            ref: { type: "user_avatar", id: ownerId },
          });
        }
        const { previousFileId } = await this.usersRepository.setAvatar(tx, ownerId, avatarFileId);
        if (previousFileId && previousFileId !== avatarFileId) {
          await this.filesService.release(tx, { ownerId, fileId: previousFileId });
        }
      }

      const updated = await this.usersRepository.findById(ownerId, tx);
      if (!updated) throw notFound();
      return updated;
    });
    return { user, avatarUrl: await this.avatarUrlFor(user) };
  }

  async getBusinessProfile(ownerId: string): Promise<BusinessProfile> {
    const profile = await this.usersRepository.findBusinessProfile(ownerId);
    return { profile, logoUrl: await this.logoUrlFor(ownerId, profile) };
  }

  /**
   * Upserts the business profile and changes the logo in one transaction (TRD §6). The upsert
   * creates the row on the first call and otherwise sets only the fields given; it also locks the
   * row, so the logo read after it is current. The logo follows the avatar pattern: claim the new
   * file, `setLogo`, release the one it replaced; a claim error rolls everything back (§9 row 25).
   */
  async updateBusinessProfile(
    ownerId: string,
    body: UpdateBusinessProfileRequest,
  ): Promise<BusinessProfile> {
    const { logoFileId } = body;
    const profile = await this.db
      .transaction(async (tx) => {
        const current = await this.usersRepository.upsertBusinessProfile(
          tx,
          ownerId,
          await this.withStoredProfession(tx, ownerId, toBusinessProfilePatch(body)),
        );

        if (logoFileId !== undefined && logoFileId !== current.logoFileId) {
          if (logoFileId !== null) {
            await this.filesService.claim(tx, {
              ownerId,
              fileId: logoFileId,
              purpose: "logo",
              ref: { type: "user_logo", id: ownerId },
            });
          }
          const { previousFileId } = await this.usersRepository.setLogo(tx, ownerId, logoFileId);
          if (previousFileId && previousFileId !== logoFileId) {
            await this.filesService.release(tx, { ownerId, fileId: previousFileId });
          }
          return this.usersRepository.findBusinessProfile(ownerId, tx);
        }
        return current;
      })
      .catch((err: unknown) => {
        throw isCheckViolation(err, PROFESSION_OTHER_CONSTRAINT) ? professionOtherRefused() : err;
      });
    return { profile, logoUrl: await this.logoUrlFor(ownerId, profile) };
  }

  private async logoUrlFor(
    ownerId: string,
    profile: Pick<BusinessProfileRow, "logoFileId"> | null,
  ): Promise<string | null> {
    if (!profile?.logoFileId) return null;
    return this.filesService.publicUrlFor(ownerId, profile.logoFileId);
  }

  async getTimezone(ownerId: string): Promise<string> {
    return (await this.getById(ownerId)).timezone;
  }

  /**
   * A `PATCH` may send `professionOther` alone, to reword an `other` profession. Postgres checks
   * the upsert's INSERT row before it falls back to the update, and that row has no profession, so
   * add the stored `other` (unchanged by the update). With any other stored profession, refuse.
   * Every other pairing is refused by `business_profiles_profession_other_check` itself.
   */
  private async withStoredProfession(
    tx: DbExecutor,
    ownerId: string,
    patch: BusinessProfilePatch,
  ): Promise<BusinessProfilePatch> {
    if (patch.professionOther == null || patch.profession !== undefined) return patch;
    const stored = await this.usersRepository.findBusinessProfile(ownerId, tx);
    if (stored?.profession !== OTHER_PROFESSION) throw professionOtherRefused();
    return { ...patch, profession: OTHER_PROFESSION };
  }

  async getSenderProfile(ownerId: string): Promise<SenderProfile> {
    const row = await this.usersRepository.findSenderProfile(ownerId);
    if (!row) throw notFound();
    const { user, business } = row;
    const logoFileId = business?.logoFileId ?? null;

    return {
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      timezone: user.timezone,
      businessName: business?.businessName ?? fullName(user.firstName, user.lastName),
      legalName: business?.legalName ?? null,
      taxId: business?.taxId ?? null,
      profession: professionLabel(business?.profession ?? null, business?.professionOther ?? null),
      address: {
        line1: business?.addressLine1 ?? null,
        line2: business?.addressLine2 ?? null,
        city: business?.city ?? null,
        region: business?.region ?? null,
        postalCode: business?.postalCode ?? null,
        country: business?.country ?? null,
      },
      logoUrl: await this.logoUrlFor(ownerId, { logoFileId }),
      logoFileId,
    };
  }
}

/**
 * Set by the database: `professionOther` with a stored profession other than `other`. Only the
 * merged row knows, since a `PATCH` may send `professionOther` alone.
 */
const PROFESSION_OTHER_CONSTRAINT = "business_profiles_profession_other_check";

const professionOtherRefused = () =>
  new AppException(PlatformErrors.VALIDATION_FAILED, {
    extensions: { errors: [{ path: "professionOther", message: PROFESSION_OTHER_NEEDS_OTHER }] },
  });

/** `users.email` is citext: compare as Postgres does. */
const sameEmail = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

const notFound = () => new AppException(PlatformErrors.NOT_FOUND, { detail: "User not found." });
