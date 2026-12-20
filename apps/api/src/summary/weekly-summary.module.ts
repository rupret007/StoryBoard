import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { MonthlySummaryController } from "./monthly-summary.controller";
import { MonthlySummaryService } from "./monthly-summary.service";
import { WeeklySummaryController } from "./weekly-summary.controller";
import { WeeklySummaryService } from "./weekly-summary.service";

@Module({
  imports: [AuthModule],
  controllers: [WeeklySummaryController, MonthlySummaryController],
  providers: [WeeklySummaryService, MonthlySummaryService]
})
export class WeeklySummaryModule {}
