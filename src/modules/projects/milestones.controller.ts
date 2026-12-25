import { Controller, HttpCode, HttpStatus, Param, Post } from "@nestjs/common";
import { Idempotent } from "@nestjs/idempotency";
import { ApiBearerAuth, ApiOkResponse } from "@nestjs/swagger";
import { CurrentOwner, uuid } from "@/core/http/index.js";
import { toMilestoneResponse } from "./projects.mapper.js";
import { type MilestoneResponse, milestoneResponseSchema } from "./projects.schemas.js";
import { ProjectsService } from "./projects.service.js";

@Controller("milestones")
@ApiBearerAuth("access-token")
export class MilestonesController {
  constructor(private readonly projectsService: ProjectsService) {}

  @Post(":id/complete")
  @Idempotent({ required: true })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: milestoneResponseSchema })
  async completeMilestone(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) milestoneId: string,
  ): Promise<MilestoneResponse> {
    const milestone = await this.projectsService.completeMilestone(ownerId, milestoneId);
    return toMilestoneResponse(milestone);
  }

  @Post(":id/reopen")
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: milestoneResponseSchema })
  async reopenMilestone(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) milestoneId: string,
  ): Promise<MilestoneResponse> {
    const milestone = await this.projectsService.reopenMilestone(ownerId, milestoneId);
    return toMilestoneResponse(milestone);
  }
}
