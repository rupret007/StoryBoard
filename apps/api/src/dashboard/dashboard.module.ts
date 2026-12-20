import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { OperationalIntelligenceModule } from "../operational-intelligence/operational-intelligence.module";
import { ManagerTodayModule } from "../manager-today/manager-today.module";
import { NetworkingModule } from "../networking/networking.module";
import { SetupModule } from "../setup/setup.module";
import { DashboardHomeService } from "./dashboard-home.service";
import { DashboardController } from "./dashboard.controller";

@Module({
  imports: [AuthModule, OperationalIntelligenceModule, ManagerTodayModule, NetworkingModule, SetupModule],
  providers: [DashboardHomeService],
  controllers: [DashboardController]
})
export class DashboardModule {}
