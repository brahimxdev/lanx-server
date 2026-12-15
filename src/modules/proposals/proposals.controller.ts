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
import { toProposalResponse } from "./proposals.mapper.js";
import {
  type CreateProposalRequest,
  createProposalRequestSchema,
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
    return toProposalResponse({ ...detail, publicUrl: null });
  }

  @Get(":id")
  @ApiOkResponse({ standardSchema: proposalResponseSchema })
  async getProposal(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) proposalId: string,
  ): Promise<ProposalResponse> {
    const detail = await this.proposalsService.get(ownerId, proposalId);
    return toProposalResponse({ ...detail, publicUrl: null });
  }

  @Patch(":id")
  @ApiOkResponse({ standardSchema: proposalResponseSchema })
  async updateProposal(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) proposalId: string,
    @Body({ schema: updateProposalRequestSchema }) body: UpdateProposalRequest,
  ): Promise<ProposalResponse> {
    const detail = await this.proposalsService.update(ownerId, proposalId, body);
    return toProposalResponse({ ...detail, publicUrl: null });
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
