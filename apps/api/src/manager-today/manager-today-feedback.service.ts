import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import { todayCanMute, todayKeyKind, type TodayFeedbackInput } from "@storyboard/shared";
import { TodayFeedbackState } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";
import { ManagerTodayService } from "./manager-today.service";

type Actor = { actorLabel: string; actorOperatorId: string };
const DAY_MS = 86_400_000;
const STATE = { done: TodayFeedbackState.done, snooze: TodayFeedbackState.snoozed, never: TodayFeedbackState.never } as const;

/** Done / snooze / never-suggest on Today items. Changes what Today shows; never touches the work itself. */
@Injectable()
export class ManagerTodayFeedbackService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly today: ManagerTodayService) {}

  async record(artistId: string, input: TodayFeedbackInput, actor: Actor, now = new Date()) {
    const kind = todayKeyKind(input.key);
    if (!kind) throw new BadRequestException("That is not a Today item.");
    if (input.action === "never" && !todayCanMute(kind)) {
      throw new BadRequestException("Failed sends and replies always show on Today. Snooze it instead.");
    }
    const candidate = (await this.today.candidates(artistId, now, actor.actorOperatorId)).find((item) => item.key === input.key);
    if (!candidate) throw new ConflictException("That item is no longer on Today. Refresh Today.");
    const state = STATE[input.action];
    const hideUntil = input.action === "never" ? null
      : new Date(now.getTime() + (input.action === "done" ? 7 : input.days ?? 1) * DAY_MS);
    const data = { state, title: candidate.title.slice(0, 300), hideUntil, createdBy: actor.actorOperatorId };
    await this.prisma.client.managerTodayFeedback.upsert({
      where: { artistId_itemKey: { artistId, itemKey: input.key } },
      create: { artistId, itemKey: input.key, ...data },
      update: data
    });
    await this.audit.log({
      artistId, aggregateType: "ManagerToday", aggregateId: artistId, action: "manager_today.feedback",
      actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
      metadata: { key: input.key, state, hideUntil: hideUntil?.toISOString() ?? null }
    });
    return this.today.today(artistId, now, actor.actorOperatorId);
  }

  async undo(artistId: string, key: string, actor: Actor, now = new Date()) {
    const removed = await this.prisma.client.managerTodayFeedback.deleteMany({ where: { artistId, itemKey: key } });
    if (removed.count) {
      await this.audit.log({
        artistId, aggregateType: "ManagerToday", aggregateId: artistId, action: "manager_today.feedback_cleared",
        actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId, metadata: { key }
      });
    }
    return this.today.today(artistId, now, actor.actorOperatorId);
  }
}
