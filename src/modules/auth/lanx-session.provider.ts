import { type ExecutionContext, Injectable } from "@nestjs/common";
import {
  type AuthenticationResult,
  AuthenticationRegistry,
  SessionCookieProvider,
  type SessionRecord,
} from "@nestjs/authentication";
import type { AuthenticatedUser } from "@/core/http/index.js";
import { Clock } from "@/core/time/index.js";
import { UsersService } from "@/modules/users/users.service.js";

/** Sessions only carry the OIDC hand-over (ADR-0015): older ones are refused, whatever the store says. */
export const SESSION_MAX_AGE_MS = 10 * 60 * 1000;

/** The only route a session authenticates: the token exchange (TRD §6). */
const EXCHANGE_PATH_SUFFIX = "/auth/oidc/complete";

/** After `LanxJwtProvider` (order 0): a bearer token wins. */
const ORDER = 1;

const pathOf = (url: string | undefined): string => (url ?? "").split("?")[0] ?? "";

/**
 * The package's session cookie, for `GET /auth/oidc/complete` only. The guard tries every
 * registered provider on routes that don't restrict them, so this one answers "no credentials"
 * anywhere else: a session never stands in for a bearer token on an owner route.
 */
@Injectable()
export class LanxSessionProvider extends SessionCookieProvider<AuthenticatedUser> {
  constructor(
    private readonly usersService: UsersService,
    private readonly clock: Clock,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this, { order: ORDER });
  }

  override async authenticate(
    context: ExecutionContext,
  ): Promise<AuthenticationResult<AuthenticatedUser, SessionRecord> | null> {
    if (context.getType() !== "http") return null;
    const { url } = context.switchToHttp().getRequest<{ url?: string }>();
    if (!pathOf(url).endsWith(EXCHANGE_PATH_SUFFIX)) return null;
    return super.authenticate(context);
  }

  protected async validate(session: SessionRecord): Promise<AuthenticatedUser | null> {
    const age = this.clock.now().getTime() - session.createdAt.getTime();
    if (age > SESSION_MAX_AGE_MS) return null;
    const user = await this.usersService.findById(session.userId);
    if (!user) return null;
    return { id: user.id, emailVerified: user.emailVerifiedAt !== null };
  }
}
