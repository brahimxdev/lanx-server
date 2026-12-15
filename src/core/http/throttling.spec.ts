import { createHash } from "node:crypto";
import type { ExecutionContext } from "@nestjs/common";
import type { ThrottlerOptions, ThrottlerStorage } from "@nestjs/throttler";
import { describe, expect, it, vi } from "vitest";
import {
  AccountThrottle,
  PublicTokenThrottle,
  THROTTLE_SETS,
  type ThrottledRequest,
  accountEmail,
  accountTracker,
  clientIp,
  publicTokenTracker,
  throttlerOptions,
  userTracker,
} from "./throttling.js";

class Routes {
  @AccountThrottle()
  signIn() {}

  @PublicTokenThrottle()
  acceptProposal() {}

  createClient() {}
}

const handlerOf = (name: keyof Routes): unknown => Reflect.get(Routes.prototype, name);

const contextFor = (req: ThrottledRequest, handler = handlerOf("createClient")) =>
  ({
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => handler,
    getClass: () => Routes,
  }) as unknown as ExecutionContext;

const storage: ThrottlerStorage = { increment: vi.fn() };

const setNamed = (name: string): ThrottlerOptions => {
  const options = throttlerOptions(storage);
  if (Array.isArray(options)) throw new Error("expected the options object");
  const set = options.throttlers.find((throttler) => throttler.name === name);
  if (!set) throw new Error(`no ${name} set`);
  return set;
};

describe("clientIp", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"],
    ["::ffff:203.0.113.7", "203.0.113.7"],
    ["2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:db8:1:2::/64"],
    ["2001:db8:1:2::1", "2001:db8:1:2::/64"],
  ])("normalises %s to %s", (ip, expected) => {
    expect(clientIp({ ip })).toBe(expected);
  });

  it("groups addresses of one IPv6 /64 into one tracker", () => {
    expect(clientIp({ ip: "2001:db8:1:2::1" })).toBe(clientIp({ ip: "2001:db8:1:2::ffff" }));
  });

  it("falls back to one shared bucket without an IP", () => {
    expect(clientIp({})).toBe("unknown");
    expect(clientIp({ ip: "" })).toBe("unknown");
  });
});

describe("accountEmail", () => {
  it("trims, NFC-normalises and lowercases the body email", () => {
    // "é" as e + combining acute (NFD) must match the precomposed form.
    expect(accountEmail({ body: { email: "  René@Example.COM " } })).toBe("rené@example.com");
  });

  it.each([
    ["no body", undefined],
    ["a non-object body", "email=a@b.c"],
    ["no email", { name: "x" }],
    ["a non-string email", { email: 42 }],
    ["a blank email", { email: "   " }],
  ])("is empty for %s", (_, body) => {
    expect(accountEmail({ body })).toBe("");
  });
});

describe("trackers", () => {
  it("account: <email>|<ip>", () => {
    expect(accountTracker({ ip: "203.0.113.7", body: { email: "A@b.co" } })).toBe(
      "a@b.co|203.0.113.7",
    );
  });

  it("user: the user id", () => {
    expect(userTracker({ user: { id: "u-1", emailVerified: true } })).toBe("u-1");
  });

  it("publicToken: SHA-256 hex of the :token param, never the token itself", () => {
    const token = "A".repeat(43);
    const tracker = publicTokenTracker({ params: { token } });
    expect(tracker).toBe(createHash("sha256").update(token).digest("hex"));
    expect(tracker).not.toContain(token);
    expect(publicTokenTracker({ params: { token: "B".repeat(43) } })).not.toBe(tracker);
  });
});

describe("throttlerOptions", () => {
  it("defines the four sets with the TRD §10 limits and no rate-limit headers", () => {
    const options = throttlerOptions(storage);
    expect(Array.isArray(options)).toBe(false);
    if (Array.isArray(options)) return;
    expect(options.storage).toBe(storage);
    expect(options.setHeaders).toBe(false);
    expect(options.throttlers.map(({ name, limit, ttl }) => ({ name, limit, ttl }))).toEqual([
      { name: "default", limit: 100, ttl: 60_000 },
      { name: "account", limit: 5, ttl: 15 * 60_000 },
      { name: "user", limit: 300, ttl: 60_000 },
      { name: "publicToken", limit: 10, ttl: 60_000 },
    ]);
    expect(options.throttlers.map(({ name }) => name)).toEqual([...THROTTLE_SETS]);
  });

  it("default: tracks the normalised client IP and never skips", () => {
    const set = setNamed("default");
    expect(set.skipIf).toBeUndefined();
    expect(set.getTracker?.({ ip: "::ffff:198.51.100.1" }, contextFor({}))).toBe("198.51.100.1");
  });

  it("account: applies only to @AccountThrottle() routes with an email", async () => {
    const set = setNamed("account");
    const signIn = handlerOf("signIn");
    expect(await set.skipIf?.(contextFor({ body: {} }, signIn))).toBe(true);
    expect(await set.skipIf?.(contextFor({ body: { email: "a@b.co" } }, signIn))).toBe(false);
    expect(await set.skipIf?.(contextFor({ body: { email: "a@b.co" } }))).toBe(true);
  });

  it("user: skipped without an authenticated user", async () => {
    const set = setNamed("user");
    expect(await set.skipIf?.(contextFor({}))).toBe(true);
    expect(await set.skipIf?.(contextFor({ user: { id: "u-1", emailVerified: true } }))).toBe(
      false,
    );
    expect(set.getTracker?.({ user: { id: "u-1", emailVerified: true } }, contextFor({}))).toBe(
      "u-1",
    );
  });

  it("publicToken: applies only to @PublicTokenThrottle() routes with a :token param", async () => {
    const set = setNamed("publicToken");
    const accept = handlerOf("acceptProposal");
    const params = { token: "A".repeat(43) };
    expect(await set.skipIf?.(contextFor({ params }, accept))).toBe(false);
    expect(await set.skipIf?.(contextFor({ params: {} }, accept))).toBe(true);
    expect(await set.skipIf?.(contextFor({}, accept))).toBe(true);
    expect(await set.skipIf?.(contextFor({ params }))).toBe(true);
  });
});
