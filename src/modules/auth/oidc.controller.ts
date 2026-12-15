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
import {
  CurrentSignInContext,
  type SignInContext,
  setDeviceCookie,
} from "./sessions/sign-in-context.js";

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

  // Not @Public() (that skips every provider); optional, so a stale session reaches the handler and redirects.
  @Authenticate({ providers: [LanxSessionProvider], optional: true })
  @Get("complete")
  @Redirect()
  @ApiFoundResponse({ description: "To the web app, with the refresh cookie set." })
  async complete(
    @CurrentUser() user: AuthenticatedUser | null,
    @Query({ schema: oidcCompleteQuerySchema }) { redirectTo }: OidcCompleteQuery,
    @CurrentSignInContext() context: SignInContext,
    @Res({ passthrough: true }) res: NodeResponse,
  ): Promise<{ url: string }> {
    const { url, refreshToken } = await this.oidcSignIn.complete(user, redirectTo, context);
    if (refreshToken) {
      setDeviceCookie(res, context.device, this.auth);
      setRefreshCookie(res, refreshToken, this.auth);
    }
    return { url };
  }
}
