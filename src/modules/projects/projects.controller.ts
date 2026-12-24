import { Body, Controller, Get, Param, Post } from "@nestjs/common";
import { Idempotent } from "@nestjs/idempotency";
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse } from "@nestjs/swagger";
import { CurrentOwner, uuid } from "@/core/http/index.js";
import { toProjectResponse } from "./projects.mapper.js";
import {
  type CreateProjectRequest,
  createProjectRequestSchema,
  type ProjectResponse,
  projectResponseSchema,
} from "./projects.schemas.js";
import { ProjectsService } from "./projects.service.js";

@Controller("projects")
@ApiBearerAuth("access-token")
export class ProjectsController {
  constructor(private readonly projectsService: ProjectsService) {}

  @Post()
  @Idempotent()
  @ApiCreatedResponse({ standardSchema: projectResponseSchema })
  async createProject(
    @CurrentOwner() ownerId: string,
    @Body({ schema: createProjectRequestSchema }) body: CreateProjectRequest,
  ): Promise<ProjectResponse> {
    const detail = await this.projectsService.create(ownerId, body);
    return toProjectResponse(detail);
  }

  @Get(":id")
  @ApiOkResponse({ standardSchema: projectResponseSchema })
  async getProject(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) projectId: string,
  ): Promise<ProjectResponse> {
    const detail = await this.projectsService.get(ownerId, projectId);
    return toProjectResponse(detail);
  }
}
