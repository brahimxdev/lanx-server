import { randomUUID } from "node:crypto";
import { PasswordHasher } from "@nestjs/authentication";
import type { INestApplication } from "@nestjs/common";
import { getDrizzleToken } from "@nestjs/drizzle";
import { InMemoryMailTransport, MailModule, MailTransport } from "@nestjs/mail";
import { NodeAdapter } from "@nestjs/platform-node";
import { getDiskToken, type StorageDisk } from "@nestjs/storage";
import { Test, type TestingModule } from "@nestjs/testing";
import type { Job } from "bullmq";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "@/app.module.js";
import { AppConfigModule } from "@/config/config.module.js";
import { appConfig, type AppConfig, REFRESH_COOKIE_NAME } from "@/config/index.js";
import { DatabaseModule } from "@/core/database/database.module.js";
import type { Database } from "@/core/database/database.types.js";
import { configureHttp, TRUSTED_PROXIES } from "@/core/http/index.js";
import { MAIL_TEMPLATES, type MailTemplates } from "@/core/mail/index.js";
import { MailProcessor } from "@/core/mail/mail.processor.js";
import { mailQueue, type MailQueue } from "@/core/mail/mail.queue.js";
import { CompletedJobs } from "@/core/queues/completed-jobs.js";
import { idempotencyKeys } from "@/core/idempotency/idempotency.tables.js";
import { getProducerToken } from "@/core/queues/index.js";
import { AppStorageModule, DISKS } from "@/core/storage/index.js";
import { TimeModule } from "@/core/time/index.js";
import type { TokenResponse } from "@/modules/auth/auth.schemas.js";
import { AccountExistsMail } from "@/modules/auth/templates/account-exists.mail.js";
import { PasswordResetMail } from "@/modules/auth/templates/password-reset.mail.js";
import { VerifyEmailMail } from "@/modules/auth/templates/verify-email.mail.js";
import type { ClientResponse, ListClientsResponse } from "@/modules/clients/clients.schemas.js";
import { FileProcessingService } from "@/modules/files/file-processing.service.js";
import { FilesRepository } from "@/modules/files/files.repository.js";
import { files } from "@/modules/files/files.tables.js";
import type { CreateUploadResponse } from "@/modules/files/files.schemas.js";
import { ContractSentMail } from "@/modules/contracts/templates/contract-sent.mail.js";
import { ContractSignedMail } from "@/modules/contracts/templates/contract-signed.mail.js";
import { InvoiceDraftedMail } from "@/modules/invoices/templates/invoice-drafted.mail.js";
import { InvoiceSentMail } from "@/modules/invoices/templates/invoice-sent.mail.js";
import { ProposalAcceptedMail } from "@/modules/proposals/templates/proposal-accepted.mail.js";
import { ProposalDeclinedMail } from "@/modules/proposals/templates/proposal-declined.mail.js";
import { ProposalSentMail } from "@/modules/proposals/templates/proposal-sent.mail.js";
import { WelcomeMail } from "@/modules/users/templates/welcome.mail.js";
import type { BusinessProfileResponse, UserResponse } from "@/modules/users/users.schemas.js";
import { businessProfiles, users } from "@/modules/users/users.tables.js";
import { FakeQueueProducer } from "../fakes/queue-producer.js";
import { fileFixture } from "../fixtures/files/fixtures.js";
import { authHeader } from "../helpers/auth.js";

// Set E2E_SKIP_STORAGE=true where the R2 dev buckets can't be reached: only the avatar is skipped.
const storageEnabled = process.env.E2E_SKIP_STORAGE !== "true";

const PROCESSING_TIMEOUT_MS = 30_000;

const MAIL_TEMPLATE_MAP = {
  "send-welcome": WelcomeMail,
  "send-account-exists": AccountExistsMail,
  "send-verify-email": VerifyEmailMail,
  "send-password-reset": PasswordResetMail,
  "send-proposal": ProposalSentMail,
  "send-proposal-accepted": ProposalAcceptedMail,
  "send-proposal-declined": ProposalDeclinedMail,
  "send-contract": ContractSentMail,
  "send-contract-signed": ContractSignedMail,
  "send-invoice": InvoiceSentMail,
  "send-invoice-drafted": InvoiceDraftedMail,
} satisfies MailTemplates;

