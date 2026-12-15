import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { expect } from "vitest";
import { authHeader } from "./auth.js";

export interface OwnedRoute {
  method: "get" | "post" | "patch" | "delete";
  path: (id: string) => string;
  // Valid, so the call reaches the ownership check rather than failing validation.
  body?: object;
  headers?: Record<string, string>;
}

// Every module's ownership suite must list every :id route and reload the owner's row afterwards: a 404 alone doesn't prove the write was skipped.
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
    const req = http[route.method](path)
      .set(authHeader(intruderToken))
      .set(route.headers ?? {});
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
