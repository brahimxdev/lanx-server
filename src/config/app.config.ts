import { registerAs, type ConfigType } from "@nestjs/config";
import { z } from "zod";
import { parseEnv } from "./parse-env.js";

const appEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

  APP_ENV: z.enum(["development", "test", "staging", "production"]).optional(),

  PORT: z.coerce.number().int().min(1).max(65535).default(3000),

  FRONTEND_DOMAIN: z.url({ protocol: /^https?$/ }),
  API_DOMAIN: z.url({ protocol: /^https?$/ }),
  DOCS_ORIGIN: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.url({ protocol: /^https?$/ }).optional(),
  ),

  API_VERSION: z
    .string()
    .regex(/^v\d+$/, 'Expected something like "v1"')
    .default("v1"),

  /** After SIGTERM, how long `/health/ready` answers 503 before the api closes (LB drain). */
  SHUTDOWN_DRAIN_MS: z.coerce.number().int().min(0).max(60_000).default(3_000),
});

export const appConfig = registerAs("app", () => {
  const env = parseEnv(appEnvSchema, "app");
  const environment = env.APP_ENV ?? env.NODE_ENV;

  return {
    port: env.PORT,
    frontEndDomain: env.FRONTEND_DOMAIN,
    apiDomain: env.API_DOMAIN,
    docsOrigin: env.DOCS_ORIGIN === undefined ? undefined : new URL(env.DOCS_ORIGIN).origin,
    apiVersion: env.API_VERSION,
    shutdownDrainMs: env.SHUTDOWN_DRAIN_MS,
    nodeEnv: env.NODE_ENV,
    environment,
    isDev: environment === "development",
    isStaging: environment === "staging",
    isProd: environment === "production",
    isHttps: new URL(env.API_DOMAIN).protocol === "https:",
  } as const;
});

export type AppConfig = ConfigType<typeof appConfig>;
