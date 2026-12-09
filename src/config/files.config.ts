import { registerAs, type ConfigType } from "@nestjs/config";
import { z } from "zod";
import { parseEnv } from "./parse-env.js";

const GiB = 1024 * 1024 * 1024;

const filesEnvSchema = z.object({
  FILES_OWNER_QUOTA_BYTES: z.coerce.number().int().positive().default(GiB),
});

const MAX_PENDING_UPLOADS = 20;

export const filesConfig = registerAs("files", () => {
  const env = parseEnv(filesEnvSchema, "files");

  return {
    ownerQuotaBytes: env.FILES_OWNER_QUOTA_BYTES,
    maxPendingUploads: MAX_PENDING_UPLOADS,
  } as const;
});

export type FilesConfig = ConfigType<typeof filesConfig>;
