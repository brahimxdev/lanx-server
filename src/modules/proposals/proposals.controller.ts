import { Authenticate } from "@nestjs/authentication";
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
  toProposalListResponse,
  toProposalResponse,
} from "./proposals.mapper.js";
import {
  type ActivityListResponse,
  type ActivityQuery,
  activityListResponseSchema,
  activityQuerySchema,
  type CreateProposalRequest,
  createProposalRequestSchema,
  type ListProposalsQuery,
  type ListProposalsResponse,
  listProposalsQuerySchema,
  listProposalsResponseSchema,
  type ProposalResponse,
  proposalResponseSchema,
  type UpdateProposalRequest,
  updateProposalRequestSchema,
} from "./proposals.schemas.js";
import { ProposalsService } from "./proposals.service.js";

@Controller("proposals")
@ApiBearerAuth("access-token")
export class ProposalsController {
  constructor(private readonly proposalsService: ProposalsService) {}

  @Post()
  @Idempotent()
  @ApiCreatedResponse({ standardSchema: proposalResponseSchema })
  async createProposal(
    @CurrentOwner() ownerId: string,
    @Body({ schema: createProposalRequestSchema }) body: CreateProposalRequest,
  ): Promise<ProposalResponse> {
    const detail = await this.proposalsService.create(ownerId, body);
    return toProposalResponse(detail);
  }

  @Get()
  @ApiOkResponse({ standardSchema: listProposalsResponseSchema })
  async listProposals(
    @CurrentOwner() ownerId: string,
    @Query({ schema: listProposalsQuerySchema }) query: ListProposalsQuery,
  ): Promise<ListProposalsResponse> {
    const page = await this.proposalsService.list(ownerId, query);
    return toProposalListResponse(page);
  }

  @Get(":id")
  @ApiOkResponse({ standardSchema: proposalResponseSchema })
  async getProposal(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) proposalId: string,
  ): Promise<ProposalResponse> {
    const detail = await this.proposalsService.get(ownerId, proposalId);
    return toProposalResponse(detail);
  }

  @Patch(":id")
  @ApiOkResponse({ standardSchema: proposalResponseSchema })
  async updateProposal(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) proposalId: string,
    @Body({ schema: updateProposalRequestSchema }) body: UpdateProposalRequest,
  ): Promise<ProposalResponse> {
    const detail = await this.proposalsService.update(ownerId, proposalId, body);
    return toProposalResponse(detail);
  }

  @Post(":id/send")
  @Authenticate({ verifiedEmail: true })
  @Idempotent({ required: true })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: proposalResponseSchema })
  async sendProposal(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) proposalId: string,
  ): Promise<ProposalResponse> {
    const detail = await this.proposalsService.send(ownerId, proposalId);
    return toProposalResponse(detail);
  }

  @Post(":id/revise")
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: proposalResponseSchema })
  async reviseProposal(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) proposalId: string,
  ): Promise<ProposalResponse> {
    const detail = await this.proposalsService.revise(ownerId, proposalId);
    return toProposalResponse(detail);
  }

  @Get(":id/activity")
  @ApiOkResponse({ standardSchema: activityListResponseSchema })
  async listProposalActivity(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) proposalId: string,
    @Query({ schema: activityQuerySchema }) query: ActivityQuery,
  ): Promise<ActivityListResponse> {
    const page = await this.proposalsService.activity(ownerId, proposalId, query);
    return toActivityListResponse(page);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async deleteProposal(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) proposalId: string,
  ): Promise<void> {
    await this.proposalsService.delete(ownerId, proposalId);
  }
}
