import { registerAs, type ConfigType } from "@nestjs/config";
import { z } from "zod";
import { appConfig } from "./app.config.js";
import { parseEnv } from "./parse-env.js";

const LIVE_PREFIX = "sk_live_";
const SANDBOX_PREFIX = "sk_sandbox_";

const paymentsEnvSchema = (isProd: boolean) =>
  z.object({
    BACHS_API_KEY: z
      .string()
      .regex(/^sk_(live|sandbox)_\S+$/, `Must start with ${SANDBOX_PREFIX} or ${LIVE_PREFIX}`)
      .refine(
        (key) => isProd || !key.startsWith(LIVE_PREFIX),
        `A ${LIVE_PREFIX} key is only allowed when APP_ENV=production`,
      )
      .refine(
        (key) => !isProd || !key.startsWith(SANDBOX_PREFIX),
        `A ${SANDBOX_PREFIX} key is not allowed when APP_ENV=production`,
      ),
    // Optional because the worker boots without it; the api refuses to start when it is missing.
    BACHS_WEBHOOK_SECRET: z.string().regex(/^\S*$/, "Must not contain whitespace").optional(),
    PLATFORM_FEE_BPS: z.coerce.number().int().min(0).max(5000).default(0),
  });

export const paymentsConfig = registerAs("payments", () => {
  const app = appConfig();
  const env = parseEnv(paymentsEnvSchema(app.isProd), "payments");

  return {
    bachsApiKey: env.BACHS_API_KEY,
    bachsBaseUrl: env.BACHS_API_KEY.startsWith(LIVE_PREFIX)
      ? "https://api.bachs.io"
      : "https://sandbox-api.bachs.io",
    bachsWebhookSecret: env.BACHS_WEBHOOK_SECRET,
    platformFeeBps: env.PLATFORM_FEE_BPS,
    settingsUrl: `${new URL(app.frontEndDomain).origin}/settings/payments`,
  } as const;
});

export type PaymentsConfig = ConfigType<typeof paymentsConfig>;
