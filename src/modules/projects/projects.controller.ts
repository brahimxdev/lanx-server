import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
} from "@nestjs/common";
import { Idempotent } from "@nestjs/idempotency";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
} from "@nestjs/swagger";
import { CurrentOwner, uuid } from "@/core/http/index.js";
import { toProjectResponse } from "./projects.mapper.js";
import {
  type CreateProjectRequest,
  createProjectRequestSchema,
  type ProjectResponse,
  projectResponseSchema,
  type UpdateProjectRequest,
  updateProjectRequestSchema,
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

  @Patch(":id")
  @ApiOkResponse({ standardSchema: projectResponseSchema })
  async updateProject(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) projectId: string,
    @Body({ schema: updateProjectRequestSchema }) body: UpdateProjectRequest,
  ): Promise<ProjectResponse> {
    const detail = await this.projectsService.update(ownerId, projectId, body);
    return toProjectResponse(detail);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async deleteProject(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) projectId: string,
  ): Promise<void> {
    await this.projectsService.delete(ownerId, projectId);
  }
}
