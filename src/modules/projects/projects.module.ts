import { Module } from "@nestjs/common";
import { ClientsModule } from "@/modules/clients/clients.module.js";
import { ContractsModule } from "@/modules/contracts/contracts.module.js";
import { MilestonesController } from "./milestones.controller.js";
import { ProjectsController } from "./projects.controller.js";
import { ProjectsRepository } from "./projects.repository.js";
import { ProjectsService } from "./projects.service.js";

@Module({
  imports: [ClientsModule, ContractsModule],
  controllers: [ProjectsController, MilestonesController],
  providers: [ProjectsRepository, ProjectsService],
  exports: [ProjectsService],
})
export class ProjectsModule {}
