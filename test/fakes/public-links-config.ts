import type { PublicLinksConfig } from "@/config/index.js";

export const TEST_PUBLIC_LINKS_CONFIG = {
  encryptionKey: Buffer.alloc(32, 7),
  frontendBaseUrl: "https://app.lanx.example",
} as const satisfies PublicLinksConfig;
