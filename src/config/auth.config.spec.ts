import { Logger } from "@nestjs/common";
import { authConfig, isSameSite, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./auth.config.js";

const BASE = {
  NODE_ENV: "test",
  FRONTEND_DOMAIN: "https://app.lanx.example",
  API_DOMAIN: "https://api.lanx.example",
  API_VERSION: "v1",
  JWT_SECRET: "x".repeat(32),
  AUTH_CODE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
} as const;

const OAUTH = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
] as const;

const stubEnv = (env: Partial<Record<string, string>>) => {
  for (const key of [...Object.keys(BASE), ...OAUTH, "APP_ENV"]) vi.stubEnv(key, env[key]);
};

describe("authConfig", () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("uses SameSite=Lax for the refresh cookie", () => {
    stubEnv(BASE);
    expect(authConfig().refreshCookieSameSite).toBe("lax");
  });

  it("scopes the refresh cookie to the auth routes of API_VERSION", () => {
    stubEnv({ ...BASE, API_VERSION: "v2" });
    expect(authConfig().refreshCookiePath).toBe("/api/v2/auth");
  });

  it("sets the cookie secure only when API_DOMAIN is https", () => {
    stubEnv(BASE);
    expect(authConfig().refreshCookieSecure).toBe(true);

    stubEnv({
      ...BASE,
      FRONTEND_DOMAIN: "http://localhost:3001",
      API_DOMAIN: "http://localhost:3000",
    });
    expect(authConfig().refreshCookieSecure).toBe(false);
  });

  it("decodes the confirmation-code key", () => {
    stubEnv(BASE);
    expect(authConfig().codeEncryptionKey).toEqual(Buffer.alloc(32, 7));
  });

  it("exposes the link TTLs and password bounds", () => {
    stubEnv(BASE);
    expect(authConfig()).toMatchObject({
      emailVerificationTtl: "24h",
      passwordResetTtl: "30m",
      passwordMinLength: 10,
      passwordMaxLength: 128,
    });
    expect([PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH]).toEqual([10, 128]);
  });

  it("builds the web app URLs from FRONTEND_DOMAIN's origin", () => {
    stubEnv({ ...BASE, FRONTEND_DOMAIN: "https://app.lanx.example/" });
    expect(authConfig().frontEndUrls).toEqual({
      signIn: "https://app.lanx.example/sign-in",
      forgotPassword: "https://app.lanx.example/forgot-password",
      verifyEmail: "https://app.lanx.example/verify-email",
      resetPassword: "https://app.lanx.example/reset-password",
      authCallback: "https://app.lanx.example/auth/callback",
    });
  });

  describe("OAuth providers", () => {
    it("enables none by default", () => {
      stubEnv(BASE);
      expect(authConfig().oidc).toEqual({});
    });

    it("enables a provider only when both its id and secret are set", () => {
      stubEnv({
        ...BASE,
        GOOGLE_CLIENT_ID: "g-id",
        GOOGLE_CLIENT_SECRET: "g-secret",
        GITHUB_CLIENT_ID: "gh-id",
      });
      expect(authConfig().oidc).toEqual({ google: { clientId: "g-id", clientSecret: "g-secret" } });
    });

    it("treats empty values as unset", () => {
      stubEnv({ ...BASE, GITHUB_CLIENT_ID: "gh-id", GITHUB_CLIENT_SECRET: "" });
      expect(authConfig().oidc).toEqual({});
    });

    it("enables both when all four are set", () => {
      stubEnv({
        ...BASE,
        GOOGLE_CLIENT_ID: "g-id",
        GOOGLE_CLIENT_SECRET: "g-secret",
        GITHUB_CLIENT_ID: "gh-id",
        GITHUB_CLIENT_SECRET: "gh-secret",
      });
      expect(Object.keys(authConfig().oidc)).toEqual(["google", "github"]);
    });
  });

  describe("same-site warning", () => {
    it("doesn't warn when both hosts share a registrable domain", () => {
      stubEnv(BASE);
      authConfig();
      expect(warn).not.toHaveBeenCalled();
    });

    it("doesn't warn for localhost on different ports", () => {
      stubEnv({
        ...BASE,
        FRONTEND_DOMAIN: "http://localhost:3001",
        API_DOMAIN: "http://localhost:3000",
      });
      authConfig();
      expect(warn).not.toHaveBeenCalled();
    });

    it("warns, without exiting, when the hosts are on different sites", () => {
      const exit = vi.spyOn(process, "exit");
      stubEnv({
        ...BASE,
        FRONTEND_DOMAIN: "https://lanx.app",
        API_DOMAIN: "https://api.lanx.example",
      });

      expect(() => authConfig()).not.toThrow();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("different sites"));
      expect(exit).not.toHaveBeenCalled();
    });
  });
});

describe("isSameSite", () => {
  it.each([
    ["https://app.lanx.example", "https://api.lanx.example", true],
    ["https://lanx.example", "https://api.lanx.example", true],
    ["http://localhost:3001", "http://localhost:3000", true],
    ["https://lanx.app", "https://api.lanx.example", false],
    ["http://localhost:3001", "https://api.lanx.example", false],
  ])("%s and %s → %s", (frontEnd, api, expected) => {
    expect(isSameSite(frontEnd, api)).toBe(expected);
  });
});
