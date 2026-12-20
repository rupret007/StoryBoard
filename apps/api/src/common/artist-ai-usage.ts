import { randomUUID } from "node:crypto";
import { ForbiddenException, ServiceUnavailableException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import { dailyQuotas, readGrant } from "../plan/entitlements";
import type { PrismaService } from "../prisma/prisma.service";
import { assertAiEnabled } from "./band-kill-switches";
import { appendUsage } from "./usage-event";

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
    await assertAiEnabled(prisma, artistId);
    const grant = await readGrant(prisma.client, artistId);
    const quotas = dailyQuotas(grant, config, artistId);
    const limit = feature === "manager" ? quotas.managerCalls : quotas.captionCalls;
    const tokens = feature === "manager" ? quotas.totalTokens : null;
    if (limit < calls || tokens === 0) throw new DailyAiLimitError(AI_LIMIT_REACHED);

    // The event and counter commit together. A denied reservation returns no
    // rows, so it cannot emit usage even under concurrent requests.
    const reservationId = randomUUID();
    const rows = await prisma.client.$queryRaw<Array<{ id: string; calls: number; occurredAt: Date }>>`
      WITH reserved AS (
        INSERT INTO "ArtistAiUsageDaily" AS usage ("id", "artistId", "day", "feature", "calls", "updatedAt")
        VALUES (${randomUUID()}, ${artistId}, (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date, ${feature}, ${calls}, CURRENT_TIMESTAMP)
        ON CONFLICT ("artistId", "day", "feature") DO UPDATE
        SET "calls" = usage."calls" + EXCLUDED."calls", "updatedAt" = CURRENT_TIMESTAMP
        WHERE usage."calls" <= ${limit - calls}
          AND (${tokens}::bigint IS NULL OR usage."inputTokens"::bigint + usage."outputTokens" < ${tokens})
        RETURNING "id", "calls"
      ), metered AS (
        INSERT INTO "UsageEvent" ("id", "artistId", "kind", "feature", "quantity", "idempotencyKey")
        SELECT ${reservationId}, ${artistId}, 'ai_calls', ${feature}, ${calls}, ${reservationId} FROM reserved
        RETURNING "occurredAt"
      )
      SELECT reserved.*, metered."occurredAt" FROM reserved CROSS JOIN metered
    `;
    if (Array.isArray(rows) && !rows.length) throw new DailyAiLimitError(AI_LIMIT_REACHED);
    const row = rows[0];
    if (!Array.isArray(rows) || rows.length !== 1 || !row?.id ||
        !Number.isInteger(row.calls) || row.calls < calls || row.calls > limit) {
      throw new Error("Invalid reservation");
    }

    return async (usage: Usage | undefined, turn: 1 | 2 = 1) => {
      if (!usage) return;
      try {
        if (turn > calls || ![usage.input_tokens, usage.output_tokens].every((n) => Number.isSafeInteger(n) && n >= 0)) {
          throw new Error("Invalid usage");
        }
        await prisma.client.$transaction(async (tx) => {
          const inserted = await appendUsage(tx, {
            artistId, feature, kind: "ai_tokens", quantity: usage.input_tokens + usage.output_tokens,
            idempotencyKey: `${reservationId}:${turn}`, occurredAt: row.occurredAt
          });
          if (!inserted) return;
          await tx.artistAiUsageDaily.update({
            where: { id: row.id, artistId, feature },
            data: {
              inputTokens: { increment: usage.input_tokens },
              outputTokens: { increment: usage.output_tokens }
            }
          });
        });
      } catch {
        throw new DailyAiLimitError(AI_LIMIT_UNAVAILABLE);
      }
    };
  } catch (error) {
    if (error instanceof DailyAiLimitError || error instanceof ForbiddenException) throw error;
    throw new DailyAiLimitError(AI_LIMIT_UNAVAILABLE);
  }
}
