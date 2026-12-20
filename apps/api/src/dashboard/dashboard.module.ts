import { AutomationModule } from "../automation/automation.module";
import { HomeScorecardService } from "./home-scorecard.service";
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { OperationalIntelligenceModule } from "../operational-intelligence/operational-intelligence.module";
import { ManagerTodayModule } from "../manager-today/manager-today.module";
import { NetworkingModule } from "../networking/networking.module";
import { SetupModule } from "../setup/setup.module";
import { DashboardHomeService } from "./dashboard-home.service";
import { DashboardController } from "./dashboard.controller";

@Module({
  imports: [AutomationModule, AuthModule, OperationalIntelligenceModule, ManagerTodayModule, NetworkingModule, SetupModule],
  providers: [HomeScorecardService, DashboardHomeService],
  controllers: [DashboardController]
})
export class DashboardModule {}
