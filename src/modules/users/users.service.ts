import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import type { Database } from "@/core/database/database.types.js";
import { isUniqueViolation } from "@/core/database/errors/pg-errors.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { FilesService } from "@/modules/files/files.service.js";
import { UsersRepository } from "./users.repository.js";
import type { UserRow } from "./users.tables.js";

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

  async updatePasswordHash(id: string, hash: string): Promise<void> {
    await this.usersRepository.updatePasswordHash(this.db, id, hash);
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

const notFound = () => new AppException(PlatformErrors.NOT_FOUND, { detail: "User not found." });
