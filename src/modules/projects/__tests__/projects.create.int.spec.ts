import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityRecorder, activityEvents } from "@/core/activity/index.js";
import { MAX_MINOR_AMOUNT } from "@/core/money/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
import { buildMilestones, insertProject } from "../../../../test/factories/projects.js";
import { insertUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { expectOwnerIsolation } from "../../../../test/helpers/ownership.js";
import { createProjectsTestApp } from "../../../../test/helpers/projects-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { milestones, projects } from "../projects.tables.js";

const EXAMPLE_SCHEDULE = {
  billingType: "milestone",
  totalAmount: 190000,
  milestones: [
    { title: "Deposit", amount: 50000, dueOn: "2027-01-05", invoiceTrigger: "on_due_date" },
    { title: "Delivery", amount: 140000 },
  ],
};

// TRD §9 rows 1, 2, 3, 25
describe("Create and get projects", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app } = await createProjectsTestApp(db));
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
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());
  const validBody = () => ({
    clientId: clientA.id,
    title: "Shop redesign",
    currency: "USD",
    taxRateBps: 750,
    schedule: EXAMPLE_SCHEDULE,
  });
  const createProject = (body: object, key?: string) => {
    const req = http().post("/projects").set(authHeader(tokenA));
    if (key !== undefined) req.set("Idempotency-Key", key);
    return req.send(body);
  };
  const getProject = (id: string) => http().get(`/projects/${id}`).set(authHeader(tokenA));

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  const expectNothingStored = async () => {
    expect(await db.select().from(projects)).toHaveLength(0);
    expect(await db.select().from(milestones)).toHaveLength(0);
    expect(await db.select().from(activityEvents)).toHaveLength(0);
  };

  describe("POST /projects", () => {
    it("creates an active project with pending milestones in array order", async () => {
      const res = await createProject(validBody());

      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        status: "active",
        clientId: clientA.id,
        contractId: null,
        title: "Shop redesign",
        description: null,
        currency: "USD",
        taxRateBps: 750,
        schedule: {
          billingType: "milestone",
          totalAmount: 190000,
          milestones: [
            {
              id: expect.any(String),
              projectId: res.body.id,
              position: 0,
              title: "Deposit",
              description: null,
              amount: 50000,
              dueOn: "2027-01-05",
              invoiceTrigger: "on_due_date",
              status: "pending",
              completedAt: null,
              invoiceId: null,
            },
            {
              id: expect.any(String),
              projectId: res.body.id,
              position: 1,
              title: "Delivery",
              description: null,
              amount: 140000,
              dueOn: null,
              invoiceTrigger: "on_completion",
              status: "pending",
              completedAt: null,
              invoiceId: null,
            },
          ],
        },
        progress: { completedMilestones: 0, totalMilestones: 2, completedAmount: 0 },
        completedAt: null,
        archivedAt: null,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });
    });

    it("creates a fixed project with one milestone, defaulting the tax rate to 0", async () => {
      const { taxRateBps: _taxRateBps, ...body } = validBody();

      const res = await createProject({
        ...body,
        schedule: {
          billingType: "fixed",
          totalAmount: 1000,
          milestones: [{ title: "All of it", amount: 1000 }],
        },
      });

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ taxRateBps: 0, schedule: { billingType: "fixed" } });
    });

    it("stores empty descriptions as null", async () => {
      const res = await createProject({
        ...validBody(),
        description: "",
        schedule: {
          billingType: "fixed",
          totalAmount: 1,
          milestones: [{ title: "Only", description: "", amount: 1 }],
        },
      });

      expect(res.status).toBe(201);
      expect(res.body.description).toBeNull();
      expect(res.body.schedule.milestones[0].description).toBeNull();
    });

    it("records project.created by the owner", async () => {
      const res = await createProject(validBody());

      expect(await db.select().from(activityEvents)).toEqual([
        expect.objectContaining({
          ownerId: ownerA.id,
          subjectType: "project",
          subjectId: res.body.id,
          action: "project.created",
          actor: "owner",
          data: {},
        }),
      ]);
    });

    it("replays the first 201 for the same Idempotency-Key, creating one project", async () => {
      const first = await createProject(validBody(), "project-1");
      const second = await createProject(validBody(), "project-1");

      expect([first.status, second.status]).toEqual([201, 201]);
      expect(first.headers["idempotent-replayed"]).toBeUndefined();
      expect(second.headers["idempotent-replayed"]).toBe("true");
      expect(second.body).toEqual(first.body);
      expect(await db.select().from(projects)).toHaveLength(1);
    });

    it("refuses an archived client: 409 CLIENT_ARCHIVED", async () => {
      const archived = await insertArchivedClient(db, ownerA.id);

      const res = await createProject({ ...validBody(), clientId: archived.id });

      expectProblem(res, "CLIENT_ARCHIVED", 409);
      await expectNothingStored();
    });

    // §9 row 25
    it.each([
      ["another owner's client", async () => (await insertClient(db, ownerB.id)).id],
      ["an unknown client", async () => randomUUID()],
    ])("refuses %s: 404 NOT_FOUND", async (_label, clientIdOf) => {
      const res = await createProject({ ...validBody(), clientId: await clientIdOf() });

      expectProblem(res, "NOT_FOUND", 404);
      await expectNothingStored();
    });

    // §9 row 1
    it.each([
      ["an unknown field", { notes: "x" }],
      ["a bad currency", { currency: "XYZ" }],
      ["an empty title", { title: "  " }],
      ["a tax rate over 100%", { taxRateBps: 10001 }],
      ["a missing schedule", { schedule: undefined }],
      [
        "51 milestones",
        {
          schedule: {
            billingType: "milestone",
            totalAmount: 51,
            milestones: Array.from({ length: 51 }, () => ({ title: "x", amount: 1 })),
          },
        },
      ],
      [
        "a zero milestone amount",
        {
          schedule: {
            billingType: "fixed",
            totalAmount: 0,
            milestones: [{ title: "x", amount: 0 }],
          },
        },
      ],
      [
        "a milestone id",
        {
          schedule: {
            billingType: "fixed",
            totalAmount: 1,
            milestones: [{ id: randomUUID(), title: "x", amount: 1 }],
          },
        },
      ],
    ])("refuses %s: 422 VALIDATION_FAILED with errors[]", async (_label, overrides) => {
      const res = await createProject({ ...validBody(), ...overrides });

      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(res.body.errors).toEqual(expect.arrayContaining([expect.anything()]));
      await expectNothingStored();
    });

    // §9 row 2
    it("refuses on_due_date without dueOn: 422 at schedule.milestones[i].dueOn", async () => {
      const res = await createProject({
        ...validBody(),
        schedule: {
          billingType: "milestone",
          totalAmount: 2,
          milestones: [
            { title: "Deposit", amount: 1 },
            { title: "Final", amount: 1, invoiceTrigger: "on_due_date" },
          ],
        },
      });

      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(res.body.errors).toEqual([
        expect.objectContaining({ path: "schedule.milestones.1.dueOn" }),
      ]);
      await expectNothingStored();
    });

    // §9 row 3
    it.each([
      ["milestone", 100, [], ["no_milestones", "schedule_mismatch"]],
      ["milestone", 100, [60, 30], ["schedule_mismatch"]],
      ["fixed", 100, [60, 40], ["fixed_needs_one_milestone"]],
      ["fixed", 0, [], ["zero_total", "no_milestones", "fixed_needs_one_milestone"]],
      ["fixed", 0, [60, 40], ["zero_total", "fixed_needs_one_milestone", "schedule_mismatch"]],
    ])(
      "refuses a %s schedule of %i with milestones %j: 422 with %j",
      async (billingType, totalAmount, amounts, problems) => {
        const res = await createProject({
          ...validBody(),
          schedule: {
            billingType,
            totalAmount,
            milestones: amounts.map((amount) => ({ title: "Part", amount })),
          },
        });

        expectProblem(res, "PROJECT_SCHEDULE_INVALID", 422);
        expect(res.body.problems).toEqual(problems);
        await expectNothingStored();
      },
    );

    it("refuses milestones that add up past the largest amount: 422 at schedule.milestones", async () => {
      const res = await createProject({
        ...validBody(),
        schedule: {
          billingType: "milestone",
          totalAmount: MAX_MINOR_AMOUNT,
          milestones: [
            { title: "Deposit", amount: MAX_MINOR_AMOUNT },
            { title: "Final", amount: 1 },
          ],
        },
      });

      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(res.body.errors).toEqual([expect.objectContaining({ path: "schedule.milestones" })]);
      await expectNothingStored();
    });

    it("rolls back the project and milestones when the activity write fails", async () => {
      vi.spyOn(app.get(ActivityRecorder, { strict: false }), "record").mockRejectedValueOnce(
        new Error("activity write failed"),
      );

      const res = await createProject(validBody());

      expect(res.status).toBe(500);
      await expectNothingStored();
    });
  });

  describe("GET /projects/:id", () => {
    it("returns the created project", async () => {
      const created = await createProject(validBody());

      const res = await getProject(created.body.id);

      expect(res.status).toBe(200);
      expect(res.body).toEqual(created.body);
    });

    it("counts completed milestones and sums their amounts", async () => {
      const [first, ...rest] = buildMilestones();
      const { project } = await insertProject(db, ownerA.id, clientA.id, {
        milestones: [
          { ...first!, status: "completed", completedAt: new Date("2027-01-04T10:00:00.000Z") },
          ...rest,
        ],
      });

      const res = await getProject(project.id);

      expect(res.status).toBe(200);
      expect(res.body.progress).toEqual({
        completedMilestones: 1,
        totalMilestones: 2,
        completedAmount: 90000,
      });
      expect(res.body.schedule.milestones[0]).toMatchObject({
        status: "completed",
        completedAt: "2027-01-04T10:00:00.000Z",
      });
    });

    it("answers 404 for an unknown id and 422 for a malformed one", async () => {
      expectProblem(await getProject(randomUUID()), "NOT_FOUND", 404);
      expectProblem(await getProject("not-a-uuid"), "VALIDATION_FAILED", 422);
    });

    // §9 row 25
    it("hides another owner's project", async () => {
      const created = await createProject(validBody());

      await expectOwnerIsolation(app, tokenB, created.body.id, [
        { method: "get", path: (id) => `/projects/${id}` },
      ]);
    });
  });

  it("documents every route in OpenAPI with their schemas", () => {
    // As `/docs-json` serves it: plain JSON, read without the OpenAPI types.
    // oxlint-disable-next-line typescript/no-explicit-any
    const document: any = JSON.parse(
      JSON.stringify(SwaggerModule.createDocument(app, new DocumentBuilder().build())),
    );
    const schemaOf = (body: { content: { "application/json": { schema: object } } }) =>
      body.content["application/json"].schema;
    const create = document.paths["/projects"].post;
    const { get, patch, delete: remove } = document.paths["/projects/{id}"];

    expect(schemaOf(create.requestBody)).toHaveProperty("required", [
      "clientId",
      "title",
      "currency",
      "schedule",
    ]);
    expect(schemaOf(patch.requestBody)).toHaveProperty(
      "properties.schedule.properties.milestones.items.properties.id",
    );
    expect(schemaOf(patch.requestBody)).not.toHaveProperty("required");
    expect(remove.responses).toHaveProperty("204");
    for (const response of [
      create.responses["201"],
      get.responses["200"],
      patch.responses["200"],
    ]) {
      expect(schemaOf(response)).toHaveProperty("properties.progress");
      expect(schemaOf(response)).toHaveProperty("properties.schedule.properties.milestones");
    }
    for (const operation of [create, get, patch, remove]) {
      expect(operation.security).toEqual([{ "access-token": [] }]);
    }
  });
});
