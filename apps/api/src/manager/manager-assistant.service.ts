import { BadRequestException, Injectable } from "@nestjs/common";
import {
  commandConfirmationCopy,
  commandNeedsConfirmation,
  presentCommandResult,
  type ManagerAssistantProposal,
  type ManagerAssistantRecord,
  type ManagerAssistantResponse
} from "@storyboard/shared";
import type { RequestOperator } from "../auth/request-operator";
import { CommandsService } from "../commands/commands.service";
import { AskStoryBoardService } from "./ask-storyboard.service";
import { classifyManagerAssistant } from "./manager-assistant-route";
import { managerQuestionContainsCredential } from "./manager-memory-capture";
import { ManagerService } from "./manager.service";

type ChatTurn = {
  conversationId: string;
  message: {
    content: string;
    evidenceLinks?: unknown;
    proposedActions?: unknown;
  };
};

@Injectable()
export class ManagerAssistantService {
  constructor(
    private readonly questions: AskStoryBoardService,
    private readonly commands: CommandsService,
    private readonly manager: ManagerService
  ) {}

  async reply(
    artistId: string,
    operator: RequestOperator,
    input: { message: string; conversationId?: string | null | undefined },
    isOwner: boolean
  ): Promise<ManagerAssistantResponse> {
    if (managerQuestionContainsCredential(input.message)) {
      throw new BadRequestException("Remove credentials from your question and ask again.");
    }
    const plan = classifyManagerAssistant(input.message);
    if (plan.route === "weekly_plan") {
      const weekly = await this.manager.weeklyPlan(artistId);
      return {
        answer: [weekly.headline, ...weekly.focusTasks.map((task) => `Do next: ${task.title}`)].join("\n"),
        mode: "deterministic",
        records: weekly.sections.flatMap((section) => section.items.map((item) => ({
          id: item.approvalId,
          label: `${section.label}: ${item.title}${item.ownerOnly && !isOwner ? " (owner approves)" : ""}`,
          href: `/approvals#approval-${encodeURIComponent(item.approvalId)}`
        }))),
        proposals: [],
        suggestGrokBot: false,
        grokKind: plan.grokKind,
        conversationId: null
      };
    }
    if (plan.route === "outside") {
      return {
        answer: "That needs a look outside this band's BandDuder records. Send it to Grok Bot, and an owner approves before anything leaves.",
        mode: "deterministic",
        records: [{ id: "grok-bot", label: "Grok Bot handoffs", href: "/grok-bot" }],
        proposals: [],
        suggestGrokBot: true,
        grokKind: plan.grokKind,
        conversationId: null
      };
    }
    if (plan.route === "ask") {
      const asked = await this.questions.ask(artistId, operator, input.message);
      return {
        ...(asked.bookingPlan ? { bookingPlan: { ...asked.bookingPlan, bandName: asked.bandName } } : {}),
        answer: asked.answer,
        mode: asked.mode,
        records: asked.citations,
        proposals: asked.proposal ? [mapAskProposal(asked.proposal)] : [],
        suggestGrokBot: plan.suggestGrokBot,
        grokKind: plan.grokKind,
        conversationId: null
      };
    }
    if (plan.route === "command" && plan.commandIntent) {
      if (commandNeedsConfirmation(plan.commandIntent)) {
        const copy = commandConfirmationCopy(plan.commandIntent);
        return {
          answer: copy.answer,
          mode: "deterministic",
          records: [],
          proposals: [{
            kind: "command",
            intent: plan.commandIntent,
            label: copy.label,
            ...(plan.commandPayload ? { payload: plan.commandPayload } : {})
          }],
          suggestGrokBot: plan.suggestGrokBot,
          grokKind: plan.grokKind,
          conversationId: null
        };
      }
      const executed = await this.commands.execute(
        artistId,
        {
          intent: plan.commandIntent,
          ...(plan.commandPayload ? { payload: plan.commandPayload } : {}),
          dryRun: true
        },
        operator.email,
        operator.id
      );
      const presented = presentCommandResult(executed);
      return {
        answer: presented.answer,
        mode: "command",
        records: presented.records,
        proposals: [],
        suggestGrokBot: plan.suggestGrokBot,
        grokKind: plan.grokKind,
        conversationId: null
      };
    }
    const chat = await this.manager.chat(
      artistId,
      { message: input.message, conversationId: input.conversationId ?? null },
      operator.email,
      operator.id,
      isOwner
    );
    return presentChat(chat, plan.suggestGrokBot, plan.grokKind);
  }
}

function mapAskProposal(proposal: { kind: "campaign_follow_up"; recipientId: string; label: string } | { kind: "quiet_venue_follow_up"; opportunityId: string; label: string }): ManagerAssistantProposal {
  return proposal.kind === "campaign_follow_up"
    ? { kind: "campaign_follow_up", recipientId: proposal.recipientId, label: proposal.label }
    : { kind: "quiet_venue_follow_up", opportunityId: proposal.opportunityId, label: proposal.label };
}

function presentChat(chat: ChatTurn, suggestGrokBot: boolean, grokKind: "research" | "other"): ManagerAssistantResponse {
  const records: ManagerAssistantRecord[] = [];
  if (Array.isArray(chat.message.evidenceLinks)) {
    for (const link of chat.message.evidenceLinks) {
      if (!link || typeof link !== "object") continue;
      const item = link as Record<string, unknown>;
      const href = typeof item["href"] === "string" ? item["href"] : "";
      const label = typeof item["label"] === "string" ? item["label"] : "";
      if (!href || !label) continue;
      records.push({ id: typeof item["id"] === "string" ? item["id"] : href, label, href });
    }
  }
  const proposals: ManagerAssistantProposal[] = [];
  if (Array.isArray(chat.message.proposedActions)) {
    for (const action of chat.message.proposedActions) {
      if (!action || typeof action !== "object") continue;
      const item = action as Record<string, unknown>;
      const recommendationId = typeof item["recommendationId"] === "string" ? item["recommendationId"] : "";
      if (!recommendationId) continue;
      const label = typeof item["nextAction"] === "string" && item["nextAction"].trim()
        ? item["nextAction"].trim()
        : "Confirm this step";
      proposals.push({ kind: "recommendation", recommendationId, label });
    }
  }
  return {
    answer: chat.message.content,
    mode: "chat",
    records,
    proposals,
    suggestGrokBot,
    grokKind,
    conversationId: chat.conversationId
  };
}
