import { Logger } from "@nestjs/common";
import { registerAs, type ConfigType } from "@nestjs/config";
import { z } from "zod";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/modules/auth/domain/password-policy.js";
import { duration, toMs, toSeconds } from "./duration.js";
import { encryptionKey } from "./encryption-key.js";
import { parseEnv } from "./parse-env.js";
import { appConfig } from "./app.config.js";

const jwtSecret = z.string().min(32, "Must be at least 32 characters");
const optionalString = z
  .string()
  .optional()
  .transform((value) => (value ? value : undefined));

const authEnvSchema = z.object({
  JWT_SECRET: jwtSecret,
  JWT_EXPIRES_IN: duration("15m"),
  REFRESH_TOKEN_EXPIRES_IN: duration("30d"),
  AUTH_CODE_ENCRYPTION_KEY: encryptionKey,

  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,
  GITHUB_CLIENT_ID: optionalString,
  GITHUB_CLIENT_SECRET: optionalString,
});

export { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH };

// A constant, not only config: @Cookies() needs the name when the decorator runs.
export const REFRESH_COOKIE_NAME = "refreshToken";

const JWT_AUDIENCE = "lanx-api";
const EMAIL_VERIFICATION_TTL = "24h";
const PASSWORD_RESET_TTL = "30m";

export interface OidcClientConfig {
  readonly clientId: string;
  readonly clientSecret: string;
}

const oidcClient = (clientId?: string, clientSecret?: string): OidcClientConfig | undefined =>
  clientId && clientSecret ? { clientId, clientSecret } : undefined;

const siteOf = (url: string): string => new URL(url).hostname.split(".").slice(-2).join(".");

export const isSameSite = (frontEndDomain: string, apiDomain: string): boolean => {
  const bothLocalhost =
    new URL(frontEndDomain).hostname === "localhost" && new URL(apiDomain).hostname === "localhost";
  return bothLocalhost || siteOf(frontEndDomain) === siteOf(apiDomain);
};

export const authConfig = registerAs("auth", () => {
  const env = parseEnv(authEnvSchema, "auth");

  const app = appConfig();
  const frontEndOrigin = new URL(app.frontEndDomain).origin;

  if (!isSameSite(app.frontEndDomain, app.apiDomain)) {
    new Logger("AuthConfig").warn(
      `FRONTEND_DOMAIN and API_DOMAIN are on different sites: the refresh cookie won't be sent, so every refresh fails. Put both under one registrable domain.`,
    );
  }

  const google = oidcClient(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);
  const github = oidcClient(env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET);

  return {
    jwtSecret: env.JWT_SECRET,
    jwtAlg: "HS256" as const,
    jwtIssuer: new URL(app.apiDomain).origin,
    jwtAudience: JWT_AUDIENCE,
    jwtExpiresIn: env.JWT_EXPIRES_IN,
    accessTokenTtlSeconds: toSeconds(env.JWT_EXPIRES_IN),

    refreshExpiresIn: env.REFRESH_TOKEN_EXPIRES_IN,
    refreshTokenTtlSeconds: toSeconds(env.REFRESH_TOKEN_EXPIRES_IN),
    refreshCookieName: REFRESH_COOKIE_NAME,
    refreshCookiePath: `/api/${app.apiVersion}/auth`,
    refreshCookieMaxAgeMs: toMs(env.REFRESH_TOKEN_EXPIRES_IN),
    refreshCookieSecure: app.isHttps,
    refreshCookieSameSite: "lax" as const,
    refreshCsrfHeader: { name: "x-requested-with", value: "lanx" },

    passwordMinLength: PASSWORD_MIN_LENGTH,
    passwordMaxLength: PASSWORD_MAX_LENGTH,
    emailVerificationTtl: EMAIL_VERIFICATION_TTL,
    passwordResetTtl: PASSWORD_RESET_TTL,
    codeEncryptionKey: env.AUTH_CODE_ENCRYPTION_KEY,

    oidc: {
      ...(google && { google }),
      ...(github && { github }),
    },

    frontEndUrls: {
      signIn: `${frontEndOrigin}/sign-in`,
      forgotPassword: `${frontEndOrigin}/forgot-password`,
      verifyEmail: `${frontEndOrigin}/verify-email`,
      resetPassword: `${frontEndOrigin}/reset-password`,
      authCallback: `${frontEndOrigin}/auth/callback`,
    },
  } as const;
});

export type AuthConfig = ConfigType<typeof authConfig>;
