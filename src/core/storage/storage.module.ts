import { type DynamicModule, Module } from "@nestjs/common";
import { S3Disk, StorageModule } from "@nestjs/storage";
import { storageConfig, type StorageConfig } from "@/config/index.js";
import type { DiskName } from "./disks.js";

const createDisks = ({ r2, buckets }: StorageConfig): Record<DiskName, S3Disk> => {
  const shared = {
    endpoint: r2.endpoint,
    region: "auto",
    credentials: { accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey },
  };

  return {
    public: new S3Disk({
      ...shared,
      bucket: buckets.public.name,
      publicUrl: buckets.public.baseUrl,
    }),
    private: new S3Disk({ ...shared, bucket: buckets.private.name }),
  };
};

@Module({})
export class AppStorageModule {
  static forRoot(): DynamicModule {
    return {
      module: AppStorageModule,
      imports: [
        StorageModule.forRootAsync({
          inject: [storageConfig.KEY],
          useFactory: (storage: StorageConfig) => ({
            default: "private" satisfies DiskName,
            disks: createDisks(storage),
          }),
        }),
      ],
    };
  }
}
