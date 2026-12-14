import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { expect } from "vitest";
import { authHeader } from "./auth.js";

/** One owner-scoped `:id` route, as `expectOwnerIsolation` calls it. */
export interface OwnedRoute {
  method: "get" | "post" | "patch" | "delete";
  /** The path for a record id, as the app under test serves it, e.g. (id) => `/clients/${id}/archive`. */
  path: (id: string) => string;
  /** A valid body, so the call reaches the ownership check rather than failing validation. */
  body?: object;
}

/**
 * Calls every route as `intruderToken` on `ownedId`, and expects 404 NOT_FOUND problem+json for
 * each: another owner's record answers exactly as an unknown id does (08 — Authorization).
 *
 * The ownership suite every module copies (`<module>.ownership.int.spec.ts`):
 * - list **every** `:id` route of the module (reads, updates and actions), with a body that
 *   would pass validation;
 * - reload the owner's row afterwards and assert it is unchanged, since a 404 alone doesn't prove
 *   the write was skipped;
 * - check the list endpoints (with and without filters or search) separately: they answer 200
 *   with none of the owner's records, not 404.
 */
export const expectOwnerIsolation = async (
  app: INestApplication,
  intruderToken: string,
  ownedId: string,
  routes: readonly OwnedRoute[],
): Promise<void> => {
  expect(routes.length, "expectOwnerIsolation needs at least one route").toBeGreaterThan(0);
  const http = request(app.getHttpServer() as App);

  for (const route of routes) {
    const path = route.path(ownedId);
    const label = `${route.method.toUpperCase()} ${path}`;
    const req = http[route.method](path).set(authHeader(intruderToken));
    const res = route.body === undefined ? await req : await req.send(route.body);

    expect(res.status, `${label} status`).toBe(404);
    expect(res.headers["content-type"], `${label} content-type`).toContain(
      "application/problem+json",
    );
    expect(res.body, `${label} body`).toMatchObject({
      success: false,
      errorCode: "NOT_FOUND",
      statusCode: 404,
    });
  }
};
