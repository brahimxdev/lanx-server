import type { NodeResponse } from "@nestjs/platform-node";
import { describe, expect, it, vi } from "vitest";
import type { AuthConfig } from "@/config/index.js";
import { clearRefreshCookie, setRefreshCookie } from "../refresh-cookie.js";

const config = (secure: boolean) =>
  ({
    refreshCookieName: "refreshToken",
    refreshCookiePath: "/api/v1/auth",
    refreshCookieMaxAgeMs: 2_592_000_000,
    refreshCookieSecure: secure,
    refreshCookieSameSite: "lax",
  }) as unknown as AuthConfig;

const recordingResponse = () => {
  const cookie = vi.fn();
  const clearCookie = vi.fn();
  return { res: { cookie, clearCookie } as unknown as NodeResponse, cookie, clearCookie };
};

describe("refresh cookie", () => {
  describe.each([
    { api: "http", secure: false },
    { api: "https", secure: true },
  ])("behind $api", ({ secure }) => {
    it("sets a host-only, HttpOnly, SameSite=Lax cookie scoped to the auth routes", () => {
      const { res, cookie } = recordingResponse();

      setRefreshCookie(res, "opaque-token", config(secure));

      expect(cookie).toHaveBeenCalledExactlyOnceWith("refreshToken", "opaque-token", {
        httpOnly: true,
        secure,
        sameSite: "lax",
        path: "/api/v1/auth",
        maxAge: 2_592_000_000,
      });
      expect(cookie.mock.calls[0]?.[2]).not.toHaveProperty("domain");
    });

    it("clears it with the same name and attributes, empty and Max-Age=0", () => {
      const { res, cookie, clearCookie } = recordingResponse();

      clearRefreshCookie(res, config(secure));

      expect(cookie).toHaveBeenCalledExactlyOnceWith("refreshToken", "", {
        httpOnly: true,
        secure,
        sameSite: "lax",
        path: "/api/v1/auth",
        maxAge: 0,
      });
      expect(clearCookie).not.toHaveBeenCalled();
    });
  });
});
