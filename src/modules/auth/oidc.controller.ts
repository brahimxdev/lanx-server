import { Controller, Get, Inject, Param, Query, Redirect, Res } from "@nestjs/common";
import { Authenticate, CurrentUser, Public } from "@nestjs/authentication";
import type { NodeResponse } from "@nestjs/platform-node";
import { ApiFoundResponse, ApiNotFoundResponse } from "@nestjs/swagger";
import { authConfig, type AuthConfig } from "@/config/index.js";
import type { AuthenticatedUser } from "@/core/http/index.js";
import {
  type OidcCompleteQuery,
  oidcCompleteQuerySchema,
  type OidcLoginQuery,
  oidcLoginQuerySchema,
} from "./auth.schemas.js";
import { LanxSessionProvider } from "./lanx-session.provider.js";
import { OidcSignInService } from "./oidc-sign-in.service.js";
import { setRefreshCookie } from "./refresh-cookie.js";

/**
 * Google and GitHub sign-in (TRD §6). A browser follows each route, so they answer with a `302`,
 * to the web app with an `error` when something fails; only `login` answers `404`, for a
 * provider that isn't configured.
 */
@Controller("auth/oidc")
export class OidcController {
  constructor(
    private readonly oidcSignIn: OidcSignInService,
    @Inject(authConfig.KEY) private readonly auth: AuthConfig,
  ) {}

  @Public()
  @Get(":provider/login")
  @Redirect()
  @ApiFoundResponse({ description: "To the provider's authorization page." })
  @ApiNotFoundResponse({ description: "The provider isn't configured." })
  login(
    @Param("provider") provider: string,
    @Query({ schema: oidcLoginQuerySchema }) { redirectTo }: OidcLoginQuery,
  ): Promise<{ url: string }> {
    return this.oidcSignIn.start(provider, redirectTo);
  }

  @Public()
  @Get(":provider/callback")
  @Redirect()
  @ApiFoundResponse({ description: "To the token exchange, or to the web app with an `error`." })
  callback(
    @Param("provider") provider: string,
    // Not validated here: providers add their own parameters, and `OidcService` checks them.
    @Query() query: Record<string, unknown>,
  ): Promise<{ url: string }> {
    return this.oidcSignIn.finish(provider, query);
  }

  /**
   * The session-to-token exchange (ADR-0015). Not `@Public()`: that would skip every provider.
   * `optional`, so a missing or stale session reaches the handler and redirects with an error.
   */
  @Authenticate({ providers: [LanxSessionProvider], optional: true })
  @Get("complete")
  @Redirect()
  @ApiFoundResponse({ description: "To the web app, with the refresh cookie set." })
  async complete(
    @CurrentUser() user: AuthenticatedUser | null,
    @Query({ schema: oidcCompleteQuerySchema }) { redirectTo }: OidcCompleteQuery,
    @Res({ passthrough: true }) res: NodeResponse,
  ): Promise<{ url: string }> {
    const { url, refreshToken } = await this.oidcSignIn.complete(user, redirectTo);
    if (refreshToken) setRefreshCookie(res, refreshToken, this.auth);
    return { url };
  }
}
