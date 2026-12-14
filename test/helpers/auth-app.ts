import { PasswordHasher } from "@nestjs/authentication";
import { Global, type INestApplication, Module, type Type } from "@nestjs/common";
import { getDrizzleToken } from "@nestjs/drizzle";
import { NodeAdapter } from "@nestjs/platform-node";
import { Test } from "@nestjs/testing";
import type { App } from "supertest/types.js";
import type { Database } from "@/core/database/database.types.js";
import { ErrorsModule } from "@/core/errors/index.js";
import { HttpCoreModule, ThrottlingModule, TRUSTED_PROXIES } from "@/core/http/index.js";
import { MailModule, MailService } from "@/core/mail/index.js";
import { mailQueue, type MailQueue } from "@/core/mail/mail.queue.js";
import { getProducerToken } from "@/core/queues/index.js";
import { Clock } from "@/core/time/index.js";
import { AuthModule } from "@/modules/auth/auth.module.js";
import type { AuthConfig } from "@/config/index.js";
import type { FilesService } from "@/modules/files/files.service.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { UsersRepository } from "@/modules/users/users.repository.js";
import { UsersService } from "@/modules/users/users.service.js";
import { testAuthConfigModule } from "../fakes/auth-config.js";
import { FakeClock } from "../fakes/clock.js";
import { FakeQueueProducer } from "../fakes/queue-producer.js";
import { type TestDatabase, testDatabaseModule } from "../setup/database.js";
import { testRedisConfigModule } from "../setup/redis.js";

/** Far cheaper than the production cost (2^17), and still a real scrypt hash. */
export const TEST_PASSWORD_HASHER = new PasswordHasher({ logN: 12 });

export interface AuthTestApp {
  app: INestApplication<App>;
  mailProducer: FakeQueueProducer<MailQueue>;
  clock: FakeClock;
  hasher: PasswordHasher;
}

/**
 * The real `AuthModule` (controller, guard, token service, Drizzle store) on Postgres and the
 * throttler's Redis, as `AppModule` orders them. Mail goes to a `FakeQueueProducer`; Users runs
 * without Files (no avatars here).
 */
export const createAuthTestApp = async (
  db: TestDatabase,
  {
    hasher = TEST_PASSWORD_HASHER,
    controllers = [],
    authConfig = {},
  }: { hasher?: PasswordHasher; controllers?: Type[]; authConfig?: Partial<AuthConfig> } = {},
): Promise<AuthTestApp> => {
  const mailProducer = new FakeQueueProducer<MailQueue>();
  const clock = new FakeClock();

  @Module({
    providers: [
      {
        provide: UsersService,
        inject: [getDrizzleToken()],
        useFactory: (database: Database) =>
          new UsersService(database, new UsersRepository(database), {} as FilesService),
      },
    ],
    exports: [UsersService],
  })
  class TestUsersModule {}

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

  const moduleRef = await Test.createTestingModule({
    imports: [
      testDatabaseModule(db),
      testAuthConfigModule(authConfig),
      testRedisConfigModule(),
      TestClockModule,
      HttpCoreModule,
      AuthModule,
      ThrottlingModule,
      ErrorsModule,
    ],
    controllers,
  })
    .overrideModule(UsersModule)
    .useModule(TestUsersModule)
    .overrideModule(MailModule)
    .useModule(TestMailModule)
    .overrideProvider(PasswordHasher)
    .useValue(hasher)
    .compile();

  const app = moduleRef.createNestApplication<INestApplication<App>>(
    new NodeAdapter({ trustProxy: TRUSTED_PROXIES }),
  );
  await app.init();
  return { app, mailProducer, clock, hasher };
};
