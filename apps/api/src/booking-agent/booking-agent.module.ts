import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AuthModule } from "../auth/auth.module";
import { ApprovalsModule } from "../approvals/approvals.module";
import { AutomationModule } from "../automation/automation.module";
import { mockAdapters } from "../integrations/adapters/mock/mock-adapters";
import type { StoryboardAdapterRegistry } from "../integrations/adapters/adapter.types";
import { MOCK_ADAPTERS } from "../integrations/integrations.module";
import { QueueModule } from "../queue/queue.module";
import { AgentSendGate } from "./agent-send-gate";
import { BookingAgentController } from "./booking-agent.controller";
import { SendingHealthService } from "./sending-health.service";
import { BookingAgentScheduler } from "./booking-agent.scheduler";
import { BOOKING_AGENT_MOCK_GMAIL, BookingAgentService } from "./booking-agent.service";
import { MockVenueDiscoverySource, TicketmasterVenueDiscoverySource, VENUE_DISCOVERY_SOURCES } from "./venue-discovery-sources";

@Module({
  imports: [AuthModule, ApprovalsModule, QueueModule, AutomationModule],
  controllers: [BookingAgentController],
  providers: [
    BookingAgentService, BookingAgentScheduler, AgentSendGate, SendingHealthService,
    { provide: BOOKING_AGENT_MOCK_GMAIL, useValue: mockAdapters.gmail },
    {
      provide: VENUE_DISCOVERY_SOURCES,
      inject: [MOCK_ADAPTERS, ConfigService],
      useFactory: ({ ticketmaster }: StoryboardAdapterRegistry, config: ConfigService) => {
        if (ticketmaster.mode === "real") return [new TicketmasterVenueDiscoverySource(ticketmaster)];
        return config.get<string>("NODE_ENV") === "development" ? [new MockVenueDiscoverySource()] : [];
      }
    }
  ],
  exports: [AgentSendGate]
})
export class BookingAgentModule {}
