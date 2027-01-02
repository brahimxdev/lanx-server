import { getQueueToken } from "@nestjs/bullmq";
import { type DynamicModule, type INestApplication, Logger, Module } from "@nestjs/common";
import { OutboxInbox } from "@nestjs/outbox";
import type { Queue } from "bullmq";
import { sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AppConfig, paymentsConfig, type PaymentsConfig } from "@/config/index.js";
import { configureHttp } from "@/core/http/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import { QueueCoreModule } from "@/core/queues/index.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import {
  type BachsEvent,
  buildBachsEvent,
  nowSeconds,
  signedHeaders,
  TEST_WEBHOOK_SECRET,
} from "../../../../test/helpers/bachs-webhook.js";
import { TEST_PAYMENTS_CONFIG } from "../../../../test/helpers/payments-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { PaymentsWebhooksModule } from "../payments-webhooks.module.js";
import { paymentsSyncQueue } from "../payments.queue.js";

const FRONT_END = "https://app.example.test";

const HTTP_CONFIG = {
  frontEndDomain: FRONT_END,
  apiDomain: "https://api.example.test",
  docsOrigin: undefined,
  apiVersion: "v1",
  environment: "test",
  isDev: false,
  isStaging: false,
  isProd: true,
  isHttps: true,
} as unknown as AppConfig;

const testPaymentsConfigModule = (bachsWebhookSecret: string | undefined): DynamicModule => {
  @Module({})
  class TestPaymentsConfigModule {}
  const config: PaymentsConfig = { ...TEST_PAYMENTS_CONFIG, bachsWebhookSecret };
  return {
    module: TestPaymentsConfigModule,
    global: true,
    providers: [{ provide: paymentsConfig.KEY, useValue: config }],
    exports: [paymentsConfig.KEY],
  };
};

const createApp = (db: TestDatabase, secret: string | undefined) =>
  createAuthTestApp(db, {
    imports: [
      testPaymentsConfigModule(secret),
      QueueCoreModule.forRoot("api"),
      OutboxCoreModule.forRoot("api"),
      PaymentsWebhooksModule,
    ],
    configure: (app) => configureHttp(app, HTTP_CONFIG),
  });

