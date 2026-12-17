import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { type PublicLinksConfig, publicLinksConfig } from "@/config/public-links.config.js";
import { revealToken, sealToken } from "@/core/crypto/index.js";
import type { PublicLinkKind } from "./public-link-kinds.js";

const TOKEN_BYTES = 32;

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
      ciphertext: sealToken(token, this.config.encryptionKey),
    };
  }

  hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  reveal(ciphertext: string): string | null {
    const keys = [this.config.encryptionKey];
    if ("previousEncryptionKey" in this.config) keys.push(this.config.previousEncryptionKey);
    return revealToken(ciphertext, keys);
  }

  urlFor(kind: PublicLinkKind, token: string): string {
    return `${this.config.frontendBaseUrl}/p/${kind}/${token}`;
  }
}
