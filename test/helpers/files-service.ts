import type { FactoryProvider } from "@nestjs/common";
import { getDrizzleToken } from "@nestjs/drizzle";
import { InMemoryDisk } from "@nestjs/storage";
import type { Database } from "@/core/database/database.types.js";
import { DomainEvents } from "@/core/outbox/index.js";
import { Clock } from "@/core/time/index.js";
import { FilesRepository } from "@/modules/files/files.repository.js";
import { FilesService } from "@/modules/files/files.service.js";
import { TEST_STORAGE_CONFIG } from "../fakes/storage-config.js";

export const TEST_SIGNED_URL_BASE = "https://storage.example.test/signed";

// FilesModule loads the real storage disks, which the HTTP test apps don't have.
export const inMemoryFilesService: FactoryProvider<FilesService> = {
  provide: FilesService,
  inject: [getDrizzleToken(), Clock, DomainEvents],
  useFactory: (database: Database, clock: Clock, events: DomainEvents) =>
    new FilesService(
      database,
      new FilesRepository(database),
      new InMemoryDisk({
        signedUrls: { baseUrl: TEST_SIGNED_URL_BASE, keys: ["k".repeat(32)] },
      }),
      clock,
      TEST_STORAGE_CONFIG,
      { ownerQuotaBytes: 1024 * 1024 * 1024, maxPendingUploads: 20 },
      events,
    ),
};
