import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AdminJobsController } from "./admin-jobs.controller";
import { WorkflowAutomationModule } from "../workflow-automation/workflow-automation.module";
import { StoryboardQueueService } from "./storyboard-queue.service";

@Module({
  imports: [AuthModule, WorkflowAutomationModule],
  controllers: [AdminJobsController],
  providers: [StoryboardQueueService],
  exports: [StoryboardQueueService]
})
export class QueueModule {}
