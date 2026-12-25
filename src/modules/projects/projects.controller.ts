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
  Query,
} from "@nestjs/common";
import { Idempotent } from "@nestjs/idempotency";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
} from "@nestjs/swagger";
import { CurrentOwner, uuid } from "@/core/http/index.js";
import {
  toActivityListResponse,
  toProjectListResponse,
  toProjectResponse,
} from "./projects.mapper.js";
import {
  type ActivityListResponse,
  type ActivityQuery,
  activityListResponseSchema,
  activityQuerySchema,
  type CreateProjectRequest,
  createProjectRequestSchema,
  type ListProjectsQuery,
  type ListProjectsResponse,
  listProjectsQuerySchema,
  listProjectsResponseSchema,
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

  @Get()
  @ApiOkResponse({ standardSchema: listProjectsResponseSchema })
  async listProjects(
    @CurrentOwner() ownerId: string,
    @Query({ schema: listProjectsQuerySchema }) query: ListProjectsQuery,
  ): Promise<ListProjectsResponse> {
    const page = await this.projectsService.list(ownerId, query);
    return toProjectListResponse(page);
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

  @Get(":id/activity")
  @ApiOkResponse({ standardSchema: activityListResponseSchema })
  async listProjectActivity(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) projectId: string,
    @Query({ schema: activityQuerySchema }) query: ActivityQuery,
  ): Promise<ActivityListResponse> {
    const page = await this.projectsService.activity(ownerId, projectId, query);
    return toActivityListResponse(page);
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

  @Post(":id/complete")
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: projectResponseSchema })
  async completeProject(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) projectId: string,
  ): Promise<ProjectResponse> {
    const detail = await this.projectsService.complete(ownerId, projectId);
    return toProjectResponse(detail);
  }

  @Post(":id/reopen")
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: projectResponseSchema })
  async reopenProject(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) projectId: string,
  ): Promise<ProjectResponse> {
    const detail = await this.projectsService.reopen(ownerId, projectId);
    return toProjectResponse(detail);
  }

  @Post(":id/archive")
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: projectResponseSchema })
  async archiveProject(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) projectId: string,
  ): Promise<ProjectResponse> {
    const detail = await this.projectsService.archive(ownerId, projectId);
    return toProjectResponse(detail);
  }

  @Post(":id/restore")
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: projectResponseSchema })
  async restoreProject(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) projectId: string,
  ): Promise<ProjectResponse> {
    const detail = await this.projectsService.restore(ownerId, projectId);
    return toProjectResponse(detail);
  }
}
