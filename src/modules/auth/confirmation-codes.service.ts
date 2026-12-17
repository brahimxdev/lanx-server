import { createHmac, hkdfSync, randomInt, timingSafeEqual } from "node:crypto";
import type { EmailTokenPurpose } from "@nestjs/authentication";
import { Inject, Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { type AuthConfig, authConfig } from "@/config/auth.config.js";
import { revealToken, sealToken } from "@/core/crypto/index.js";
import type { Database } from "@/core/database/database.types.js";
import { Clock } from "@/core/time/index.js";
import { ConfirmationCodesRepository } from "./confirmation-codes.repository.js";
import {
  CONFIRMATION_CODE_DIGITS,
  CONFIRMATION_CODE_MAX_ATTEMPTS,
  confirmationCodeExpiresAt,
  formatConfirmationCode,
} from "./domain/confirmation-code.js";

export interface ConfirmationCodeLink {
  userId: string;
  purpose: EmailTokenPurpose;
  url: string;
  expiresAt: Date;
}

// A code stands in for the link token it was sent with, so redeeming one runs the package's own flow.
@Injectable()
export class ConfirmationCodesService {
  private readonly hashKey: Buffer;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly codes: ConfirmationCodesRepository,
    private readonly clock: Clock,
    @Inject(authConfig.KEY) private readonly auth: AuthConfig,
  ) {
    this.hashKey = Buffer.from(
      hkdfSync("sha256", auth.codeEncryptionKey, Buffer.alloc(0), "lanx:auth-code-hash", 32),
    );
  }

  async issue({ userId, purpose, url, expiresAt }: ConfirmationCodeLink): Promise<string> {
    const token = new URL(url).searchParams.get("token");
    if (!token) throw new Error(`The ${purpose} link carries no token`);

    const code = formatConfirmationCode(randomInt(0, 10 ** CONFIRMATION_CODE_DIGITS));
    const now = this.clock.now();
    await this.codes.replace(this.db, {
      userId,
      purpose,
      codeHash: this.hash(userId, purpose, code).toString("hex"),
      tokenCiphertext: sealToken(token, this.auth.codeEncryptionKey),
      createdAt: now,
      expiresAt: confirmationCodeExpiresAt(now, expiresAt),
    });
    return code;
  }

  async redeem(userId: string, purpose: EmailTokenPurpose, code: string): Promise<string | null> {
    const row = await this.codes.attempt(
      this.db,
      userId,
      purpose,
      this.clock.now(),
      CONFIRMATION_CODE_MAX_ATTEMPTS,
    );
    if (!row) return null;
    if (!timingSafeEqual(Buffer.from(row.codeHash, "hex"), this.hash(userId, purpose, code))) {
      return null;
    }

    const ciphertext = await this.codes.consume(this.db, row.id);
    return ciphertext ? revealToken(ciphertext, [this.auth.codeEncryptionKey]) : null;
  }

  private hash(userId: string, purpose: EmailTokenPurpose, code: string): Buffer {
    return createHmac("sha256", this.hashKey).update(`${purpose}:${userId}:${code}`).digest();
  }
}
