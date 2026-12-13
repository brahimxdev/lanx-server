import { toUserResponse } from "@/modules/users/users.mapper.js";
import type { TokenResponse } from "./auth.schemas.js";
import type { SignedIn } from "./auth.service.js";

/** The body of sign-in and refresh. The refresh token goes in the cookie, never the body. */
export const toTokenResponse = ({ tokens, user, avatarUrl }: SignedIn): TokenResponse => ({
  accessToken: tokens.accessToken,
  tokenType: "Bearer",
  expiresIn: tokens.expiresIn,
  user: toUserResponse(user, avatarUrl),
});
