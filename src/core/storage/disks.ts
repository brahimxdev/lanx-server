import type { StorageConfig } from "@/config/index.js";

export type DiskName = keyof StorageConfig["buckets"];
