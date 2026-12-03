import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { BookingModule } from "../booking/booking.module";
import { OperationalIntelligenceModule } from "../operational-intelligence/operational-intelligence.module";
import { ManagerTodayController } from "./manager-today.controller";
import { ManagerTodayService } from "./manager-today.service";

@Module({
  imports: [AuthModule, BookingModule, OperationalIntelligenceModule],
  controllers: [ManagerTodayController],
  providers: [ManagerTodayService]
})
export class ManagerTodayModule {}
