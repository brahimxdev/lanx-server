import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { type PublicLinksConfig, publicLinksConfig } from "@/config/public-links.config.js";
import type { PublicLinkKind } from "./public-link-kinds.js";

const TOKEN_BYTES = 32;
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface IssuedPublicLink {
  token: string;
  hash: string;
  ciphertext: string;
}

@Injectable()
export class PublicLinksService {
  constructor(@Inject(publicLinksConfig.KEY) private readonly config: PublicLinksConfig) {}

  issue(): IssuedPublicLink {
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    return {
      token,
      hash: this.hashToken(token),
      ciphertext: this.encrypt(token, this.config.encryptionKey),
    };
  }

  hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  reveal(ciphertext: string): string | null {
    const sealed = Buffer.from(ciphertext, "base64url");
    if (sealed.length <= IV_BYTES + TAG_BYTES) return null;

    const keys = [this.config.encryptionKey];
    if ("previousEncryptionKey" in this.config) keys.push(this.config.previousEncryptionKey);
    for (const key of keys) {
      const token = this.decrypt(sealed, key);
      if (token !== null) return token;
    }
    return null;
  }

  urlFor(kind: PublicLinkKind, token: string): string {
    return `${this.config.frontendBaseUrl}/p/${kind}/${token}`;
  }

  private encrypt(token: string, key: Buffer): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    const body = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
  }

  private decrypt(sealed: Buffer, key: Buffer): string | null {
    const iv = sealed.subarray(0, IV_BYTES);
    const tag = sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const body = sealed.subarray(IV_BYTES + TAG_BYTES);
    try {
      const decipher = createDecipheriv(ALGORITHM, key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
    } catch {
      return null;
    }
  }
}
