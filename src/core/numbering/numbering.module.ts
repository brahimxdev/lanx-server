import { Global, Module } from "@nestjs/common";
import { DocumentNumbers } from "./numbering.service.js";

@Global()
@Module({
  providers: [DocumentNumbers],
  exports: [DocumentNumbers],
})
export class NumberingModule {}
