import { paymentsConfig } from "./payments.config.js";

const SANDBOX = "sk_sandbox_abc123";
const LIVE = "sk_live_abc123";

const BASE = {
  NODE_ENV: "production",
  APP_ENV: "staging",
  FRONTEND_DOMAIN: "https://app.lanx.example",
  API_DOMAIN: "https://api.lanx.example",
  BACHS_API_KEY: SANDBOX,
  PLATFORM_FEE_BPS: undefined,
};

const stubEnv = (env: Partial<Record<keyof typeof BASE, string | undefined>>) => {
  for (const [key, value] of Object.entries({ ...BASE, ...env })) vi.stubEnv(key, value);
};

class ExitCalled extends Error {}

describe("paymentsConfig", () => {
  const spies = () => ({
    exit: vi.spyOn(process, "exit").mockImplementation(() => {
      throw new ExitCalled();
    }),
    error: vi.spyOn(console, "error").mockImplementation(() => undefined),
  });
  let spy: ReturnType<typeof spies>;

  beforeEach(() => {
    spy = spies();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const expectExitNaming = (name: string) => {
    expect(() => paymentsConfig()).toThrow(ExitCalled);
    expect(spy.exit).toHaveBeenCalledWith(1);
    const output = spy.error.mock.calls.flat().join("\n");
    expect(output).toContain(name);
    expect(output).not.toContain("abc123");
  };

  it("uses the sandbox host outside production, with no fee by default", () => {
    stubEnv({});
    expect(paymentsConfig()).toEqual({
      bachsApiKey: SANDBOX,
      bachsBaseUrl: "https://sandbox-api.bachs.io",
      platformFeeBps: 0,
      settingsUrl: "https://app.lanx.example/settings/payments",
    });
  });

  it("uses the live host in production", () => {
    stubEnv({ APP_ENV: "production", BACHS_API_KEY: LIVE, PLATFORM_FEE_BPS: "250" });
    expect(paymentsConfig()).toEqual({
      bachsApiKey: LIVE,
      bachsBaseUrl: "https://api.bachs.io",
      platformFeeBps: 250,
      settingsUrl: "https://app.lanx.example/settings/payments",
    });
  });

  it.each(["development", "test", "staging"])("exits on a live key in %s", (environment) => {
    stubEnv({ APP_ENV: environment, BACHS_API_KEY: LIVE });
    expectExitNaming("BACHS_API_KEY");
  });

  it("exits on a sandbox key in production", () => {
    stubEnv({ APP_ENV: "production" });
    expectExitNaming("BACHS_API_KEY");
  });

  it.each([undefined, "", "pk_sandbox_abc123", "sk_sandbox_"])("exits on the key %j", (key) => {
    stubEnv({ BACHS_API_KEY: key });
    expectExitNaming("BACHS_API_KEY");
  });

  it.each(["-1", "5001", "1.5", "abc"])("exits on a fee of %s bps", (fee) => {
    stubEnv({ PLATFORM_FEE_BPS: fee });
    expectExitNaming("PLATFORM_FEE_BPS");
  });
});
