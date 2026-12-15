import { AuthenticationRegistry, type JwtClaims } from "@nestjs/authentication";
import { describe, expect, it, vi } from "vitest";
import type { UsersService } from "@/modules/users/users.service.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { LanxJwtProvider } from "../lanx-jwt.provider.js";
import type { AccessTokenRevocationList } from "../sessions/access-token-revocation-list.js";

const USER_ID = "0b8f4c3e-6a51-4b8e-9d55-0c1f4f7a2d10";
const SESSION_ID = "7d4a3c2b-1e0f-4a9b-8c7d-6e5f4a3b2c1d";

class TestableProvider extends LanxJwtProvider {
  check(claims: JwtClaims) {
    return this.validate(claims);
  }
}

const setup = (user: Partial<UserRow> | null, { revoked = false } = {}) => {
  const findById = vi.fn(async () => (user ? ({ id: USER_ID, ...user } as UserRow) : null));
  const isSessionRevoked = vi.fn(async () => revoked);
  const registry = new AuthenticationRegistry();
  const registerProvider = vi.spyOn(registry, "registerProvider");
  const provider = new TestableProvider(
    { findById } as unknown as UsersService,
    { isSessionRevoked } as unknown as AccessTokenRevocationList,
    registry,
  );
  return { provider, findById, isSessionRevoked, registerProvider };
};

describe("LanxJwtProvider", () => {
  it("registers itself with the registry", () => {
    const { provider, registerProvider } = setup(null);
    expect(registerProvider).toHaveBeenCalledWith(provider);
  });

  it("returns null for an unknown user", async () => {
    const { provider, findById } = setup(null);
    await expect(provider.check({ sub: USER_ID, sid: SESSION_ID })).resolves.toBeNull();
    expect(findById).toHaveBeenCalledWith(USER_ID);
  });

  it("returns null without a subject, without a lookup", async () => {
    const { provider, findById } = setup({ emailVerifiedAt: null });
    await expect(provider.check({})).resolves.toBeNull();
    expect(findById).not.toHaveBeenCalled();
  });

  it("returns null without a session claim, without a lookup", async () => {
    const { provider, findById, isSessionRevoked } = setup({ emailVerifiedAt: null });
    await expect(provider.check({ sub: USER_ID })).resolves.toBeNull();
    expect(findById).not.toHaveBeenCalled();
    expect(isSessionRevoked).not.toHaveBeenCalled();
  });

  it("returns null for a revoked session", async () => {
    const { provider, isSessionRevoked } = setup({ emailVerifiedAt: null }, { revoked: true });
    await expect(provider.check({ sub: USER_ID, sid: SESSION_ID })).resolves.toBeNull();
    expect(isSessionRevoked).toHaveBeenCalledWith(SESSION_ID);
  });

  it("maps a verified email", async () => {
    const { provider } = setup({ emailVerifiedAt: new Date("2026-01-01T00:00:00Z") });
    await expect(provider.check({ sub: USER_ID, sid: SESSION_ID })).resolves.toEqual({
      id: USER_ID,
      emailVerified: true,
      sessionId: SESSION_ID,
    });
  });

  it("maps an unverified email", async () => {
    const { provider } = setup({ emailVerifiedAt: null });
    await expect(provider.check({ sub: USER_ID, sid: SESSION_ID })).resolves.toEqual({
      id: USER_ID,
      emailVerified: false,
      sessionId: SESSION_ID,
    });
  });
});
