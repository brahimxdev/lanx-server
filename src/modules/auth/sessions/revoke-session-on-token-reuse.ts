import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { AuthenticationEvents } from "@nestjs/authentication";
import type { Subscription } from "rxjs";
import { UserSessionsService } from "./user-sessions.service.js";

// The package revokes the reused family; this also ends its session and its live access tokens.
@Injectable()
export class RevokeSessionOnTokenReuse implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RevokeSessionOnTokenReuse.name);
  private subscription?: Subscription;

  constructor(
    private readonly events: AuthenticationEvents,
    private readonly sessions: UserSessionsService,
  ) {}

  onModuleInit(): void {
    this.subscription = this.events.events$.subscribe((event) => {
      if (event.type !== "refresh-token-reused") return;
      this.sessions.revokeFamily(event.tokenFamilyId, "token-reuse").catch((err: unknown) => {
        this.logger.error(
          `Ending the session of reused family ${event.tokenFamilyId} failed`,
          err instanceof Error ? err.stack : undefined,
        );
      });
    });
  }

  onModuleDestroy(): void {
    this.subscription?.unsubscribe();
  }
}
