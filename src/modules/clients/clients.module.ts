import { Module } from "@nestjs/common";
import { ClientsRepository } from "./clients.repository.js";
import { ClientsService } from "./clients.service.js";

@Module({
  providers: [ClientsRepository, ClientsService],
  exports: [ClientsService],
})
export class ClientsModule {}
