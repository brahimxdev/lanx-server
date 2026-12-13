import type { NodeResponse } from "@nestjs/platform-node";
import type { AuthConfig } from "@/config/index.js";

type RefreshCookieConfig = Pick<
  AuthConfig,
  | "refreshCookieName"
  | "refreshCookiePath"
  | "refreshCookieMaxAgeMs"
  | "refreshCookieSecure"
  | "refreshCookieSameSite"
>;

/** Host-only (no `Domain`), scoped to the auth routes, never readable from script (TRD §6). */
const attributes = (auth: RefreshCookieConfig) => ({
  httpOnly: true,
  secure: auth.refreshCookieSecure,
  sameSite: auth.refreshCookieSameSite,
  path: auth.refreshCookiePath,
});

export const setRefreshCookie = (
  res: NodeResponse,
  token: string,
  auth: RefreshCookieConfig,
): void => {
  // `res.cookie()` takes milliseconds, as Express does.
  res.cookie(auth.refreshCookieName, token, {
    ...attributes(auth),
    maxAge: auth.refreshCookieMaxAgeMs,
  });
};

export const clearRefreshCookie = (res: NodeResponse, auth: RefreshCookieConfig): void => {
  res.clearCookie(auth.refreshCookieName, attributes(auth));
};