// CompletedJobs without the jobs Redis: the test runs each job once.
class InMemoryCompletedJobs {
  private readonly done = new Set<string>();

  async has(queue: string, jobId: string): Promise<boolean> {
    return this.done.has(`${queue}:${jobId}`);
  }

  async mark(queue: string, jobId: string): Promise<void> {
    this.done.add(`${queue}:${jobId}`);
  }
}

// Fresh per run: counters live in the shared dev Redis, and a rerun must not start blocked.
const randomClientIp = (): string => {
  const hextet = () => Math.floor(Math.random() * 0x10000).toString(16);
  return `2001:db8:${hextet()}:${hextet()}::1`;
};

const refreshCookieOf = (res: request.Response): string | undefined => {
  const header = res.headers["set-cookie"] as unknown as string[] | undefined;
  const cookie = header?.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`));
  const value = cookie?.split(";")[0]?.slice(REFRESH_COOKIE_NAME.length + 1);
  return value ? value : undefined;
};

// Flow 1 of 11 (02 TRD §12, 03 TRD §12). Needs a migrated DB_URL and the throttler's Redis; cleans up after itself.
describe("Authentication flow (e2e)", () => {
  let app: INestApplication<App>;
  let db: Database;
  let worker: TestingModule;
  let mailer: TestingModule;
  let mailbox: InMemoryMailTransport;
  let mailProcessor: MailProcessor;
  let processing: FileProcessingService;
  let privateDisk: StorageDisk;
  let publicDisk: StorageDisk;
  let prefix: string;
  const mailProducer = new FakeQueueProducer<MailQueue>();
  const clientIp = randomClientIp();
  const email = `e2e-${randomUUID()}@example.test`;
  const password = "correct horse battery staple";
  const fileIds: string[] = [];
  const objectKeys: { private: string[]; public: string[] } = { private: [], public: [] };

  let userId: string | undefined;
  let accessToken: string;
  let refreshToken: string;

  const http = () => request(app.getHttpServer());
  const post = (path: string) => http().post(`${prefix}${path}`).set("X-Forwarded-For", clientIp);
  const get = (path: string) => http().get(`${prefix}${path}`).set("X-Forwarded-For", clientIp);
  const patch = (path: string) => http().patch(`${prefix}${path}`).set("X-Forwarded-For", clientIp);

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(getProducerToken(mailQueue))
      .useValue(mailProducer.asProducer())
      .overrideProvider(PasswordHasher)
      .useValue(new PasswordHasher({ logN: 10 }))
      .compile();
    // As main.ts: the loopback test client is a trusted proxy, so X-Forwarded-For is the client.
    app = moduleRef.createNestApplication(new NodeAdapter({ trustProxy: TRUSTED_PROXIES }), {
      rawBody: true,
    });
    const config = app.get<AppConfig>(appConfig.KEY);
    prefix = `/api/${config.apiVersion}`;
    app.setGlobalPrefix(prefix.slice(1));
    configureHttp(app, config);
    await app.init();
    db = app.get<Database>(getDrizzleToken());
    privateDisk = app.get<StorageDisk>(getDiskToken(DISKS.private));

    // The worker's mail side, without Redis: the test hands it the jobs the api enqueued.
    mailer = await Test.createTestingModule({
      imports: [
        AppConfigModule,
        MailModule.forRoot({ transport: InMemoryMailTransport, from: "e2e@example.test" }),
      ],
      providers: [
        MailProcessor,
        ...Object.values(MAIL_TEMPLATE_MAP),
        { provide: MAIL_TEMPLATES, useValue: MAIL_TEMPLATE_MAP },
        { provide: CompletedJobs, useClass: InMemoryCompletedJobs },
      ],
    })
      .overrideProvider(MailTransport)
      .useValue(new InMemoryMailTransport())
      .compile();
    mailProcessor = mailer.get(MailProcessor);
    mailbox = mailer.get<InMemoryMailTransport>(MailTransport);

    // As files.e2e-spec.ts drives it.
    worker = await Test.createTestingModule({
      imports: [
        AppConfigModule,
        TimeModule,
        DatabaseModule.forRoot("worker"),
        AppStorageModule.forRoot("worker"),
      ],
      providers: [FilesRepository, FileProcessingService],
    }).compile();
    await worker.init();
    processing = worker.get(FileProcessingService);
    publicDisk = worker.get<StorageDisk>(getDiskToken(DISKS.public));
  });

  afterAll(async () => {
    if (userId) {
      if (objectKeys.private.length > 0) {
        await privateDisk.delete(objectKeys.private).catch(() => undefined);
      }
      if (objectKeys.public.length > 0) {
        await publicDisk.delete(objectKeys.public).catch(() => undefined);
      }
      if (fileIds.length > 0) {
        await db.execute(sql`delete from nest_outbox.messages where key in ${fileIds}`);
      }
      // The profile points at its files and the files at the user: unlink before deleting.
      await db.update(users).set({ avatarFileId: null }).where(eq(users.id, userId));
      await db.delete(businessProfiles).where(eq(businessProfiles.ownerId, userId));
      // Clients go with the user (FK cascade); idempotency records only name their owner.
      await db.delete(idempotencyKeys).where(eq(idempotencyKeys.owner, userId));
      await db.delete(files).where(eq(files.ownerId, userId));
      await db.delete(users).where(eq(users.id, userId));
    }
    await mailer?.close();
    await worker?.close();
    await app?.close();
  });

  it("1. signs up and answers 202", async () => {
    const res = await post("/auth/sign-up").send({
      email,
      password,
      firstName: "Ada",
      lastName: "Lovelace",
    });

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: "pending_verification" });
    const [user] = await db.select().from(users).where(eq(users.email, email));
    userId = user?.id;
    expect(userId).toBeDefined();
  });

  let verifyToken: string;

  it("2. mails a verification link from the send-verify-email job", async () => {
    const [entry] = [...mailProducer.jobs].filter(([, job]) => job.name === "send-verify-email");
    expect(entry).toBeDefined();
    const [jobId, job] = entry!;

    await mailProcessor.process({ id: jobId, name: job.name, data: job.data } as unknown as Job);

    const sent = mailbox.assertSent({ to: email, mail: VerifyEmailMail });
    const [link] = sent.links;
    expect(link).toBeDefined();
    const token = new URL(link!).searchParams.get("token");
    expect(token).toBeTruthy();
    verifyToken = token!;
  });

  it("3. signs in with a token and the refresh cookie", async () => {
    const res = await post("/auth/sign-in").send({ email, password });

    expect(res.status).toBe(200);
    const body = res.body as TokenResponse;
    expect(body).toMatchObject({ tokenType: "Bearer", user: { email } });
    accessToken = body.accessToken;
    const cookie = refreshCookieOf(res);
    expect(cookie).toBeDefined();
    refreshToken = cookie!;
  });

  it("4. shows the email as unverified on GET /me", async () => {
    const res = await get("/me").set(authHeader(accessToken));

    expect(res.status).toBe(200);
    expect(res.body as UserResponse).toMatchObject({ email, emailVerified: false });
  });

  it("5. verifies the email with the mailed token", async () => {
    const res = await post("/auth/email/verify").send({ token: verifyToken });

    expect(res.status).toBe(200);
    const me = await get("/me").set(authHeader(accessToken));
    expect(me.body as UserResponse).toMatchObject({ emailVerified: true });
  });

  it("6. refreshes with the cookie and the CSRF header into a new token", async () => {
    const res = await post("/auth/refresh")
      .set("Cookie", `${REFRESH_COOKIE_NAME}=${refreshToken}`)
      .set("X-Requested-With", "lanx");

    expect(res.status).toBe(200);
    const body = res.body as TokenResponse;
    expect(body.accessToken).toBeTruthy();
    expect(body.user).toMatchObject({ email, emailVerified: true });
    const rotated = refreshCookieOf(res);
    expect(rotated).toBeDefined();
    expect(rotated).not.toBe(refreshToken);
    accessToken = body.accessToken;
    refreshToken = rotated!;
  });

  it.runIf(storageEnabled)(
    "7a. uploads an avatar through Files and sets it with PATCH /me",
    async () => {
      const bytes = fileFixture("photo.jpg");
      const created = await post("/files/uploads").set(authHeader(accessToken)).send({
        purpose: "avatar",
        fileName: "me.jpg",
        contentType: "image/jpeg",
        sizeBytes: bytes.length,
      });
      expect(created.status).toBe(201);
      const { file, upload } = created.body as CreateUploadResponse;
      fileIds.push(file.id);
      objectKeys.private.push(`staging/${userId}/${file.id}`);

      const put = await fetch(upload.url, {
        method: upload.method,
        headers: upload.headers,
        body: bytes,
      });
      expect(put.status).toBe(200);
      const completed = await post(`/files/${file.id}/complete`).set(authHeader(accessToken));
      expect(completed.status).toBe(200);
      await processing.process(file.id, { isLastAttempt: false });
      objectKeys.public.push(`avatar/${file.id}.webp`);

      const res = await patch("/me").set(authHeader(accessToken)).send({ avatarFileId: file.id });

      expect(res.status).toBe(200);
      expect(res.body as UserResponse).toMatchObject({ avatarFileId: file.id });
      expect((res.body as UserResponse).avatarUrl).toMatch(new RegExp(`avatar/${file.id}\\.webp$`));
    },
    PROCESSING_TIMEOUT_MS,
  );

  if (!storageEnabled) {
    console.warn("auth.e2e-spec: E2E_SKIP_STORAGE=true, so step 7's avatar upload is skipped.");
  }

  it("7b. saves the business name and country with PATCH /me/business", async () => {
    const res = await patch("/me/business")
      .set(authHeader(accessToken))
      .send({ businessName: "Analytical Engines", country: "GB" });

    expect(res.status).toBe(200);
    expect(res.body as BusinessProfileResponse).toMatchObject({
      businessName: "Analytical Engines",
      country: "GB",
    });
  });

  it("7c. creates a client with an Idempotency-Key and finds it with ?q=", async () => {
    const companyName = `Difference Engines ${randomUUID().slice(0, 8)}`;

    const created = await post("/clients")
      .set(authHeader(accessToken))
      .set("Idempotency-Key", randomUUID())
      .send({ companyName, firstName: "Charles", email: "charles@engines.example", country: "GB" });

    expect(created.status).toBe(201);
    const client = created.body as ClientResponse;
    expect(client).toMatchObject({
      companyName,
      displayName: companyName,
      status: "active",
      country: "GB",
    });

    const res = await get("/clients")
      .query({ q: companyName.slice("Difference ".length) })
      .set(authHeader(accessToken));

    expect(res.status).toBe(200);
    const list = res.body as ListClientsResponse;
    expect(list.data.map((c) => c.id)).toEqual([client.id]);
  });

  it("8. signs out with 204, after which the refresh cookie answers 401 INVALID_TOKEN", async () => {
    const cookie = `${REFRESH_COOKIE_NAME}=${refreshToken}`;

    const signOut = await post("/auth/sign-out").set("Cookie", cookie);
    expect(signOut.status).toBe(204);

    const res = await post("/auth/refresh").set("Cookie", cookie).set("X-Requested-With", "lanx");
    expectProblem(res, "INVALID_TOKEN", 401);
  });

  it("9. answers 401 UNAUTHORIZED on GET /me without a token", async () => {
    const res = await get("/me");

    expectProblem(res, "UNAUTHORIZED", 401);
    expect(res.headers["www-authenticate"]).toMatch(/^Bearer realm=/);
  });
});
