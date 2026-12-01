import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { ApprovalsModule } from "../approvals/approvals.module";
import { mockAdapters } from "../integrations/adapters/mock/mock-adapters";
import { AgentSendGate } from "./agent-send-gate";
import { BookingAgentController } from "./booking-agent.controller";
import { BOOKING_AGENT_MOCK_GMAIL, BookingAgentService } from "./booking-agent.service";

@Module({
  imports: [AuthModule, ApprovalsModule],
  controllers: [BookingAgentController],
  providers: [BookingAgentService, AgentSendGate, { provide: BOOKING_AGENT_MOCK_GMAIL, useValue: mockAdapters.gmail }],
  exports: [AgentSendGate]
})
export class BookingAgentModule {}
