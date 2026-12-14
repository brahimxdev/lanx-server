import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeConfig } from "./observe.config.js";

const KEYS = [
  "NODE_ENV",
  "APP_ENV",
  "OBSERVE_ENABLED",
  "OBSERVE_APP_KEY",
  "OBSERVE_APP_SECRET",
  "OBSERVE_FORWARD_LOGS",
  "OBSERVE_TRACES_SAMPLE_RATE",
] as const;

const LINKED = { OBSERVE_APP_KEY: "app-key", OBSERVE_APP_SECRET: "app-secret" } as const;

const stubEnv = (env: Partial<Record<(typeof KEYS)[number], string>>) => {
  for (const key of KEYS) vi.stubEnv(key, env[key]);
};

class ExitCalled extends Error {}

describe("observeConfig", () => {
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new ExitCalled();
    });
    error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    ["development", undefined, false],
    ["test", undefined, false],
    ["production", undefined, true],
    ["production", "staging", true],
    ["production", "development", false],
  ])("defaults enabled from NODE_ENV=%s, APP_ENV=%s to %s", (nodeEnv, appEnv, enabled) => {
    stubEnv({ ...LINKED, NODE_ENV: nodeEnv, ...(appEnv ? { APP_ENV: appEnv } : {}) });
    expect(observeConfig().enabled).toBe(enabled);
  });

  it("lets OBSERVE_ENABLED override the environment", () => {
    stubEnv({ ...LINKED, NODE_ENV: "development", OBSERVE_ENABLED: "true" });
    expect(observeConfig().enabled).toBe(true);

    stubEnv({ NODE_ENV: "production", OBSERVE_ENABLED: "false" });
    expect(observeConfig().enabled).toBe(false);
  });

  it("needs no keys while disabled", () => {
    stubEnv({ NODE_ENV: "test" });
    expect(observeConfig()).toEqual({
      enabled: false,
      appKey: undefined,
      appSecret: undefined,
      forwardLogs: false,
      tracesSampleRate: 1,
    });
  });

  it("treats the empty lines of .env.example as unset", () => {
    stubEnv({
      NODE_ENV: "development",
      OBSERVE_ENABLED: "",
      OBSERVE_APP_KEY: "",
      OBSERVE_APP_SECRET: "",
    });
    expect(observeConfig()).toMatchObject({
      enabled: false,
      appKey: undefined,
      appSecret: undefined,
    });
  });

  it("refuses to boot enabled without the key pair", () => {
    stubEnv({ NODE_ENV: "production", OBSERVE_APP_KEY: "app-key" });
    expect(() => observeConfig()).toThrow(ExitCalled);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("OBSERVE_APP_SECRET"));
  });

  it("bounds the sample rate to 0..1", () => {
    stubEnv({ NODE_ENV: "test", OBSERVE_TRACES_SAMPLE_RATE: "0.25" });
    expect(observeConfig().tracesSampleRate).toBe(0.25);

    stubEnv({ NODE_ENV: "test", OBSERVE_TRACES_SAMPLE_RATE: "1.5" });
    expect(() => observeConfig()).toThrow(ExitCalled);
  });
});
