import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AgentSendGate } from "./agent-send-gate";
import { BookingAgentController } from "./booking-agent.controller";
import { BookingAgentService } from "./booking-agent.service";

@Module({
  imports: [AuthModule],
  controllers: [BookingAgentController],
  providers: [BookingAgentService, AgentSendGate],
  exports: [AgentSendGate]
})
export class BookingAgentModule {}
