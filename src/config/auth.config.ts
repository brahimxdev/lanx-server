import { registerAs, type ConfigType } from "@nestjs/config";
import { z } from "zod";
import { CONFIRMATION_CODE_TTL_SECONDS } from "./constant.js";
import { duration, toMs, toSeconds } from "./duration.js";
import { parseEnv } from "./parse-env.js";
import { appConfig } from "./app.config.js";

const authEnvSchema = z.object({
  JWT_SECRET: z.string().min(32),
  JWT_EXPIRES_IN: duration("15m"),
  REFRESH_TOKEN_EXPIRES_IN: duration("7d"),
});

export const authConfig = registerAs("auth", () => {
  const env = parseEnv(authEnvSchema, "auth");

  const app = appConfig();

  return {
    jwtSecret: env.JWT_SECRET,
    jwtAlg: "HS256" as const,
    bcryptSaltRounds: 12,

    jwtExpiresIn: env.JWT_EXPIRES_IN,
    refreshExpiresIn: env.REFRESH_TOKEN_EXPIRES_IN,

    accessTokenTtlSeconds: toSeconds(env.JWT_EXPIRES_IN),
    refreshTokenTtlSeconds: toSeconds(env.REFRESH_TOKEN_EXPIRES_IN),
    confirmationCodeTtlSeconds: CONFIRMATION_CODE_TTL_SECONDS,

    refreshCookieName: "refreshToken",
    refreshCookiePath: `/api/${app.apiVersion}/auth`,
    refreshCookieMaxAgeMs: toMs(env.REFRESH_TOKEN_EXPIRES_IN),
    refreshCookieSecure: app.isHttps,
  } as const;
});

export type AuthConfig = ConfigType<typeof authConfig>;
