import { HttpException, Inject, Injectable, Logger } from "@nestjs/common";
import { OidcService, SignInService } from "@nestjs/authentication";
import { type AppConfig, appConfig, authConfig, type AuthConfig } from "@/config/index.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import type { AuthenticatedUser } from "@/core/http/index.js";
import { AuthErrors } from "./auth.errors.js";
import type { SignInContext } from "./sessions/sign-in-context.js";
import { UserSessionsService } from "./sessions/user-sessions.service.js";

const REDIRECT_ERRORS: ReadonlySet<string> = new Set([
  AuthErrors.AUTH_OIDC_EMAIL_UNVERIFIED.code,
  AuthErrors.AUTH_OIDC_ACCOUNT_NOT_LINKABLE.code,
]);

export interface OidcExchange {
  url: string;
  refreshToken?: string;
}

const statusOf = (err: unknown): number | undefined => {
  if (err instanceof AppException) return err.status;
  if (err instanceof HttpException) return err.getStatus();
  return undefined;
};

// A browser follows every step, so failures redirect with an error, never a problem+json body.
@Injectable()
export class OidcSignInService {
  private readonly logger = new Logger(OidcSignInService.name);
  readonly completePath: string;

  constructor(
    private readonly oidc: OidcService,
    private readonly signIn: SignInService,
    private readonly userSessions: UserSessionsService,
    @Inject(authConfig.KEY) private readonly auth: AuthConfig,
    @Inject(appConfig.KEY) app: AppConfig,
  ) {
    this.completePath = oidcCompletePath(app);
  }

  // redirectTo rides inside the exchange URL: passed bare it would replace redirectAfterLogin and skip the exchange.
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

  async complete(
    user: AuthenticatedUser | null,
    redirectTo: string | undefined,
    context: SignInContext,
  ): Promise<OidcExchange> {
    if (!user) {
      return { url: this.callbackUrl({ error: AuthErrors.AUTH_OIDC_FAILED.code.toLowerCase() }) };
    }
    const {
      tokens: { refreshToken },
    } = await this.userSessions.signIn(user.id, context, { method: "oidc" });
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

export const oidcCompletePath = (app: Pick<AppConfig, "apiVersion">): string =>
  `/api/${app.apiVersion}/auth/oidc/complete`;
