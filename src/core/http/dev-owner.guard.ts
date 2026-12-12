import { type CanActivate, type ExecutionContext, Logger } from "@nestjs/common";
import { z } from "zod";
import type { AuthenticatedUser } from "./current-owner.js";

export const DEV_OWNER_HEADER = "x-dev-owner-id";

const uuidSchema = z.uuid();

interface DevRequest {
  headers: Record<string, string | string[] | undefined>;
  user?: AuthenticatedUser;
}

/**
 * TEMPORARY, development only: takes the owner from `X-Dev-Owner-Id` so routes can be tried
 * from an API client before the auth module exists. Inert in every other environment.
 * Delete it once the auth guard populates `request.user`.
 */
export class DevOwnerGuard implements CanActivate {
  private readonly logger = new Logger(DevOwnerGuard.name);

  constructor(private readonly enabled: boolean) {
    if (enabled) this.logger.warn(`Dev auth is on: ${DEV_OWNER_HEADER} sets the request owner`);
  }

  canActivate(context: ExecutionContext): boolean {
    if (!this.enabled) return true;

    const req = context.switchToHttp().getRequest<DevRequest>();
    const ownerId = req.headers[DEV_OWNER_HEADER];
    if (!req.user && typeof ownerId === "string" && uuidSchema.safeParse(ownerId).success) {
      req.user = { id: ownerId };
    }
    return true;
  }
}
