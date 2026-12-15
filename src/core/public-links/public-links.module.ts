import { Global, Module } from "@nestjs/common";
import { PublicLinksService } from "./public-links.service.js";

@Global()
@Module({
  providers: [PublicLinksService],
  exports: [PublicLinksService],
})
export class PublicLinksModule {}
