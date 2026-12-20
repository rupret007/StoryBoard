import { Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { AuthModule } from "../auth/auth.module";
import { BookingModule } from "../booking/booking.module";
import { OperationsModule } from "../operations/operations.module";
import { OperationalIntelligenceModule } from "../operational-intelligence/operational-intelligence.module";
import { ManagerTodayController } from "./manager-today.controller";
import { ManagerDigestService } from "./manager-digest.service";
import { ManagerTodayFeedbackService } from "./manager-today-feedback.service";
import { ManagerTodayService } from "./manager-today.service";

@Module({
  imports: [AuthModule, ApprovalsModule, BookingModule, OperationalIntelligenceModule, OperationsModule],
  controllers: [ManagerTodayController],
  providers: [ManagerTodayService, ManagerTodayFeedbackService, ManagerDigestService],
  exports: [ManagerTodayService]
})
export class ManagerTodayModule {}
