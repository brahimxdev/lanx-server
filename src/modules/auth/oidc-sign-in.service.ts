import { HttpException, Inject, Injectable, Logger } from "@nestjs/common";
import { OidcService, SignInService, TokenService } from "@nestjs/authentication";
import { type AppConfig, appConfig, authConfig, type AuthConfig } from "@/config/index.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import type { AuthenticatedUser } from "@/core/http/index.js";
import { AuthErrors } from "./auth.errors.js";

/** The codes the web app can receive as `error` on its callback page (TRD §6). */
const REDIRECT_ERRORS: ReadonlySet<string> = new Set([
  AuthErrors.AUTH_OIDC_EMAIL_UNVERIFIED.code,
  AuthErrors.AUTH_OIDC_ACCOUNT_NOT_LINKABLE.code,
]);

export interface OidcExchange {
  /** Where to send the browser. */
  url: string;
  /** Set as the refresh cookie when present. */
  refreshToken?: string;
}

const statusOf = (err: unknown): number | undefined => {
  if (err instanceof AppException) return err.status;
  if (err instanceof HttpException) return err.getStatus();
  return undefined;
};

/**
 * Google and GitHub sign-in around the package's `OidcService` (TRD §5.2, ADR-0015). A browser
 * follows every step, so failures become a redirect to the web app's callback page with an
 * `error`, never a problem+json body; only an unknown provider on `login` answers `404`.
 */
@Injectable()
export class OidcSignInService {
  private readonly logger = new Logger(OidcSignInService.name);
  /** `redirectAfterLogin`: the exchange route, as the browser sees it. */
  readonly completePath: string;

  constructor(
    private readonly oidc: OidcService,
    private readonly signIn: SignInService,
    private readonly tokens: TokenService,
    @Inject(authConfig.KEY) private readonly auth: AuthConfig,
    @Inject(appConfig.KEY) app: AppConfig,
  ) {
    this.completePath = oidcCompletePath(app);
  }

  /**
   * The provider's authorization URL; sets the transaction cookie. `redirectTo` rides inside the
   * exchange route's own URL: a login's `redirectTo` replaces `redirectAfterLogin` in `finish()`,
   * so passing it bare would skip the exchange.
   */
  async start(provider: string, redirectTo: string | undefined): Promise<{ url: string }> {
    if (!Object.hasOwn(this.auth.oidc, provider)) {
      throw new AppException(PlatformErrors.NOT_FOUND, { detail: "Unknown sign-in provider." });
    }
    const landing = redirectTo
      ? `${this.completePath}?redirectTo=${encodeURIComponent(redirectTo)}`
      : undefined;
    const { url } = await this.oidc.start(provider, { redirectTo: landing });
    return { url };
  }

  /**
   * Finishes the login (state, PKCE, nonce, ID token, our resolver) and signs the browser in
   * with a session, then sends it to the exchange. Any failure: to the web app with an `error`.
   */
  async finish(provider: string, query: Record<string, unknown>): Promise<{ url: string }> {
    try {
      const { url } = await this.oidc.finish(provider, query);
      return { url };
    } catch (err) {
      const code =
        err instanceof AppException && REDIRECT_ERRORS.has(err.code)
          ? err.code
          : AuthErrors.AUTH_OIDC_FAILED.code;
      // The message only: the query holds the authorization code.
      const message = err instanceof Error ? err.message : String(err);
      const line = `OIDC callback for ${provider} failed (${statusOf(err) ?? "error"}): ${message}`;
      if (code === AuthErrors.AUTH_OIDC_FAILED.code) {
        this.logger.warn(
          line,
          err instanceof Error && statusOf(err) === undefined ? err.stack : undefined,
        );
      } else {
        this.logger.log(line);
      }
      return { url: this.callbackUrl({ error: code.toLowerCase() }) };
    }
  }

  /**
   * Turns the hand-over session into our tokens: issues them, ends the session, and sends the
   * browser to the web app, which calls refresh. Without a session: to the web app with an error.
   */
  async complete(
    user: AuthenticatedUser | null,
    redirectTo: string | undefined,
  ): Promise<OidcExchange> {
    if (!user) {
      return { url: this.callbackUrl({ error: AuthErrors.AUTH_OIDC_FAILED.code.toLowerCase() }) };
    }
    const { refreshToken } = await this.tokens.issue(user.id, { method: "oidc" });
    await this.signIn.signOut();
    return {
      url: this.callbackUrl(redirectTo ? { redirectTo } : {}),
      ...(refreshToken && { refreshToken }),
    };
  }

  private callbackUrl(params: Record<string, string>): string {
    const url = new URL(this.auth.frontEndUrls.authCallback);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url.toString();
  }
}

/** `GET /api/v1/auth/oidc/complete`, the path the package redirects to after a sign-in. */
export const oidcCompletePath = (app: Pick<AppConfig, "apiVersion">): string =>
  `/api/${app.apiVersion}/auth/oidc/complete`;
