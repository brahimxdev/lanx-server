import { randomUUID } from "node:crypto";
import { type INestApplication, Logger } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppException } from "@/core/errors/index.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
import { insertUser } from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { toClientResponse } from "../clients.mapper.js";
import { ClientsModule } from "../clients.module.js";
import { ClientsService } from "../clients.service.js";
import { type ClientRow, clients } from "../clients.tables.js";

/** `POST /clients/:id/archive` and `/restore` (TRD §6), `requireActiveForOwner` (§15), §9 rows 3, 4, 11, 12. */
describe("Archive and restore clients", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let clientsService: ClientsService;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app, clock } = await createAuthTestApp(db, { imports: [ClientsModule] }));
    clientsService = app.get(ClientsService);
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    ownerA = await insertUser(db);
    ownerB = await insertUser(db);
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());
  const act = (action: "archive" | "restore", id: string, as = tokenA) =>
    http().post(`/clients/${id}/${action}`).set(authHeader(as));

  const reload = async (client: ClientRow): Promise<ClientRow> => {
    const [row] = await db.select().from(clients).where(eq(clients.id, client.id));
    if (!row) throw new Error(`Client ${client.id} disappeared`);
    return row;
  };

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  /** Transition log lines that name `client`, from the service's `Logger`. */
  const spyTransitionLogs = () => vi.spyOn(Logger.prototype, "log");
  const transitionLogsFor = (spy: ReturnType<typeof spyTransitionLogs>, client: ClientRow) =>
    spy.mock.calls.filter(([message]) => String(message).includes(`Client ${client.id} `));

  describe("archive", () => {
    it("moves an active client to archived, archivedAt = the clock's time", async () => {
      const client = await insertClient(db, ownerA.id);
      const now = new Date("2026-12-14T09:30:00.000Z");
      clock.set(now);
      const logs = spyTransitionLogs();

      const res = await act("archive", client.id);

      expect(res.status).toBe(200);
      const after = await reload(client);
      expect(after).toMatchObject({ status: "archived", archivedAt: now });
      expect(res.body).toEqual(toClientResponse(after));
      expect(res.body).toMatchObject({ status: "archived", archivedAt: now.toISOString() });
      expect(transitionLogsFor(logs, client)).toHaveLength(1);
    });

    // §9 row 11
    it("returns an archived client unchanged (200)", async () => {
      const client = await insertArchivedClient(db, ownerA.id, {
        archivedAt: new Date("2026-12-01T08:00:00.000Z"),
      });
      clock.set(new Date("2026-12-14T09:30:00.000Z"));
      const logs = spyTransitionLogs();

      const res = await act("archive", client.id);

      expect(res.status).toBe(200);
      expect(res.body).toEqual(toClientResponse(client));
      expect(await reload(client)).toEqual(client);
      expect(transitionLogsFor(logs, client)).toHaveLength(0);
    });

    // §9 row 3
    it("answers 200 to both of two concurrent archives, with one transition", async () => {
      const client = await insertClient(db, ownerA.id);
      const logs = spyTransitionLogs();

      const [first, second] = await Promise.all([
        act("archive", client.id),
        act("archive", client.id),
      ]);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      const after = await reload(client);
      expect(after.status).toBe("archived");
      expect(first.body).toEqual(toClientResponse(after));
      expect(second.body).toEqual(toClientResponse(after));
      expect(transitionLogsFor(logs, client)).toHaveLength(1);
    });
  });

  describe("restore", () => {
    it("moves an archived client to active, archivedAt = null", async () => {
      const client = await insertArchivedClient(db, ownerA.id);
      const logs = spyTransitionLogs();

      const res = await act("restore", client.id);

      expect(res.status).toBe(200);
      const after = await reload(client);
      expect(after).toMatchObject({ status: "active", archivedAt: null });
      expect(res.body).toEqual(toClientResponse(after));
      expect(res.body).toMatchObject({ status: "active", archivedAt: null });
      expect(transitionLogsFor(logs, client)).toHaveLength(1);
    });

    // §9 row 11
    it("returns an active client unchanged (200)", async () => {
      const client = await insertClient(db, ownerA.id);

      const res = await act("restore", client.id);

      expect(res.status).toBe(200);
      expect(res.body).toEqual(toClientResponse(client));
      expect(await reload(client)).toEqual(client);
    });

    it("archives again after a restore, with the clock's new time", async () => {
      const client = await insertClient(db, ownerA.id);
      clock.set(new Date("2026-12-14T09:00:00.000Z"));
      await act("archive", client.id).expect(200);
      await act("restore", client.id).expect(200);
      clock.set(new Date("2026-12-14T10:00:00.000Z"));

      const res = await act("archive", client.id);

      expect(res.body).toMatchObject({
        status: "archived",
        archivedAt: "2026-12-14T10:00:00.000Z",
      });
    });
  });

  // §9 row 4
  it("lets archive race restore: both 200, and the row is consistent", async () => {
    const client = await insertClient(db, ownerA.id);

    const [archived, restored] = await Promise.all([
      act("archive", client.id),
      act("restore", client.id),
    ]);

    expect(archived.status).toBe(200);
    expect(restored.status).toBe(200);
    const after = await reload(client);
    // `clients_archived_check` holds whichever committed last.
    expect(after.archivedAt === null).toBe(after.status === "active");
  });

  describe("errors", () => {
    it.each(["archive", "restore"] as const)(
      "%s answers 404 NOT_FOUND for an unknown id",
      async (action) => {
        const res = await act(action, randomUUID());

        expectProblem(res, "NOT_FOUND", 404);
        expect(res.body.detail).toBe("Client not found.");
      },
    );

    it.each(["archive", "restore"] as const)(
      "%s answers 422 VALIDATION_FAILED for a malformed id",
      async (action) => {
        expectProblem(await act(action, "not-a-uuid"), "VALIDATION_FAILED", 422);
      },
    );

    it.each(["archive", "restore"] as const)("%s answers 401 without a token", async (action) => {
      const client = await insertClient(db, ownerA.id);

      expectProblem(await http().post(`/clients/${client.id}/${action}`), "UNAUTHORIZED", 401);
      expect(await reload(client)).toEqual(client);
    });
  });

  describe("ownership isolation", () => {
    it("answers 404 to B's archive of A's active client, and A's status is unchanged", async () => {
      const client = await insertClient(db, ownerA.id);

      const res = await act("archive", client.id, tokenB);

      expectProblem(res, "NOT_FOUND", 404);
      expect(res.body.detail).toBe("Client not found.");
      expect(await reload(client)).toEqual(client);
    });

    it("answers 404 to B's restore of A's archived client, and A's status is unchanged", async () => {
      const client = await insertArchivedClient(db, ownerA.id);

      const res = await act("restore", client.id, tokenB);

      expectProblem(res, "NOT_FOUND", 404);
      expect(await reload(client)).toEqual(client);
    });

    it.each(["archive", "restore"] as const)(
      "answers 404 to B's no-op %s of A's client",
      async (action) => {
        const client =
          action === "archive"
            ? await insertArchivedClient(db, ownerA.id)
            : await insertClient(db, ownerA.id);

        expectProblem(await act(action, client.id, tokenB), "NOT_FOUND", 404);
        expect(await reload(client)).toEqual(client);
      },
    );
  });

  // §9 row 12, TRD §15
  describe("requireActiveForOwner", () => {
    const expectAppError = async (promise: Promise<unknown>, code: string, status: number) => {
      await expect(promise).rejects.toBeInstanceOf(AppException);
      await expect(promise).rejects.toMatchObject({ code, status });
    };

    it("returns an active client", async () => {
      const client = await insertClient(db, ownerA.id);

      const row = await db.transaction((tx) =>
        clientsService.requireActiveForOwner(ownerA.id, client.id, tx),
      );

      expect(row).toEqual(client);
    });

    it("throws 409 CLIENT_ARCHIVED for an archived client", async () => {
      const client = await insertArchivedClient(db, ownerA.id);

      await expectAppError(
        db.transaction((tx) => clientsService.requireActiveForOwner(ownerA.id, client.id, tx)),
        "CLIENT_ARCHIVED",
        409,
      );
    });

    it("throws 404 NOT_FOUND for another owner's client", async () => {
      const client = await insertClient(db, ownerA.id);

      await expectAppError(
        db.transaction((tx) => clientsService.requireActiveForOwner(ownerB.id, client.id, tx)),
        "NOT_FOUND",
        404,
      );
    });

    it("throws 404 NOT_FOUND for an unknown id", async () => {
      await expectAppError(
        db.transaction((tx) => clientsService.requireActiveForOwner(ownerA.id, randomUUID(), tx)),
        "NOT_FOUND",
        404,
      );
    });

    it("sees the caller's transaction: a client archived earlier in it is refused", async () => {
      const client = await insertClient(db, ownerA.id);

      await expectAppError(
        db.transaction(async (tx) => {
          await tx
            .update(clients)
            .set({ status: "archived", archivedAt: clock.now() })
            .where(eq(clients.id, client.id));
          return clientsService.requireActiveForOwner(ownerA.id, client.id, tx);
        }),
        "CLIENT_ARCHIVED",
        409,
      );
      // The transaction rolled back.
      expect(await reload(client)).toEqual(client);
    });
  });
});
