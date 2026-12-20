import { randomUUID } from "node:crypto";
import { ServiceUnavailableException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import {
  bandQuotaOverridesSchema, managerDailyCallLimitSchema, managerDailyTokenLimitSchema,
  socialCaptionDailyCallLimitSchema
} from "../config/env.validation";
import type { PrismaService } from "../prisma/prisma.service";

export const AI_LIMIT_REACHED = "Daily limit reached for this band. Try again after midnight UTC. No draft was created.";
export const AI_LIMIT_UNAVAILABLE = "This band's daily AI limit could not be verified. No draft was created.";
export class DailyAiLimitError extends ServiceUnavailableException {}

type Usage = { input_tokens: number; output_tokens: number };

/**
 * Reserve the whole operation before creating an SDK client. The database clock
 * and conditional upsert serialize the final slots across API processes. Keep
 * the returned row ID so a response after midnight credits the original day.
 */
export async function reserveAiUsage(
  prisma: PrismaService,
  config: ConfigService,
  artistId: string,
  feature: "manager" | "social_caption",
  calls: 1 | 2 = 1
) {
  try {
    if (!artistId) throw new Error("Missing artist");
    const override = bandQuotaOverridesSchema.parse(config.get("AI_QUOTA_OVERRIDES"))[artistId];
    const limit = feature === "manager"
      ? override?.managerCalls ?? managerDailyCallLimitSchema.parse(config.get("MANAGER_DAILY_CALL_LIMIT"))
      : override?.captionCalls ?? socialCaptionDailyCallLimitSchema.parse(config.get("SOCIAL_CAPTION_DAILY_CALL_LIMIT"));
    const tokens = feature === "manager"
      ? override?.managerTokens ?? managerDailyTokenLimitSchema.parse(config.get("MANAGER_DAILY_TOKEN_LIMIT"))
      : null;
    if (limit < calls || tokens === 0) throw new DailyAiLimitError(AI_LIMIT_REACHED);

    const rows = await prisma.client.$queryRaw<Array<{ id: string; calls: number }>>`
      INSERT INTO "ArtistAiUsageDaily" AS usage ("id", "artistId", "day", "feature", "calls", "updatedAt")
      VALUES (${randomUUID()}, ${artistId}, (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date, ${feature}, ${calls}, CURRENT_TIMESTAMP)
      ON CONFLICT ("artistId", "day", "feature") DO UPDATE
      SET "calls" = usage."calls" + EXCLUDED."calls", "updatedAt" = CURRENT_TIMESTAMP
      WHERE usage."calls" <= ${limit - calls}
        AND (${tokens}::bigint IS NULL OR usage."inputTokens"::bigint + usage."outputTokens" < ${tokens})
      RETURNING "id", "calls"
    `;
    if (Array.isArray(rows) && !rows.length) throw new DailyAiLimitError(AI_LIMIT_REACHED);
    const row = rows[0];
    if (!Array.isArray(rows) || rows.length !== 1 || !row?.id ||
        !Number.isInteger(row.calls) || row.calls < calls || row.calls > limit) {
      throw new Error("Invalid reservation");
    }

    return async (usage: Usage | undefined) => {
      if (!usage) return;
      try {
        await prisma.client.artistAiUsageDaily.update({
          where: { id: row.id, artistId, feature },
          data: {
            inputTokens: { increment: usage.input_tokens },
            outputTokens: { increment: usage.output_tokens }
          }
        });
      } catch {
        throw new DailyAiLimitError(AI_LIMIT_UNAVAILABLE);
      }
    };
  } catch (error) {
    if (error instanceof DailyAiLimitError) throw error;
    throw new DailyAiLimitError(AI_LIMIT_UNAVAILABLE);
  }
}
