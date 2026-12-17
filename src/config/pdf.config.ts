import { registerAs, type ConfigType } from "@nestjs/config";
import { z } from "zod";
import { duration, toMs } from "./duration.js";
import { parseEnv } from "./parse-env.js";

const pdfEnvSchema = z.object({
  PDF_CHROMIUM_PATH: z.string().trim().min(1).default("/usr/bin/chromium"),
  PDF_MAX_CONCURRENT_RENDERS: z.coerce.number().int().min(1).max(8).default(2),
  PDF_BROWSER_MAX_RENDERS: z.coerce.number().int().min(1).default(200),
  PDF_RENDER_TIMEOUT: duration("30s"),
});

export const pdfConfig = registerAs("pdf", () => {
  const env = parseEnv(pdfEnvSchema, "pdf");

  return {
    chromiumPath: env.PDF_CHROMIUM_PATH,
    maxConcurrentRenders: env.PDF_MAX_CONCURRENT_RENDERS,
    browserMaxRenders: env.PDF_BROWSER_MAX_RENDERS,
    renderTimeoutMs: toMs(env.PDF_RENDER_TIMEOUT),
  } as const;
});

export type PdfConfig = ConfigType<typeof pdfConfig>;
