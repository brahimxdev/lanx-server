import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { AuthenticationEvents } from "@nestjs/authentication";
import type { Subscription } from "rxjs";

// Ids only, never a token.
@Injectable()
export class AuthEventsLogger implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuthEventsLogger.name);
  private subscription?: Subscription;

  constructor(private readonly events: AuthenticationEvents) {}

  onModuleInit(): void {
    this.subscription = this.events.events$.subscribe((event) => {
      if (event.type !== "refresh-token-reused") return;
      this.logger.warn(
        `Refresh token reused: family ${event.tokenFamilyId} of user ${event.userId} revoked`,
      );
    });
  }

  onModuleDestroy(): void {
    this.subscription?.unsubscribe();
  }
}
