import { registerAs, type ConfigType } from "@nestjs/config";
import { z } from "zod";
import { parseEnv } from "./parse-env.js";

/** Environments that report to NestJS Observe unless `OBSERVE_ENABLED` says otherwise. */
const REPORTING_ENVIRONMENTS = new Set(["staging", "production"]);

const KEYS_REQUIRED = "Required when Observe is enabled (locally: run `npx @nestjs/observe link`)";

const isEnabled = (env: {
  NODE_ENV: string;
  APP_ENV?: string | undefined;
  OBSERVE_ENABLED?: boolean | undefined;
}): boolean => env.OBSERVE_ENABLED ?? REPORTING_ENVIRONMENTS.has(env.APP_ENV ?? env.NODE_ENV);

/** An empty variable (`OBSERVE_APP_KEY=` from `.env.example`) counts as unset. */
const unsetIfEmpty = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === "" ? undefined : v), schema.optional());

const observeEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    APP_ENV: z.enum(["development", "test", "staging", "production"]).optional(),
    // Default: on in staging and production, off elsewhere (tests never report).
    OBSERVE_ENABLED: unsetIfEmpty(z.stringbool()),
    OBSERVE_APP_KEY: unsetIfEmpty(z.string().trim().min(1)),
    OBSERVE_APP_SECRET: unsetIfEmpty(z.string().trim().min(1)),
    // Sends `Logger` lines to the dashboard. NestJS Observe Pro plan and above.
    OBSERVE_FORWARD_LOGS: z.stringbool().default(false),
    OBSERVE_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(1),
  })
  .refine((env) => !isEnabled(env) || env.OBSERVE_APP_KEY !== undefined, {
    path: ["OBSERVE_APP_KEY"],
    message: KEYS_REQUIRED,
  })
  .refine((env) => !isEnabled(env) || env.OBSERVE_APP_SECRET !== undefined, {
    path: ["OBSERVE_APP_SECRET"],
    message: KEYS_REQUIRED,
  });

export const observeConfig = registerAs("observe", () => {
  const env = parseEnv(observeEnvSchema, "observe");

  return {
    enabled: isEnabled(env),
    appKey: env.OBSERVE_APP_KEY,
    appSecret: env.OBSERVE_APP_SECRET,
    forwardLogs: env.OBSERVE_FORWARD_LOGS,
    tracesSampleRate: env.OBSERVE_TRACES_SAMPLE_RATE,
  } as const;
});

export type ObserveConfig = ConfigType<typeof observeConfig>;
