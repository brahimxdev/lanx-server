import { registerAs, type ConfigType } from "@nestjs/config";
import { z } from "zod";
import { parseEnv } from "./parse-env.js";

const ACCOUNT_ID = /^[a-f0-9]{32}$/;
const R2_ENDPOINT = /^https:\/\/([a-f0-9]{32})\.r2\.cloudflarestorage\.com\/?$/;

const storageEnvSchema = z.object({
  R2_ACCOUNT_ID: z
    .string()
    .trim()
    .refine((v) => ACCOUNT_ID.test(v) || R2_ENDPOINT.test(v), {
      message: "Expected the 32-character account id or https://<account id>.r2.cloudflarestorage.com",
    }),
  R2_ACCESS_KEY_ID: z.string().min(1),
  R2_SECRET_ACCESS_KEY: z.string().min(1),
  R2_PUBLIC_BUCKET_NAME: z.string().min(1),

  R2_PUBLIC_BASE_URL: z.url(),
  R2_PRIVATE_BUCKET_NAME: z.string().min(1),
});


const fileKinds = {
  image: {
    disk: "public",
    prefix: "images",
    contentTypes: ["image/jpeg", "image/png", "image/gif", "image/webp"],
    maxBytes: 5 * 1024 * 1024,
    maxSizeLabel: "5 MB",
  },
  document: {
    disk: "private",
    prefix: "documents",
    contentTypes: ["application/pdf"],
    maxBytes: 10 * 1024 * 1024,
    maxSizeLabel: "10 MB",
  },
} as const;

export const storageConfig = registerAs("storage", () => {
  const env = parseEnv(storageEnvSchema, "storage");
  const accountId = R2_ENDPOINT.exec(env.R2_ACCOUNT_ID)?.[1] ?? env.R2_ACCOUNT_ID;

  return {
    r2: {
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    },
    buckets: {
      public: { name: env.R2_PUBLIC_BUCKET_NAME, baseUrl: env.R2_PUBLIC_BASE_URL },
      private: { name: env.R2_PRIVATE_BUCKET_NAME },
    },
    fileKinds,
    // Uploads land here first, and move to the kind's prefix once verified.
    // Add an R2 lifecycle rule deleting this prefix after 1 day, so uploads
    // that are never completed don't accumulate.
    incomingPrefix: "incoming",
    uploadUrlExpiresIn: "5m",
    downloadUrlExpiresIn: "5m",
  } as const;
});

export type StorageConfig = ConfigType<typeof storageConfig>;
export type FileKind = keyof typeof fileKinds;
export const FILE_KINDS = Object.keys(fileKinds) as [FileKind, ...FileKind[]];
