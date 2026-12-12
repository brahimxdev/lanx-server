import { registerAs, type ConfigType } from "@nestjs/config";
import type { Duration } from "@nestjs/storage";
import { z } from "zod";
import { parseEnv } from "./parse-env.js";

export const STAGING_PREFIX = "staging";

const httpUrl = z.url({ protocol: /^https?$/ });

const optionalHttpUrl = z.preprocess((v) => (v === "" ? undefined : v), httpUrl.optional());

const storageEnvSchema = z.object({
  STORAGE_ENDPOINT: optionalHttpUrl,
  STORAGE_REGION: z.string().trim().min(1).default("auto"),
  STORAGE_FORCE_PATH_STYLE: z.stringbool().default(false),
  STORAGE_ACCESS_KEY_ID: z.string().min(1),
  STORAGE_SECRET_ACCESS_KEY: z.string().min(1),
  STORAGE_PRIVATE_BUCKET: z.string().trim().min(1),
  STORAGE_PUBLIC_BUCKET: z.string().trim().min(1),
  STORAGE_PUBLIC_BASE_URL: httpUrl,
});

/** The presigned PUT's lifetime, also the `upload_expires_at` of the pending row. */
const UPLOAD_URL_TTL_SECONDS = 10 * 60;
const UPLOAD_URL_EXPIRES_IN: Duration = `${UPLOAD_URL_TTL_SECONDS}s`;
/** The signed GET's lifetime, also the `expiresAt` returned with it. */
const DOWNLOAD_URL_TTL_SECONDS = 5 * 60;
const DOWNLOAD_URL_EXPIRES_IN: Duration = `${DOWNLOAD_URL_TTL_SECONDS}s`;

export const storageConfig = registerAs("storage", () => {
  const env = parseEnv(storageEnvSchema, "storage");

  return {
    ...(env.STORAGE_ENDPOINT !== undefined && { endpoint: env.STORAGE_ENDPOINT }),
    region: env.STORAGE_REGION,
    forcePathStyle: env.STORAGE_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.STORAGE_ACCESS_KEY_ID,
      secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY,
    },
    buckets: {
      private: { name: env.STORAGE_PRIVATE_BUCKET },
      public: { name: env.STORAGE_PUBLIC_BUCKET, baseUrl: env.STORAGE_PUBLIC_BASE_URL },
    },
    stagingPrefix: STAGING_PREFIX,
    uploadUrlExpiresIn: UPLOAD_URL_EXPIRES_IN,
    uploadUrlTtlSeconds: UPLOAD_URL_TTL_SECONDS,
    downloadUrlExpiresIn: DOWNLOAD_URL_EXPIRES_IN,
    downloadUrlTtlSeconds: DOWNLOAD_URL_TTL_SECONDS,
  } as const;
});

export type StorageConfig = ConfigType<typeof storageConfig>;
