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

// Not res.clearCookie(): that sends only an Expires in 1970, and the TRD asks for Max-Age=0.
export const clearRefreshCookie = (res: NodeResponse, auth: RefreshCookieConfig): void => {
  res.cookie(auth.refreshCookieName, "", { ...attributes(auth), maxAge: 0 });
};
