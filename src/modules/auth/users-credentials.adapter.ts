import { Injectable } from "@nestjs/common";
import { PasswordHasher } from "@nestjs/authentication";
import { UsersService } from "@/modules/users/users.service.js";
import type { UserRow } from "@/modules/users/users.tables.js";

export interface RegisterProfile {
  firstName: string;
  lastName: string | null;
  timezone?: string;
}

/** A new account, or the one that already had the email. */
export type RegisterResult = { created: true; user: UserRow } | { created: false; user: UserRow };

/**
 * Email and password accounts, on `UsersService` and the package's `PasswordHasher`. The package
 * documents this class as an example only (it ships none), so it lives here.
 *
 * Timing: `register` hashes exactly once on both branches, and `verify` always runs one check,
 * against a dummy hash when there is no account or no password (TRD §9 row 3).
 */
@Injectable()
export class CredentialsService {
  constructor(
    private readonly usersService: UsersService,
    private readonly passwordHasher: PasswordHasher,
  ) {}

  async register(
    email: string,
    password: string,
    profile: RegisterProfile,
  ): Promise<RegisterResult> {
    const passwordHash = await this.passwordHasher.hash(password);
    const user = await this.usersService.createWithPassword({ email, passwordHash, ...profile });
    if (user) return { created: true, user };

    const existing = await this.usersService.findByEmail(email);
    if (!existing) throw new Error("Email was taken but no user has it");
    return { created: false, user: existing };
  }

  /** The user, or `null` for an unknown email, a wrong password, or an account without one. */
  async verify(email: string, password: string): Promise<UserRow | null> {
    const found = await this.usersService.findByEmail(email);
    const valid = await this.passwordHasher.verify(password, found?.passwordHash);
    return valid && found ? found : null;
  }

  /** Stores a fresh hash when the stored one used weaker parameters (TRD §5.3). */
  async rehashIfNeeded(user: UserRow, password: string): Promise<void> {
    if (!user.passwordHash || !this.passwordHasher.needsRehash(user.passwordHash)) return;
    await this.usersService.updatePasswordHash(user.id, await this.passwordHasher.hash(password));
  }
}
