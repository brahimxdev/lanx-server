import { registerAs, type ConfigType } from "@nestjs/config";
import { z } from "zod";
import { appConfig } from "./app.config.js";
import { encryptionKey } from "./encryption-key.js";
import { parseEnv } from "./parse-env.js";

const publicLinksEnvSchema = z.object({
  PUBLIC_LINK_ENCRYPTION_KEY: encryptionKey,
  PUBLIC_LINK_ENCRYPTION_KEY_PREVIOUS: z.preprocess(
    (value) => (value === "" ? undefined : value),
    encryptionKey.optional(),
  ),
});

export const publicLinksConfig = registerAs("publicLinks", () => {
  const env = parseEnv(publicLinksEnvSchema, "publicLinks");

  return {
    encryptionKey: env.PUBLIC_LINK_ENCRYPTION_KEY,
    ...(env.PUBLIC_LINK_ENCRYPTION_KEY_PREVIOUS !== undefined && {
      previousEncryptionKey: env.PUBLIC_LINK_ENCRYPTION_KEY_PREVIOUS,
    }),
    frontendBaseUrl: new URL(appConfig().frontEndDomain).origin,
  } as const;
});

export type PublicLinksConfig = ConfigType<typeof publicLinksConfig>;
