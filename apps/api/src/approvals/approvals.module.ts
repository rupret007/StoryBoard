import { OutreachGuardrailsModule } from "../outreach-guardrails/outreach-guardrails.module";
import { ApprovalDecisionService } from "./approval-decision.service";
import { ApprovalExecutionService } from "./approval-execution.service";
import { Module, forwardRef } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { QueueModule } from "../queue/queue.module";
import { SocialModule } from "../social/social.module";
import { ApprovalsController } from "./approvals.controller";
import { ApprovalsService } from "./approvals.service";
import { APPROVALS_SERVICE } from "./approvals.tokens";

@Module({
  imports: [OutreachGuardrailsModule, AuthModule, QueueModule, forwardRef(() => SocialModule)],
  controllers: [ApprovalsController],
  providers: [
    ApprovalsService,
    { provide: ApprovalDecisionService, inject: [ApprovalsService], useFactory: (service: ApprovalsService) => service.decisions },
    { provide: ApprovalExecutionService, inject: [ApprovalsService], useFactory: (service: ApprovalsService) => service.execution },
    { provide: APPROVALS_SERVICE, useExisting: ApprovalsService }
  ],
  exports: [ApprovalsService, ApprovalDecisionService, ApprovalExecutionService, APPROVALS_SERVICE]
})
export class ApprovalsModule {}
