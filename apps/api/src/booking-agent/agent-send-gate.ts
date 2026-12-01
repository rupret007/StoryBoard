import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { evaluateOutboundDecision, type OutboundDecisionInput } from "@storyboard/shared";
import type { GmailAdapter, StoryboardAdapterRegistry } from "../integrations/adapters/adapter.types";
import { mockAdapters } from "../integrations/adapters/mock/mock-adapters";

@Injectable()
export class AgentSendGate {
  constructor(private readonly config: ConfigService) {}

  // Adapter selection alone grants no permission to send, including mock sends.
  gmail(registry: Pick<StoryboardAdapterRegistry, "gmail">, input: OutboundDecisionInput, mock?: GmailAdapter & { mode: "mock" }) {
    return this.config.get<boolean>("BOOKING_AGENT_REAL_SEND_ENABLED") === true &&
      evaluateOutboundDecision(input).action === "send" ? registry.gmail : mock ?? mockAdapters.gmail;
  }

  calendar(registry: Pick<StoryboardAdapterRegistry, "calendar">) {
    return registry.calendar.mode === "mock" ? registry.calendar : mockAdapters.calendar;
  }
}
