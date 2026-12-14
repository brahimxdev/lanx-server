import { type DynamicModule, Module } from "@nestjs/common";
import { type AppConfig, appConfig, type AuthConfig, authConfig } from "@/config/index.js";

/** `appConfig` as a local api sees it. */
export const TEST_APP_CONFIG = {
  port: 3000,
  frontEndDomain: "http://localhost:3001",
  apiDomain: "http://localhost:3000",
  apiVersion: "v1",
  shutdownDrainMs: 0,
  nodeEnv: "test",
  environment: "test",
  isDev: false,
  isStaging: false,
  isProd: false,
  isHttps: false,
} as const satisfies AppConfig;

/**
 * The parts of `authConfig` the auth module reads, with a test-only secret. Cast like
 * `testRedisConfigModule`: the rest arrives with the tickets that read it.
 */
export const TEST_AUTH_CONFIG = {
  jwtSecret: "test-only-jwt-secret-of-at-least-32-chars",
  jwtAlg: "HS256",
  jwtIssuer: "http://localhost:3000",
  jwtAudience: "lanx-api",
  jwtExpiresIn: "15m",
  accessTokenTtlSeconds: 900,
  refreshExpiresIn: "30d",
  refreshTokenTtlSeconds: 2_592_000,
  refreshCookieName: "refreshToken",
  refreshCookiePath: "/api/v1/auth",
  refreshCookieMaxAgeMs: 2_592_000_000,
  // As behind https in production, so tests see the full TRD §6 attribute set.
  refreshCookieSecure: true,
  refreshCookieSameSite: "lax",
  refreshCsrfHeader: { name: "x-requested-with", value: "lanx" },
  emailVerificationTtl: "24h",
  passwordResetTtl: "30m",
  oidc: {
    google: { clientId: "test-google-client", clientSecret: "test-google-secret" },
    github: { clientId: "test-github-client", clientSecret: "test-github-secret" },
  },
  frontEndUrls: {
    signIn: "http://localhost:3001/sign-in",
    forgotPassword: "http://localhost:3001/forgot-password",
    verifyEmail: "http://localhost:3001/verify-email",
    resetPassword: "http://localhost:3001/reset-password",
    authCallback: "http://localhost:3001/auth/callback",
  },
} as unknown as AuthConfig;

/** Stands in for `AppConfigModule` where only the auth and app settings are needed. */
export const testAuthConfigModule = (overrides: Partial<AuthConfig> = {}): DynamicModule => {
  @Module({})
  class TestAuthConfigModule {}
  return {
    module: TestAuthConfigModule,
    global: true,
    providers: [
      { provide: authConfig.KEY, useValue: { ...TEST_AUTH_CONFIG, ...overrides } },
      { provide: appConfig.KEY, useValue: TEST_APP_CONFIG },
    ],
    exports: [authConfig.KEY, appConfig.KEY],
  };
};
