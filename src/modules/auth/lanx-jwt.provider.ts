import { Injectable } from "@nestjs/common";
import { AuthenticationRegistry, type JwtClaims, JwtBearerProvider } from "@nestjs/authentication";
import type { AuthenticatedUser } from "@/core/http/index.js";
import { UsersService } from "@/modules/users/users.service.js";


@Injectable()
export class LanxJwtProvider extends JwtBearerProvider<AuthenticatedUser> {
  constructor(
    private readonly usersService: UsersService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this);
  }

  protected async validate({ sub }: JwtClaims): Promise<AuthenticatedUser | null> {
    if (!sub) return null;
    const user = await this.usersService.findById(sub);
    if (!user) return null;
    return { id: user.id, emailVerified: user.emailVerifiedAt !== null };
  }
}
