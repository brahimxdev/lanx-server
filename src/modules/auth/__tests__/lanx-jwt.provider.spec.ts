import { AuthenticationRegistry, type JwtClaims } from "@nestjs/authentication";
import { describe, expect, it, vi } from "vitest";
import type { UsersService } from "@/modules/users/users.service.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { LanxJwtProvider } from "../lanx-jwt.provider.js";

const USER_ID = "0b8f4c3e-6a51-4b8e-9d55-0c1f4f7a2d10";

/** Exposes the protected `validate()`. */
class TestableProvider extends LanxJwtProvider {
  check(claims: JwtClaims) {
    return this.validate(claims);
  }
}

const setup = (user: Partial<UserRow> | null) => {
  const findById = vi.fn(async () => (user ? ({ id: USER_ID, ...user } as UserRow) : null));
  const registry = new AuthenticationRegistry();
  const registerProvider = vi.spyOn(registry, "registerProvider");
  const provider = new TestableProvider({ findById } as unknown as UsersService, registry);
  return { provider, findById, registerProvider };
};

describe("LanxJwtProvider", () => {
  it("registers itself with the registry", () => {
    const { provider, registerProvider } = setup(null);
    expect(registerProvider).toHaveBeenCalledWith(provider);
  });

  it("returns null for an unknown user", async () => {
    const { provider, findById } = setup(null);
    await expect(provider.check({ sub: USER_ID })).resolves.toBeNull();
    expect(findById).toHaveBeenCalledWith(USER_ID);
  });

  it("returns null without a subject, without a lookup", async () => {
    const { provider, findById } = setup({ emailVerifiedAt: null });
    await expect(provider.check({})).resolves.toBeNull();
    expect(findById).not.toHaveBeenCalled();
  });

  it("maps a verified email", async () => {
    const { provider } = setup({ emailVerifiedAt: new Date("2026-01-01T00:00:00Z") });
    await expect(provider.check({ sub: USER_ID })).resolves.toEqual({
      id: USER_ID,
      emailVerified: true,
    });
  });

  it("maps an unverified email", async () => {
    const { provider } = setup({ emailVerifiedAt: null });
    await expect(provider.check({ sub: USER_ID })).resolves.toEqual({
      id: USER_ID,
      emailVerified: false,
    });
  });
});
