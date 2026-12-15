import { Global, Module } from "@nestjs/common";
import { ActivityRepository } from "./activity.repository.js";
import { ActivityRecorder } from "./activity.service.js";

@Global()
@Module({
  providers: [ActivityRepository, ActivityRecorder],
  exports: [ActivityRecorder],
})
export class ActivityModule {}
