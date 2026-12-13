import { Injectable } from "@nestjs/common";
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

@Injectable()
export class UsersService {
  constructor(
    private readonly usersRepository: UsersRepository,
    private readonly filesService: FilesService,
  ) {}

  /** The user, or `null`: for the authentication guard, which treats a missing user as a bad token. */
  async findById(id: string): Promise<UserRow | null> {
    return this.usersRepository.findById(id);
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
