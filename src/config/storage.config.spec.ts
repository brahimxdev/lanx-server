import { storageConfig } from "./storage.config.js";

const REQUIRED = {
  STORAGE_ACCESS_KEY_ID: "key-id",
  STORAGE_SECRET_ACCESS_KEY: "secret",
  STORAGE_PRIVATE_BUCKET: "lanx-test-private",
  STORAGE_PUBLIC_BUCKET: "lanx-test-public",
  STORAGE_PUBLIC_BASE_URL: "https://assets.example.com",
} as const;

const OPTIONAL = ["STORAGE_ENDPOINT", "STORAGE_REGION", "STORAGE_FORCE_PATH_STYLE"] as const;

const stubEnv = (env: Partial<Record<string, string>>) => {
  for (const key of [...Object.keys(REQUIRED), ...OPTIONAL]) vi.stubEnv(key, env[key]);
};

class ExitCalled extends Error {}

describe("storageConfig", () => {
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

  it("builds the provider-agnostic shape", () => {
    stubEnv({
      ...REQUIRED,
      STORAGE_ENDPOINT: "https://abc.r2.cloudflarestorage.com",
      STORAGE_REGION: "auto",
    });

    expect(storageConfig()).toEqual({
      endpoint: "https://abc.r2.cloudflarestorage.com",
      region: "auto",
      forcePathStyle: false,
      credentials: { accessKeyId: "key-id", secretAccessKey: "secret" },
      buckets: {
        private: { name: "lanx-test-private" },
        public: { name: "lanx-test-public", baseUrl: "https://assets.example.com" },
      },
      stagingPrefix: "staging",
      uploadUrlExpiresIn: "600s",
      uploadUrlTtlSeconds: 600,
      downloadUrlExpiresIn: "300s",
      downloadUrlTtlSeconds: 300,
    });
  });

  it("leaves the endpoint out when STORAGE_ENDPOINT is unset (AWS S3)", () => {
    stubEnv(REQUIRED);
    expect(storageConfig()).not.toHaveProperty("endpoint");
  });

  it("treats an empty STORAGE_ENDPOINT as unset", () => {
    stubEnv({ ...REQUIRED, STORAGE_ENDPOINT: "" });
    expect(storageConfig()).not.toHaveProperty("endpoint");
  });

  it("defaults the region to auto", () => {
    stubEnv(REQUIRED);
    expect(storageConfig().region).toBe("auto");
  });

  it("parses STORAGE_FORCE_PATH_STYLE", () => {
    stubEnv({ ...REQUIRED, STORAGE_FORCE_PATH_STYLE: "true" });
    expect(storageConfig().forcePathStyle).toBe(true);
  });

  it.each(Object.keys(REQUIRED))("exits at boot naming %s when it is missing", (missing) => {
    stubEnv({ ...REQUIRED, [missing]: undefined });

    expect(() => storageConfig()).toThrow(ExitCalled);
    expect(spy.exit).toHaveBeenCalledWith(1);
    const output = spy.error.mock.calls.flat().join("\n");
    expect(output).toContain(missing);
  });

  it("rejects an endpoint that isn't an http(s) URL", () => {
    stubEnv({ ...REQUIRED, STORAGE_ENDPOINT: "ftp://example.com" });
    expect(() => storageConfig()).toThrow(ExitCalled);
  });
});
