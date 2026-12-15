import { Injectable } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { S3Disk, StorageDisk } from "@nestjs/storage";
import { Test } from "@nestjs/testing";
import { storageConfig } from "@/config/index.js";
import { InjectPrivateDisk, InjectPublicDisk } from "./disks.js";
import { AppStorageModule, type StorageRole } from "./storage.module.js";

const ENV = {
  STORAGE_ENDPOINT: "https://abc.r2.cloudflarestorage.com",
  STORAGE_ACCESS_KEY_ID: "key-id",
  STORAGE_SECRET_ACCESS_KEY: "secret",
  STORAGE_PRIVATE_BUCKET: "lanx-test-private",
  STORAGE_PUBLIC_BUCKET: "lanx-test-public",
  STORAGE_PUBLIC_BASE_URL: "https://assets.example.com",
};

@Injectable()
class UsesPrivate {
  constructor(@InjectPrivateDisk() readonly disk: StorageDisk) {}
}

@Injectable()
class UsesPublic {
  constructor(@InjectPublicDisk() readonly disk: StorageDisk) {}
}

const compile = async (
  role: StorageRole,
  providers: (typeof UsesPrivate | typeof UsesPublic)[],
) => {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [storageConfig] }),
      AppStorageModule.forRoot(role),
    ],
    providers,
  }).compile();
  return moduleRef.init();
};

describe("AppStorageModule", () => {
  beforeEach(() => {
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
  });

  afterEach(() => vi.unstubAllEnvs());

  it("gives the api the private disk, as the default", async () => {
    const app = await compile("api", [UsesPrivate]);

    const disk = app.get(UsesPrivate).disk;
    expect(disk).toBeInstanceOf(S3Disk);
    expect((disk as S3Disk).bucket).toBe("lanx-test-private");
    expect(app.get(StorageDisk)).toBe(disk);

    await app.close();
  });

  it("fails at startup when the api injects the public disk", async () => {
    await expect(compile("api", [UsesPublic])).rejects.toThrow(/public/);
  });

  it("gives the worker both disks, with the public URL on the public one", async () => {
    const app = await compile("worker", [UsesPrivate, UsesPublic]);

    const privateDisk = app.get(UsesPrivate).disk as S3Disk;
    const publicDisk = app.get(UsesPublic).disk as S3Disk;
    expect(privateDisk.bucket).toBe("lanx-test-private");
    expect(publicDisk.bucket).toBe("lanx-test-public");
    expect(publicDisk.url("avatar/x.webp")).toBe("https://assets.example.com/avatar/x.webp");

    await app.close();
  });
});