// TRD §9 rows 28, 29, 30, 39
describe("POST /webhooks/bachs", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let queue: Queue;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app } = await createApp(db, TEST_WEBHOOK_SECRET));
    queue = app.get<Queue>(getQueueToken(paymentsSyncQueue.name), { strict: false });
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
  });

  afterEach(() => vi.restoreAllMocks());

  const post = (body: string, headers: Record<string, string>) =>
    request(app.getHttpServer()).post("/webhooks/bachs").set(headers).send(body);
  const deliver = (event: BachsEvent, headers: Record<string, string> = {}) => {
    const body = JSON.stringify(event);
    return post(body, { ...signedHeaders(body), ...headers });
  };
  const jobs = () => queue.getJobs();
  const inbox = async () =>
    (await db.execute<Record<string, unknown>>(sql`select * from nest_outbox.inbox`)).rows;

  const expectRefused = async (response: request.Response, status: number) => {
    expect(response.status).toBe(status);
    expect(response.headers["content-type"]).toContain("application/problem+json");
    expect(await jobs()).toHaveLength(0);
    expect(await inbox()).toHaveLength(0);
  };

  it("answers an empty 200 and enqueues one job", async () => {
    const event = buildBachsEvent();

    const response = await deliver(event);

    expect(response.status).toBe(200);
    expect(response.text).toBe("");
    const [job, ...others] = await jobs();
    expect(others).toHaveLength(0);
    expect(job).toMatchObject({
      id: `process-webhook-event-${event.id}`,
      name: "process-webhook-event",
      data: {
        eventId: event.id,
        type: "collection.succeeded",
        accountId: "acct_1",
        objectId: "ch_1",
      },
      opts: { attempts: 8, backoff: { type: "exponential", delay: 10_000 } },
    });
  });

  it("enqueues nothing for the same event again", async () => {
    const event = buildBachsEvent();
    const add = vi.spyOn(queue, "add");
    await deliver(event);

    const again = await deliver(event);

    expect(again.status).toBe(200);
    expect(again.text).toBe("");
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("refuses a changed byte (row 28)", async () => {
    const body = JSON.stringify(buildBachsEvent());
    await expectRefused(await post(body.replace("125.00", "925.00"), signedHeaders(body)), 401);
  });

  it("refuses an old timestamp (row 28)", async () => {
    const body = JSON.stringify(buildBachsEvent());
    const headers = signedHeaders(body, { timestamp: nowSeconds() - 310 });
    await expectRefused(await post(body, headers), 401);
  });

  it("refuses a wrong secret and a missing signature (row 28)", async () => {
    const body = JSON.stringify(buildBachsEvent());
    await expectRefused(await post(body, signedHeaders(body, { secret: "whsec_wrong" })), 401);
    await expectRefused(await post(body, { "content-type": "application/json" }), 401);
  });

  it("answers 400 to a body that isn't JSON", async () => {
    await expectRefused(await post("{nope", signedHeaders("{nope")), 400);
  });

  it("answers 503 while the jobs Redis is down, then processes the redelivery (row 29)", async () => {
    const event = buildBachsEvent();
    vi.spyOn(queue, "add").mockRejectedValueOnce(
      Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    );

    const response = await deliver(event);
    await expectRefused(response, 503);
    expect(response.body).toMatchObject({ errorCode: "SERVICE_UNAVAILABLE" });

    expect((await deliver(event)).status).toBe(200);
    expect(await jobs()).toHaveLength(1);
  });

  it("answers 503 while Postgres is down (row 39)", async () => {
    vi.spyOn(app.get(OutboxInbox, { strict: false }), "process").mockRejectedValueOnce(
      Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    );
    await expectRefused(await deliver(buildBachsEvent()), 503);
  });

  it("answers 200 to unknown fields and ignores an unknown type (row 30)", async () => {
    const known = buildBachsEvent({ livemode: false, data: { charge_id: "ch_1", new_field: {} } });
    expect((await deliver(known)).status).toBe(200);
    expect(await jobs()).toHaveLength(1);

    expect((await deliver(buildBachsEvent({ type: "payout.paid" }))).status).toBe(200);
    expect((await deliver(buildBachsEvent({ account: undefined }))).status).toBe(200);
    expect((await deliver(buildBachsEvent({ id: "evt:1" }))).status).toBe(200);
    expect(await jobs()).toHaveLength(1);
  });

  it("answers 200 when the event's job has already failed", async () => {
    vi.spyOn(queue, "add").mockResolvedValueOnce({
      id: "1",
      getState: () => Promise.resolve("failed"),
    } as never);
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const event = buildBachsEvent();

    expect((await deliver(event)).status).toBe(200);

    expect(warn).toHaveBeenCalledWith("Webhook event already failed processing", {
      eventId: event.id,
      type: event.type,
    });
    expect(await inbox()).toHaveLength(1);
  });

  it("passes the CSRF check without an Origin, and not with a foreign one", async () => {
    expect((await deliver(buildBachsEvent())).status).toBe(200);

    const foreign = await deliver(buildBachsEvent(), { origin: "https://evil.example" });
    expect(foreign.status).toBe(403);
    expect(await jobs()).toHaveLength(1);
  });

  it("isn't throttled", async () => {
    const body = JSON.stringify(buildBachsEvent());
    const headers = signedHeaders(body);
    const statuses = new Set<number>();
    for (let sent = 0; sent < 110; sent += 1) statuses.add((await post(body, headers)).status);
    expect([...statuses]).toEqual([200]);
  });

  it("neither logs nor stores the payload", async () => {
    const levels = (["log", "warn", "error", "debug", "verbose"] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );
    const data = { charge_id: "ch_1", customer: "private@example.test" };
    await deliver(buildBachsEvent({ data }));
    await deliver(buildBachsEvent({ type: "payout.paid", data }));
    const body = JSON.stringify(buildBachsEvent({ data }));
    await post(body, signedHeaders(body, { secret: "whsec_wrong" }));

    const logged = JSON.stringify(levels.flatMap((level) => level.mock.calls));
    expect(logged).toContain("Ignored webhook event");
    expect(logged).not.toContain("private@example.test");
    expect(await inbox()).toHaveLength(2);
    expect(JSON.stringify(await inbox())).not.toContain("private@example.test");
    const stored = (await jobs()).map((job) => job.data as unknown);
    expect(JSON.stringify(stored)).not.toContain("private@example.test");
  });

  it.each([undefined, ""])("refuses to start with the secret %j", async (secret) => {
    await expect(createApp(db, secret)).rejects.toThrow("receivers.bachs.secret");
  });
});
