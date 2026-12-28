import { Module } from "@nestjs/common";
import { ClientsModule } from "@/modules/clients/clients.module.js";
import { FilesModule } from "@/modules/files/files.module.js";
import { ProjectsModule } from "@/modules/projects/projects.module.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { InvoicesController } from "./invoices.controller.js";
import { PublicInvoicesController } from "./invoices.public.controller.js";
import { InvoicesRepository } from "./invoices.repository.js";
import { InvoicesService } from "./invoices.service.js";

@Module({
  imports: [ClientsModule, UsersModule, ProjectsModule, FilesModule],
  controllers: [InvoicesController, PublicInvoicesController],
  providers: [InvoicesRepository, InvoicesService],
  exports: [InvoicesService],
})
export class InvoicesModule {}
