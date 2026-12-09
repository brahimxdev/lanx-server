import { type DynamicModule, Module } from "@nestjs/common";
import { S3Disk, StorageModule } from "@nestjs/storage";
import { storageConfig, type StorageConfig } from "@/config/index.js";
import { DISKS, type DiskName } from "./disks.js";

export type StorageRole = "api" | "worker";

interface BucketConfig {
  name: string;
  baseUrl?: string;
}

const REQUEST_TIMEOUT = "30s";

/** One S3 disk for one bucket, on any S3-compatible store. Also used by the smoke script. */
export const createDisk = (config: StorageConfig, bucket: BucketConfig): S3Disk =>
  new S3Disk({
    bucket: bucket.name,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: config.credentials,
    timeout: REQUEST_TIMEOUT,
    ...(config.endpoint !== undefined && { endpoint: config.endpoint }),
    ...(bucket.baseUrl !== undefined && { publicUrl: bucket.baseUrl }),
  });

/**
 * The api only gets the private disk (its token can't reach the public bucket).
 * The worker gets both.
 */
const createDisks = (config: StorageConfig, role: StorageRole): Partial<Record<DiskName, S3Disk>> => ({
  [DISKS.private]: createDisk(config, config.buckets.private),
  ...(role === "worker" && { [DISKS.public]: createDisk(config, config.buckets.public) }),
});

@Module({})
export class AppStorageModule {
  static forRoot(role: StorageRole): DynamicModule {
    return {
      module: AppStorageModule,
      imports: [
        StorageModule.forRootAsync({
          inject: [storageConfig.KEY],
          useFactory: (config: StorageConfig) => ({
            default: DISKS.private,
            disks: createDisks(config, role),
          }),
        }),
      ],
    };
  }
}
