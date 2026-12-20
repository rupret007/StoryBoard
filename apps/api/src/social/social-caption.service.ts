import { DailyAiLimitError } from "../common/artist-ai-usage";
import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import OpenAI from "openai";
import {
  SOCIAL_CAPTION_LLM_NOTICE_FAILED,
  SOCIAL_CAPTION_LLM_NOTICE_NO_KEY,
  assertSafeSocialCaptionInput,
  completeSocialCaptionDrafts,
  socialCaptionLlmInput,
  socialCaptionLlmInstructions,
  socialCaptionLlmJsonSchema,
  type DraftCaptionsInput,
  type SocialCaptionDraftResult
} from "@storyboard/shared";
import { configuredManagerModel, openAiSdkOptions } from "../integrations/openai-sdk";
import { SocialCaptionBudgetService } from "./social-caption-budget.service";

export type SocialCaptionResponsesClient = {
  responses: {
    create(body: {
      model: string;
      store: boolean;
      max_output_tokens: number;
      instructions: string;
      input: string;
      text: {
        format: {
          type: "json_schema";
          name: string;
          strict: boolean;
          schema: Record<string, unknown>;
        };
      };
    }): Promise<{ output_text: string; status?: string; usage?: { input_tokens: number; output_tokens: number } }>;
  };
};

export function socialCaptionLlmReady(env: {
  OPENAI_ENABLED?: boolean | undefined;
  OPENAI_API_KEY?: string | undefined;
  LLM_API_KEY?: string | undefined;
}): boolean {
  const key = env.LLM_API_KEY?.trim() || env.OPENAI_API_KEY?.trim();
  return Boolean(env.OPENAI_ENABLED && key && key !== "replace-me");
}

@Injectable()
export class SocialCaptionService {
  constructor(
    private readonly config: ConfigService,
    private readonly budget: SocialCaptionBudgetService
  ) {}

  draftingStatus() {
    if (this.llmReady()) {
      return {
        llmReady: true,
        notice: "The manager LLM will write caption variants from confirmed facts."
      };
    }
    return {
      llmReady: false,
      notice: SOCIAL_CAPTION_LLM_NOTICE_NO_KEY
    };
  }

  llmReady(): boolean {
    return socialCaptionLlmReady({
      OPENAI_ENABLED: this.config.get<boolean>("OPENAI_ENABLED"),
      OPENAI_API_KEY: this.config.get<string>("OPENAI_API_KEY"),
      LLM_API_KEY: this.config.get<string>("LLM_API_KEY")
    });
  }

  async draft(
    { artistId, ...input }: DraftCaptionsInput & { artistId: string },
    client?: SocialCaptionResponsesClient
  ): Promise<SocialCaptionDraftResult> {
    try {
      assertSafeSocialCaptionInput(input);
      const canCall = Boolean(client) || this.llmReady();
      if (!canCall) {
        return completeSocialCaptionDrafts(input);
      }
      // Reserve before constructing/calling the provider. Failed calls still
      // consume their slot; missing or unavailable storage never permits a call.
      const record = await this.budget.reserve(artistId);
      const llm = client ?? new OpenAI(openAiSdkOptions(this.config, { timeout: 30_000, maxRetries: 0 }));
      const response = await llm.responses.create({
        model: configuredManagerModel(this.config),
        store: false,
        max_output_tokens: 2000,
        instructions: socialCaptionLlmInstructions(input.voice),
        input: JSON.stringify(socialCaptionLlmInput(input)),
        text: {
          format: {
            type: "json_schema",
            name: "social_captions",
            strict: true,
            schema: socialCaptionLlmJsonSchema()
          }
        }
      });
      if (response.usage) await record(response.usage);
      if (response.status && response.status !== "completed") {
        throw new Error("Caption generation did not complete.");
      }
      return completeSocialCaptionDrafts(input, JSON.parse(response.output_text));
    } catch (error) {
      if (error instanceof DailyAiLimitError) throw error;
      // Never turn a configured provider failure into a successful draft or expose
      // provider errors, which may contain request details or credentials.
      throw new ServiceUnavailableException(SOCIAL_CAPTION_LLM_NOTICE_FAILED);
    }
  }
}
