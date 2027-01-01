import { PasswordHasher } from "@nestjs/authentication";
import {
  type DynamicModule,
  Global,
  type INestApplication,
  Module,
  type ModuleMetadata,
  type Type,
} from "@nestjs/common";
import { getDrizzleToken } from "@nestjs/drizzle";
import { NodeAdapter } from "@nestjs/platform-node";
import { InMemoryDisk } from "@nestjs/storage";
import { Test } from "@nestjs/testing";
import type { App } from "supertest/types.js";
import type { Database } from "@/core/database/database.types.js";
import { ErrorsModule } from "@/core/errors/index.js";
import { HttpCoreModule, ThrottlingModule, TRUSTED_PROXIES } from "@/core/http/index.js";
import { MailModule, MailService } from "@/core/mail/index.js";
import { mailQueue, type MailQueue } from "@/core/mail/mail.queue.js";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import { PublicLinksService } from "@/core/public-links/index.js";
import { getProducerToken } from "@/core/queues/index.js";
import { Clock } from "@/core/time/index.js";
import { AuthModule } from "@/modules/auth/auth.module.js";
import type { AuthConfig } from "@/config/index.js";
import { FilesRepository } from "@/modules/files/files.repository.js";
import { FilesService } from "@/modules/files/files.service.js";
import { UsersController } from "@/modules/users/users.controller.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { UsersRepository } from "@/modules/users/users.repository.js";
import { UsersService } from "@/modules/users/users.service.js";
import { testAuthConfigModule } from "../fakes/auth-config.js";
import { FakeClock } from "../fakes/clock.js";
import { TEST_PUBLIC_LINKS_CONFIG } from "../fakes/public-links-config.js";
import { FakeQueueProducer } from "../fakes/queue-producer.js";
import { TEST_STORAGE_CONFIG } from "../fakes/storage-config.js";
import { type TestDatabase, testDatabaseModule } from "../setup/database.js";
import { testRedisConfigModule } from "../setup/redis.js";

const MiB = 1024 * 1024;

// Far cheaper than production's 2^17, and still a real scrypt hash.
export const TEST_PASSWORD_HASHER = new PasswordHasher({ logN: 12 });

export interface AuthTestApp {
  app: INestApplication<App>;
  mailProducer: FakeQueueProducer<MailQueue>;
  clock: FakeClock;
  hasher: PasswordHasher;
}

const testUsersModule = (clock: FakeClock, profile: boolean): DynamicModule => {
  const usersService = (database: Database, files: FilesService) =>
    new UsersService(database, new UsersRepository(database), files);

  if (!profile) {
    return {
      module: TestUsersModule,
      providers: [
        {
          provide: UsersService,
          inject: [getDrizzleToken()],
          useFactory: (database: Database) => usersService(database, {} as FilesService),
        },
      ],
      exports: [UsersService],
    };
  }

  return {
    module: TestUsersModule,
    imports: [OutboxCoreModule.forRoot("api")],
    controllers: [UsersController],
    providers: [
      {
        provide: FilesService,
        inject: [getDrizzleToken(), DomainEvents],
        useFactory: (database: Database, events: DomainEvents) =>
          new FilesService(
            database,
            new FilesRepository(database),
            new InMemoryDisk(),
            clock,
            TEST_STORAGE_CONFIG,
            { ownerQuotaBytes: 1024 * MiB, maxPendingUploads: 20 },
            events,
          ),
      },
      {
        provide: UsersService,
        inject: [getDrizzleToken(), FilesService],
        useFactory: usersService,
      },
    ],
    exports: [UsersService],
  };
};

@Module({})
class TestUsersModule {}

// As AppModule orders them. Users runs without Files unless profile is set.
export const createAuthTestApp = async (
  db: TestDatabase,
  {
    hasher = TEST_PASSWORD_HASHER,
    controllers = [],
    authConfig = {},
    profile = false,
    imports = [],
    configure,
  }: {
    hasher?: PasswordHasher;
    controllers?: Type[];
    authConfig?: Partial<AuthConfig>;
    profile?: boolean;
    imports?: ModuleMetadata["imports"];
    configure?: (app: INestApplication<App>) => void;
  } = {},
): Promise<AuthTestApp> => {
  const mailProducer = new FakeQueueProducer<MailQueue>();
  const clock = new FakeClock();

  @Module({
    providers: [
      MailService,
      { provide: getProducerToken(mailQueue), useValue: mailProducer.asProducer() },
    ],
    exports: [MailService],
  })
  class TestMailModule {}

  @Global()
  @Module({ providers: [{ provide: Clock, useValue: clock }], exports: [Clock] })
  class TestClockModule {}

  @Global()
  @Module({
    providers: [
      { provide: PublicLinksService, useValue: new PublicLinksService(TEST_PUBLIC_LINKS_CONFIG) },
    ],
    exports: [PublicLinksService],
  })
  class TestPublicLinksModule {}

  const moduleRef = await Test.createTestingModule({
    imports: [
      testDatabaseModule(db),
      testAuthConfigModule(authConfig),
      testRedisConfigModule(),
      TestClockModule,
      TestPublicLinksModule,
      HttpCoreModule,
      AuthModule,
      ThrottlingModule,
      ErrorsModule,
      ...imports,
    ],
    controllers,
  })
    .overrideModule(UsersModule)
    .useModule(testUsersModule(clock, profile))
    .overrideModule(MailModule)
    .useModule(TestMailModule)
    .overrideProvider(PasswordHasher)
    .useValue(hasher)
    .compile();

  const app = moduleRef.createNestApplication<INestApplication<App>>(
    new NodeAdapter({ trustProxy: TRUSTED_PROXIES }),
    { rawBody: true },
  );
  configure?.(app);
  await app.init();
  return { app, mailProducer, clock, hasher };
};
