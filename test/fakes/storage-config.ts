import type { StorageConfig } from "@/config/index.js";

export const TEST_STORAGE_CONFIG = {
  region: "auto",
  forcePathStyle: false,
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
  buckets: {
    private: { name: "lanx-test-private" },
    public: { name: "lanx-test-public", baseUrl: "https://assets.example.test" },
  },
  stagingPrefix: "staging",
  uploadUrlExpiresIn: "600s",
  uploadUrlTtlSeconds: 600,
  downloadUrlExpiresIn: "300s",
  downloadUrlTtlSeconds: 300,
} as const satisfies StorageConfig;
