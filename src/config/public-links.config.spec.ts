import { randomBytes } from "node:crypto";
import { publicLinksConfig } from "./public-links.config.js";

const KEY = randomBytes(32).toString("base64");
const PREVIOUS = randomBytes(32).toString("base64");

const BASE = {
  FRONTEND_DOMAIN: "https://app.lanx.example/",
  API_DOMAIN: "https://api.lanx.example",
  PUBLIC_LINK_ENCRYPTION_KEY: KEY,
} as const;

const VARS = [...Object.keys(BASE), "PUBLIC_LINK_ENCRYPTION_KEY_PREVIOUS"] as const;

const stubEnv = (env: Partial<Record<string, string>>) => {
  for (const key of VARS) vi.stubEnv(key, env[key]);
};

class ExitCalled extends Error {}

describe("publicLinksConfig", () => {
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
    expect(() => publicLinksConfig()).toThrow(ExitCalled);
    expect(spy.exit).toHaveBeenCalledWith(1);
    expect(spy.error.mock.calls.flat().join("\n")).toContain(name);
  };

  it("decodes the key and takes the frontend origin", () => {
    stubEnv(BASE);
    const config = publicLinksConfig();

    expect(config.encryptionKey).toEqual(Buffer.from(KEY, "base64"));
    expect(config.encryptionKey).toHaveLength(32);
    expect(config.frontendBaseUrl).toBe("https://app.lanx.example");
    expect(config).not.toHaveProperty("previousEncryptionKey");
  });

  it("decodes the previous key when set", () => {
    stubEnv({ ...BASE, PUBLIC_LINK_ENCRYPTION_KEY_PREVIOUS: PREVIOUS });
    expect(publicLinksConfig()).toMatchObject({
      previousEncryptionKey: Buffer.from(PREVIOUS, "base64"),
    });
  });

  it("treats an empty previous key as unset", () => {
    stubEnv({ ...BASE, PUBLIC_LINK_ENCRYPTION_KEY_PREVIOUS: "" });
    expect(publicLinksConfig()).not.toHaveProperty("previousEncryptionKey");
  });

  it("exits at boot when the key is missing", () => {
    stubEnv({ ...BASE, PUBLIC_LINK_ENCRYPTION_KEY: undefined });
    expectExitNaming("PUBLIC_LINK_ENCRYPTION_KEY");
  });

  it.each([
    ["empty", ""],
    ["16 bytes", randomBytes(16).toString("base64")],
    ["33 bytes", randomBytes(33).toString("base64")],
    ["not base64", "not a key, just a long enough string of text!"],
    ["base64url", randomBytes(32).toString("base64url")],
  ])("exits at boot when the key is %s", (_, value) => {
    stubEnv({ ...BASE, PUBLIC_LINK_ENCRYPTION_KEY: value });
    expectExitNaming("PUBLIC_LINK_ENCRYPTION_KEY");
    expect(spy.error.mock.calls.flat().join("\n")).toContain("Must be 32 bytes");
  });

  it("exits at boot when the previous key isn't 32 bytes", () => {
    stubEnv({ ...BASE, PUBLIC_LINK_ENCRYPTION_KEY_PREVIOUS: randomBytes(16).toString("base64") });
    expectExitNaming("PUBLIC_LINK_ENCRYPTION_KEY_PREVIOUS");
  });
});
