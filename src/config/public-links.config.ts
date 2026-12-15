import { registerAs, type ConfigType } from "@nestjs/config";
import { z } from "zod";
import { appConfig } from "./app.config.js";
import { parseEnv } from "./parse-env.js";

const KEY_BYTES = 32;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const encryptionKey = z
  .string()
  .trim()
  .refine(
    (value) => BASE64.test(value) && Buffer.from(value, "base64").length === KEY_BYTES,
    "Must be 32 bytes, base64 (openssl rand -base64 32)",
  )
  .transform((value) => Buffer.from(value, "base64"));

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
