import { Module } from "@nestjs/common";
import { ReferenceController } from "./reference.controller.js";

/** `GET /reference/countries` and `/reference/currencies`, api only. */
@Module({ controllers: [ReferenceController] })
export class ReferenceModule {}
