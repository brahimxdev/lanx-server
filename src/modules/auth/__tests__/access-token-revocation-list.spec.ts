import type { Redis } from "ioredis";
import { describe, expect, it, vi } from "vitest";
import { AccessTokenRevocationList } from "../sessions/access-token-revocation-list.js";

const OPTIONS = {
  keyPrefix: "lanx:auth:revoked-sid:",
  warnIntervalMs: 0,
  accessTokenTtlMs: 900_000,
};

const fakeRedis = (overrides: Record<string, unknown> = {}) => {
  const set = vi.fn();
  const exec = vi.fn(async () => [[null, "OK"]]);
  const client = {
    on: vi.fn(),
    exists: vi.fn(async () => 0),
    pipeline: vi.fn(() => ({ set, exec })),
    ...overrides,
  };
  return { client, set, exec };
};

describe("AccessTokenRevocationList", () => {
  it("revokes each session for one access-token lifetime", async () => {
    const { client, set } = fakeRedis();
    const list = new AccessTokenRevocationList(client as unknown as Redis, OPTIONS);

    await list.revokeSessions(["a", "b"]);

    expect(set).toHaveBeenCalledWith("lanx:auth:revoked-sid:a", "1", "PX", 900_000);
    expect(set).toHaveBeenCalledWith("lanx:auth:revoked-sid:b", "1", "PX", 900_000);
  });

  it("sends nothing for no sessions", async () => {
    const { client } = fakeRedis();
    await new AccessTokenRevocationList(client as unknown as Redis, OPTIONS).revokeSessions([]);
    expect(client.pipeline).not.toHaveBeenCalled();
  });

  it("answers from the key's existence", async () => {
    const { client } = fakeRedis({ exists: vi.fn(async () => 1) });
    const list = new AccessTokenRevocationList(client as unknown as Redis, OPTIONS);
    await expect(list.isSessionRevoked("a")).resolves.toBe(true);
    expect(client.exists).toHaveBeenCalledWith("lanx:auth:revoked-sid:a");
  });

  it("fails open when Redis is unreachable", async () => {
    const { client } = fakeRedis({
      exists: vi.fn(async () => {
        throw new Error("Connection is closed.");
      }),
    });
    const list = new AccessTokenRevocationList(client as unknown as Redis, OPTIONS);
    await expect(list.isSessionRevoked("a")).resolves.toBe(false);
  });

  it("swallows a failed revoke: Postgres already ended the session", async () => {
    const { client } = fakeRedis({
      pipeline: vi.fn(() => ({
        set: vi.fn(),
        exec: vi.fn(async () => {
          throw new Error("timeout");
        }),
      })),
    });
    const list = new AccessTokenRevocationList(client as unknown as Redis, OPTIONS);
    await expect(list.revokeSessions(["a"])).resolves.toBeUndefined();
  });
});
