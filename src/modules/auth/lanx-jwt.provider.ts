import { Injectable } from "@nestjs/common";
import { AuthenticationRegistry, type JwtClaims, JwtBearerProvider } from "@nestjs/authentication";
import type { AuthenticatedUser } from "@/core/http/index.js";
import { UsersService } from "@/modules/users/users.service.js";
import { AccessTokenRevocationList } from "./sessions/access-token-revocation-list.js";
import { SESSION_CLAIM } from "./sessions/user-sessions.service.js";

@Injectable()
export class LanxJwtProvider extends JwtBearerProvider<AuthenticatedUser> {
  constructor(
    private readonly usersService: UsersService,
    private readonly revocationList: AccessTokenRevocationList,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this);
  }

  protected async validate(claims: JwtClaims): Promise<AuthenticatedUser | null> {
    const { sub } = claims;
    const sessionId = claims[SESSION_CLAIM];
    if (!sub || typeof sessionId !== "string") return null;
    const [user, revoked] = await Promise.all([
      this.usersService.findById(sub),
      this.revocationList.isSessionRevoked(sessionId),
    ]);
    if (!user || revoked) return null;
    return { id: user.id, emailVerified: user.emailVerifiedAt !== null, sessionId };
  }
}
