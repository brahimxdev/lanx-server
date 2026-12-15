import { Public } from "@nestjs/authentication";
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  Post,
} from "@nestjs/common";
import { ApiOkResponse } from "@nestjs/swagger";
import { minutes, normalizeIp, Throttle } from "@nestjs/throttler";
import { PublicTokenThrottle } from "@/core/http/index.js";
import { toPublicProposal } from "./proposals.mapper.js";
import {
  type AcceptProposalRequest,
  acceptProposalRequestSchema,
  type DeclineProposalRequest,
  declineProposalRequestSchema,
  type PublicProposalResponse,
  publicProposalResponseSchema,
} from "./proposals.schemas.js";
import { type ProposalContent, ProposalsService } from "./proposals.service.js";

const USER_AGENT_MAX_LENGTH = 512;

const toResponse = ({ proposal, lines, milestones }: ProposalContent): PublicProposalResponse =>
  toPublicProposal(proposal, lines, milestones);

@Controller("public/proposals")
@Public()
@Throttle({ default: { limit: 30, ttl: minutes(1) } })
export class PublicProposalsController {
  constructor(private readonly proposalsService: ProposalsService) {}

  @Get(":token")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ standardSchema: publicProposalResponseSchema })
  async viewProposal(@Param("token") token: string): Promise<PublicProposalResponse> {
    return toResponse(await this.proposalsService.viewPublic(token));
  }

  @Post(":token/accept")
  @PublicTokenThrottle()
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ standardSchema: publicProposalResponseSchema })
  async acceptProposal(
    @Param("token") token: string,
    @Body({ schema: acceptProposalRequestSchema }) body: AcceptProposalRequest,
    @Ip() ip: string | undefined,
    @Headers("user-agent") userAgent: string | undefined,
  ): Promise<PublicProposalResponse> {
    const content = await this.proposalsService.acceptPublic(token, body, {
      ip: ip ? normalizeIp(ip) || null : null,
      userAgent: userAgent ? userAgent.slice(0, USER_AGENT_MAX_LENGTH) : null,
    });
    return toResponse(content);
  }

  @Post(":token/decline")
  @PublicTokenThrottle()
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ standardSchema: publicProposalResponseSchema })
  async declineProposal(
    @Param("token") token: string,
    @Body({ schema: declineProposalRequestSchema }) body: DeclineProposalRequest,
  ): Promise<PublicProposalResponse> {
    return toResponse(await this.proposalsService.declinePublic(token, body));
  }
}
