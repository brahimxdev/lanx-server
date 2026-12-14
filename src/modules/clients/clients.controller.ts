import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { Idempotent } from "@nestjs/idempotency";
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse } from "@nestjs/swagger";
import { CurrentOwner, uuid } from "@/core/http/index.js";
import { toClientListResponse, toClientResponse } from "./clients.mapper.js";
import {
  type ClientResponse,
  clientResponseSchema,
  type CreateClientRequest,
  createClientRequestSchema,
  type ListClientsQuery,
  type ListClientsResponse,
  listClientsQuerySchema,
  listClientsResponseSchema,
  type UpdateClientRequest,
  updateClientRequestSchema,
} from "./clients.schemas.js";
import { ClientsService } from "./clients.service.js";

@Controller("clients")
@ApiBearerAuth("access-token")
export class ClientsController {
  constructor(private readonly clientsService: ClientsService) {}

  @Post()
  @Idempotent()
  @ApiCreatedResponse({ standardSchema: clientResponseSchema })
  async createClient(
    @CurrentOwner() ownerId: string,
    @Body({ schema: createClientRequestSchema }) body: CreateClientRequest,
  ): Promise<ClientResponse> {
    const client = await this.clientsService.create(ownerId, body);
    return toClientResponse(client);
  }

  @Get()
  @ApiOkResponse({ standardSchema: listClientsResponseSchema })
  async listClients(
    @CurrentOwner() ownerId: string,
    @Query({ schema: listClientsQuerySchema }) query: ListClientsQuery,
  ): Promise<ListClientsResponse> {
    const page = await this.clientsService.list(ownerId, query);
    return toClientListResponse(page);
  }

  @Get(":id")
  @ApiOkResponse({ standardSchema: clientResponseSchema })
  async getClient(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) clientId: string,
  ): Promise<ClientResponse> {
    const client = await this.clientsService.getForOwner(ownerId, clientId);
    return toClientResponse(client);
  }

  @Patch(":id")
  @ApiOkResponse({ standardSchema: clientResponseSchema })
  async updateClient(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) clientId: string,
    @Body({ schema: updateClientRequestSchema }) body: UpdateClientRequest,
  ): Promise<ClientResponse> {
    const client = await this.clientsService.update(ownerId, clientId, body);
    return toClientResponse(client);
  }

  @Post(":id/archive")
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: clientResponseSchema })
  async archiveClient(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) clientId: string,
  ): Promise<ClientResponse> {
    const client = await this.clientsService.archive(ownerId, clientId);
    return toClientResponse(client);
  }

  @Post(":id/restore")
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: clientResponseSchema })
  async restoreClient(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) clientId: string,
  ): Promise<ClientResponse> {
    const client = await this.clientsService.restore(ownerId, clientId);
    return toClientResponse(client);
  }
}
