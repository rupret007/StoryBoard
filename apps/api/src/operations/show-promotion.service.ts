import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { createHash } from "node:crypto";
import {
  resolveBandSocialVoice,
  SHOW_PROMOTION_APPROVAL,
  SHOW_PROMOTION_TASK_PREFIX,
  buildShowPromotion,
  showPromotionDetailsSchema,
  showPromotionWindow,
  showPromotionTaskKey,
  type ShowPromotionDetails,
  type ShowPromotionPrepare,
  type ShowPromotionWorkspace
} from "@storyboard/shared";
import { ApprovalsService } from "../approvals/approvals.service";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import type { Prisma } from "../generated/prisma/client";
import { queueBehindShowWriters } from "../lib/aborted-serialization";
import { PrismaService } from "../prisma/prisma.service";

const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const latestApprovalSelect = { id: true, status: true, payload: true } as const;

function generate(input: Parameters<typeof buildShowPromotion>[0], details?: ShowPromotionDetails) {
  try {
    return buildShowPromotion(input, details);
  } catch (cause) {
    if (cause instanceof Error) throw new UnprocessableEntityException(cause.message);
    throw cause;
  }
}

@Injectable()
export class ShowPromotionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService
  ) {}

  private async load(db: Prisma.TransactionClient, artistId: string, eventId: string, now: Date) {
    const event = await db.bandEvent.findFirst({
      where: { id: eventId, artistId, type: "gig", status: { in: ["confirmed", "completed"] } },
      select: {
        id: true, type: true, status: true, title: true, timezone: true, startsAt: true, endsAt: true,
        doorsAt: true, setAt: true, locationName: true, address: true,
        opportunity: { where: { artistId }, select: { targetDate: true } },
        venue: { where: { artistId }, select: { name: true, addressLine: true, city: true, region: true, country: true } },
        artist: { select: { name: true, managerSettings: { select: { timezone: true } }, socialVoiceProfile: { select: { voiceKey: true } } } },
        tasks: {
          where: { artistId, sourceKey: { startsWith: SHOW_PROMOTION_TASK_PREFIX } },
          select: { id: true, sourceKey: true, dueAt: true, status: true }
        },
        approvals: {
          where: { artistId, actionType: SHOW_PROMOTION_APPROVAL },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1, select: latestApprovalSelect
        }
      }
    });
    if (!event) throw new NotFoundException("Confirmed show not found");
    // Older confirmations copied the booking's midnight/noon UTC date marker into startsAt.
    const target = event.opportunity?.targetDate;
    const copiedDate = target && !event.endsAt && event.startsAt?.getTime() === target.getTime()
      && /T(?:00|12):00:00\.000Z$/.test(target.toISOString());
    const facts = {
      ...event,
      startsAt: copiedDate ? null : event.startsAt,
      bookingDate: target?.toISOString().slice(0, 10) ?? null,
      bandTimezone: event.artist.managerSettings?.timezone ?? null,
      bandName: event.artist.name,
      voice: resolveBandSocialVoice({
        bandName: event.artist.name,
        saved: event.artist.socialVoiceProfile
      }).voiceKey
    };
    const base = generate(facts);
    const factsRevision = fingerprint(base);
    const latest = event.approvals[0];
    const payload = latest?.payload;
    const stored = typeof payload === "object" && payload !== null && !Array.isArray(payload) ? payload : null;
    const priorKit = stored?.kit;
    const snapshot = priorKit && typeof priorKit === "object" && !Array.isArray(priorKit) ? priorKit : null;
    const priorSteps = Array.isArray(snapshot?.steps) ? snapshot.steps : [];
    // Only carry the generated public time across drafts, never the old copy or notes.
    const priorTime = snapshot?.startLabel;
    const priorDeadlines = new Map(priorSteps.flatMap((step) =>
      step && typeof step === "object" && !Array.isArray(step) && typeof step.key === "string" && typeof step.dueOn === "string"
        ? [[step.key, step.dueOn] as const]
        : []
    ));
    // Late starts can move a new task to today. Remember that default separately
    // so a later show change can move it again without overwriting manual dates.
    const defaults = stored?.taskDefaults;
    if (defaults && typeof defaults === "object" && !Array.isArray(defaults)) {
      for (const [key, date] of Object.entries(defaults)) {
        if (typeof date === "string" && priorDeadlines.has(key)) priorDeadlines.set(key, date);
      }
    }
    const parsed = showPromotionDetailsSchema.safeParse(stored?.details);
    const details = parsed.success ? parsed.data : {};
    const kit = parsed.success ? generate(facts, details) : base;
    const current = latest && stored?.factsRevision === factsRevision && stored?.kitRevision === fingerprint(kit);
    const approval = current && (latest.status === "pending" || latest.status === "approved" || latest.status === "rejected")
      ? { id: latest.id, status: latest.status }
      : null;
    const tasks = kit.steps.flatMap(({ key }) => {
      const row = event.tasks.find((task) => task.sourceKey === showPromotionTaskKey(eventId, key));
      return row ? [{ key, id: row.id, dueOn: row.dueAt?.toISOString().slice(0, 10) ?? null, status: row.status }] : [];
    });
    const timing = showPromotionWindow(kit, facts.startsAt, event.status === "completed", now);
    const workspace: ShowPromotionWorkspace = {
      kit, details, approval, tasks, timing,
      revision: fingerprint([factsRevision, latest?.id, latest?.status, timing.remaining]),
      needsRefresh: Boolean(latest && !current),
      ...(!current && typeof priorTime === "string" && priorTime !== kit.startLabel &&
        /^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M [A-Z0-9:+-]{2,12}$/.test(priorTime)
        ? { previousStartLabel: priorTime } : {})
    };
    return { event, facts, factsRevision, workspace, priorDeadlines };
  }

  async get(artistId: string, eventId: string, now = new Date()) {
    return (await this.load(this.prisma.client, artistId, eventId, now)).workspace;
  }

  async prepareIfReady(artistId: string, eventId: string, actor: RequestOperator, now = new Date()) {
    const event = await this.prisma.client.bandEvent.findFirst({
      where: { id: eventId, artistId },
      select: {
        type: true, status: true, startsAt: true, timezone: true, locationName: true,
        venue: { where: { artistId }, select: { name: true } }
      }
    });
    if (!event || event.type !== "gig" || event.status !== "confirmed") return;
    if (!event.startsAt || !event.timezone?.trim()) return;
    if (!(event.locationName?.trim() || event.venue?.name.trim())) return;
    const existing = await this.prisma.client.approvalRequest.findFirst({
      where: { artistId, eventId, actionType: SHOW_PROMOTION_APPROVAL },
      select: { id: true }
    });
    if (existing) return;
    const workspace = await this.get(artistId, eventId, now);
    if (!workspace.timing.remaining.length) return;
    await this.prepare(artistId, eventId, { expectedRevision: workspace.revision, details: {} }, actor, now, "automatic");
  }

  async prepare(
    artistId: string, eventId: string, input: ShowPromotionPrepare, actor: RequestOperator,
    now = new Date(), source: "manual" | "automatic" = "manual"
  ) {
    try {
      const saved = await this.prisma.client.$transaction(async (tx) => {
        // This runs right after a show save. Out of the queue, it can commit inside another
        // band's booking and abort it.
        if (source === "automatic") await queueBehindShowWriters(tx);
        const { event, facts, factsRevision, workspace, priorDeadlines } = await this.load(tx, artistId, eventId, now);
        if (!workspace.timing.remaining.length) {
          throw new ConflictException("Check the show status before preparing a thank-you.");
        }
        const kit = generate(facts, input.details);
        const kitRevision = fingerprint(kit);
        if (workspace.approval && workspace.approval.status !== "rejected" && fingerprint(workspace.kit) === kitRevision) {
          return workspace;
        }
        if (workspace.revision !== input.expectedRevision) {
          throw new ConflictException("The show or its review changed. Reload promotion to review the latest draft.");
        }

        const superseded = await tx.approvalRequest.updateManyAndReturn({
          where: { artistId, eventId, actionType: SHOW_PROMOTION_APPROVAL, status: "pending" },
          data: { status: "expired" },
          select: { id: true }
        });
        const taskDefaults = Object.fromEntries(kit.steps.map(({ key, dueOn }) =>
          [key, dueOn < workspace.timing.today ? workspace.timing.today : dueOn]
        ));
        const [approval] = await this.approvals.createMany(artistId, [{
          eventId,
          title: `Review promotion for ${event.title}`,
          actionType: SHOW_PROMOTION_APPROVAL,
          payload: { factsRevision, kitRevision, details: input.details, kit, taskDefaults },
          proposedBy: actor.email,
          actorOperatorId: actor.id
        }], { tx });

        for (const step of kit.steps) {
          if (!workspace.timing.remaining.includes(step.key)) continue;
          const sourceKey = showPromotionTaskKey(eventId, step.key);
          const dueAt = new Date(`${taskDefaults[step.key]}T00:00:00Z`);
          const old = event.tasks.find((row) => row.sourceKey === sourceKey);
          if (!old) {
            await tx.task.create({ data: { artistId, eventId, sourceKey, title: step.title, dueAt, ownerLabel: "Promotion" } });
          } else if (old.dueAt && old.dueAt.toISOString().slice(0, 10) === priorDeadlines.get(step.key) && old.dueAt.getTime() !== dueAt.getTime()) {
            await tx.task.updateMany({
              where: {
                id: old.id, artistId, status: { not: "done" }, dueAt: old.dueAt,
                prerequisites: { none: {} }, dependents: { none: {} }
              },
              data: { dueAt }
            });
          }
        }
        await this.audit.log({
          artistId, aggregateType: "BandEvent", aggregateId: eventId, action: "promotion.draft_prepared",
          actorLabel: actor.email, actorOperatorId: actor.id,
          metadata: { approvalId: approval!.id, supersededApprovalIds: superseded.map(({ id }) => id) }
        }, tx);
        return (await this.load(tx, artistId, eventId, now)).workspace;
      }, { isolationLevel: "Serializable" });
      this.approvals.recordFirstDraft(artistId, "first_social_draft", actor.id);
      return saved;
    } catch (error) {
      // Automatic preparation needs the original abort code to retry only the draft.
      if (typeof error === "object" && error !== null && "code" in error &&
        (error.code === "P2002" || (source === "manual" && error.code === "P2034"))) {
        throw new ConflictException("Promotion changed while saving. Reload to review the latest draft.");
      }
      throw error;
    }
  }
}
