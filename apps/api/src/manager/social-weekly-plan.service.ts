import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { frozenSource, matchesBinding } from "../approvals/approval-content-hash";
import { socialMediaStorageKey } from "../social/social-media.store";
import { z } from "zod";
import { ConfigService } from "@nestjs/config";
import { requireFeature } from "../plan/entitlements";
import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import {
  METRICOOL_NETWORKS,
  SOCIAL_CAPTION_LIMITS,
  SHOW_PROMOTION_APPROVAL,
  buildShowPromotion,
  showCaptionTime,
  parseEnabledSocialPlatforms,
  showPromotionDetailsSchema,
  assertSocialMediaLimits,
  assertSocialDraftWeek,
  bandAddDays,
  bandTimeZone,
  buildSocialWeeklyPlan,
  bindPrelaunchSnapshot,
  buildPrelaunchAnalyticsReport,
  readMetricoolBandRecord,
  parseSocialAnalyticsSnapshot,
  presentSocialAnalyticsSnapshotList,
  presentSocialWeeklyPlanList,
  presentStoredAnalyticsSnapshot,
  presentStoredWeeklyPlan,
  resolveWeeklyPlanVoice,
  socialWeekForInstant,
  socialWeekInstant,
  socialWeeklyPlanApprovalPayload,
  socialWeeklyPlanDraftRequestSchema,
  weeklyPlanApprovalNotice,
  PRELAUNCH_SNAPSHOT_READ_CAP,
  PrelaunchAnalyticsInputError,
  SOCIAL_ANALYTICS_SNAPSHOT_LIST_CAP,
  SOCIAL_WEEKLY_PLAN_APPROVAL_ACTION,
  SOCIAL_WEEKLY_PLAN_LIST_CAP,
  SOCIAL_WEEKLY_PLAN_VERSION,
  SocialWeeklyPlanInputError,
  type PrelaunchAnalyticsReport,
  type SocialAnalyticsSnapshotList,
  type SocialAnalyticsSnapshotView,
  type ShowPromotion,
  type SocialVoiceKey,
  type SocialWeeklyPlanApprovalResult,
  type SocialWeeklyPlanList,
  type SocialWeeklyPlanView
} from "@storyboard/shared";
import { Prisma } from "../generated/prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";

const campaignFields = {
  eventId: z.string().min(1).max(100),
  assetId: z.string().min(1).max(100).optional(),
  goal: z.enum(["attendance", "share", "tickets"])
};
const campaignRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("options") }),
  z.strictObject({ action: z.literal("preview"), ...campaignFields }),
  z.strictObject({ action: z.literal("save"), ...campaignFields, accountId: z.string().min(1).max(100),
    binding: z.string().length(64), caption: z.string().trim().min(1).max(5000) })
]);
const variantHistory = z.array(z.object({ caption: z.string(), tags: z.array(z.string()), evidence: z.string() }));
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const draftVersion = { updatedAt: true, targets: { select: { id: true, updatedAt: true } } } as const;
function draftBinding(actor: string, evidence: string, id: string, history: z.infer<typeof variantHistory>,
  post?: Prisma.SocialPostGetPayload<{ select: typeof draftVersion }>) {
  const target = post?.targets[0];
  return digest([actor, evidence, id, history, post?.updatedAt, target?.id, target?.updatedAt]);
}
const campaignConflict = () => new ConflictException("Show, destination or draft changed. Preview again.");

function campaignDate(date: Date, zone: string | null) {
  const timeZone = bandTimeZone(zone);
  const label = new Intl.DateTimeFormat("en-US", { timeZone, dateStyle: "medium", timeStyle: "short" }).format(date);
  return label + " · " + timeZone + (zone === timeZone ? "" : " (zone unverified)");
}

type PlanDb = PrismaService["client"] | Prisma.TransactionClient;

const showSelect = (artistId: string) => ({
  id: true,
  artistId: true,
  type: true,
  status: true,
  title: true,
  startsAt: true,
  timezone: true,
  locationName: true,
  venue: { where: { artistId }, select: { name: true } }
} as const);

const venueSelect = (artistId: string) => ({ venueId: true, locationName: true, address: true,
  venue: { where: { artistId }, select: { name: true, addressLine: true } } } as const);
type VenueEvidence = Prisma.BandEventGetPayload<{ select: ReturnType<typeof venueSelect> }>;

function distinctVenues(a: VenueEvidence, b: VenueEvidence | null) {
  if (!b || (a.venueId && a.venueId === b.venueId)) return false;
  const normalize = (value?: string | null) => {
    const text = value?.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    return text && !/^(tbd|tba|unknown|to be announced|to be determined)$/.test(text) ? text : null;
  };
  const evidence = (row: VenueEvidence) => {
    const venue = row.venue;
    return { name: normalize(row.locationName) || normalize(venue?.name),
      address: normalize(row.address) || normalize(venue?.addressLine) };
  };
  const left = evidence(a);
  const right = evidence(b);
  if (left.address && left.address === right.address) return false;
  if (left.name && left.name === right.name) return false;
  if (left.address && right.address) return true;
  return Boolean(left.name && right.name);
}

function validCampaignCaption(text: string, limit: number, on: string, today: string, url?: string) {
  const linkPattern = /(?:https?:\/\/|www\.)\S+/gi;
  const links = text.match(linkPattern) ?? [];
  if (text.length > limit || links.some(link => link !== url)) return false;
  const words = text.replace(linkPattern, "");
  return !/\b(last night|yesterday|thanks for coming|thank you for coming|what a night|last weekend)\b/i.test(words) &&
    (!/\b(today|tonight)\b/i.test(words) || on === today) &&
    (!/\btomorrow\b/i.test(words) || on === bandAddDays(today, 1));
}

// The previous day-of X draft used the same bounded date and venue as the announcement.
// Reconstruct old copy only for ticket verification, never for export or approval.
function beforeTonight(kit: ShowPromotion): ShowPromotion {
  const announcement = kit.steps.find(step => step.key === "announce")!;
  return { ...kit, steps: kit.steps.map(step => step.key !== "day-of" ? step : {
    ...step,
    drafts: {
      ...step.drafts,
      instagram: step.drafts.instagram.replace(/^The show is tonight\./, "The show is today."),
      facebook: step.drafts.facebook.replace(/^The show is tonight\./, "The show is today."),
      x: announcement.drafts.x
    }
  }) };
}

// Reconstruct only the previous template for an exact digest and snapshot check.
// Never export these words or apply the old approval to newly generated copy.
function priorTicketKit(kit: ShowPromotion, voice: SocialVoiceKey) {
  const steps = kit.steps.map(step => {
    const drafts = { ...step.drafts };
    if (voice === "rad_dad") {
      drafts.instagram = drafts.instagram.replace("\n\n#raddad #poppunk", "\n\n#raddad #poppunk #singalong");
    }
    if (step.key === "day-of") {
      const prior = "See you at the show today.";
      drafts.instagram = drafts.instagram.replace(/^The show is today\./, prior);
      drafts.facebook = drafts.facebook.replace(/^The show is today\./, prior);
      drafts.email = drafts.email.replace("\n\nThe show is today.", "\n\n" + prior);
    }
    if (step.key !== "thank") return { ...step, drafts };
    const prior = "Thanks to everyone who came out and to $1 for having us.";
    const thanks = /^Thank you, (.+), for having us\./;
    drafts.instagram = drafts.instagram.replace(thanks, prior);
    drafts.facebook = drafts.facebook.replace(thanks, prior);
    drafts.x = drafts.x.replace(thanks, prior);
    drafts.email = drafts.email.replace(/^Subject: Thank you - /, "Subject: Thanks for coming out - ")
      .replace(/\n\nThank you, (.+), for having us\./, "\n\n" + prior);
    return { ...step, title: "Thank fans and the venue",
      note: "Check that the show happened before using the thank-you draft.", drafts };
  });
  return { ...kit, steps };
}

// Match the promotion workspace's facts and kit revisions before trusting its CTA.
async function campaignTicket(db: Prisma.TransactionClient, artistId: string, id: string) {
  const event = await db.bandEvent.findFirst({
    where: { id, artistId, type: "gig", status: "confirmed" },
    select: {
      ...showSelect(artistId), endsAt: true, doorsAt: true, setAt: true, address: true,
      venue: { where: { artistId }, select: { name: true, addressLine: true, city: true, region: true, country: true } },
      artist: { select: { name: true, socialVoiceProfile: { select: { voiceKey: true } } } },
      approvals: {
        where: { artistId, actionType: SHOW_PROMOTION_APPROVAL },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1
      }
    }
  });
  const approval = event?.approvals[0];
  if (!event || event.artistId !== artistId || event.id !== id || approval?.status !== "approved") return null;
  if (approval.artistId !== artistId || approval.eventId !== id || approval.actionType !== SHOW_PROMOTION_APPROVAL ||
      !Number.isInteger(approval.revision) || approval.revision < 1 || !approval.approvedAt || !approval.approvedBy) return null;
  const payload = z.object({
    kit: z.looseObject({}), factsRevision: z.string(), kitRevision: z.string(), details: showPromotionDetailsSchema
  }).safeParse(approval.payload);
  if (!payload.success || !payload.data.details.ticketUrl) return null;
  const { details, factsRevision, kitRevision } = payload.data;
  const facts = { ...event, bandName: event.artist.name,
    voice: resolveWeeklyPlanVoice(event.artist.socialVoiceProfile?.voiceKey, event.artist.name) };
  try {
    // Legacy bindings may lack a snapshot. The guide never backfills approval evidence.
    const frozen = frozenSource(approval);
    if (!frozen || !matchesBinding(approval) || !isDeepStrictEqual(frozen.payload, approval.payload)) return null;
    const base = buildShowPromotion(facts);
    const kit = buildShowPromotion(facts, details);
    let expected: ShowPromotion | ReturnType<typeof priorTicketKit> = kit;
    if (digest(base) !== factsRevision) {
      const previous = beforeTonight(base);
      const previousKit = beforeTonight(kit);
      expected = previousKit;
      if (digest(previous) !== factsRevision) {
        if (digest(priorTicketKit(previous, facts.voice)) !== factsRevision) return null;
        expected = priorTicketKit(previousKit, facts.voice);
      }
    }
    if (digest(expected) !== kitRevision || !isDeepStrictEqual(payload.data.kit, JSON.parse(JSON.stringify(expected)))) return null;
    return { id: approval.id, revision: approval.revision, contentHash: approval.contentHash, url: payload.data.details.ticketUrl, type: details.ticketType };
  } catch {
    // Promotion requires a complete venue and valid recorded timezone.
    return null;
  }
}

/**
 * Local weekly drafts, one-pass week approval, and pasted analytics snapshots.
 * Approval writes local ApprovalRequest rows only. Nothing here calls a network or sends a post.
 */
@Injectable()
export class SocialWeeklyPlanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly config?: ConfigService
  ) {}

  async campaign(artistId: string, raw: unknown, actor: { operatorId: string; label: string }) {
    const parsed = campaignRequest.safeParse(raw);
    if (!parsed.success) throw new BadRequestException("Check the show, goal and draft.");
    const input = parsed.data;
    try {
      return await this.prisma.client.$transaction(async tx => {
        const member = await tx.artistMembership.findUnique({
          where: { operatorId_artistId: { operatorId: actor.operatorId, artistId } }
        });
        if (member?.role !== "owner" && member?.role !== "member") throw new ForbiddenException();
        await requireFeature(tx, artistId, "weekly_social_plan");
        const now = new Date();
        const enabled = parseEnabledSocialPlatforms(this.config?.get<string>("SOCIAL_ENABLED_PLATFORMS"));
        const networks = METRICOOL_NETWORKS.filter(network => enabled.includes(network));
        const accounts = (await tx.socialAccount.findMany({
          where: { artistId, status: "active", platform: { in: networks } },
          orderBy: { platform: "asc" },
          select: { id: true, artistId: true, status: true, platform: true, accountLabel: true,
            externalAccountId: true, voiceKey: true, updatedAt: true, adapterMode: true }
        })).filter(a => a.artistId === artistId && a.status === "active" && a.externalAccountId.trim() &&
          a.accountLabel.trim() && networks.some(network => network === a.platform));
        const shows = (await tx.bandEvent.findMany({
          where: { artistId, type: "gig", status: "confirmed", startsAt: { gt: now },
            ...(input.action === "options" ? {} : { id: input.eventId }) },
          select: { ...showSelect(artistId), ...venueSelect(artistId), doorsAt: true, setAt: true, updatedAt: true },
          orderBy: [{ startsAt: "asc" }, { id: "asc" }], take: 60
        })).filter(s => s.artistId === artistId && s.type === "gig" && s.status === "confirmed" && s.startsAt && s.startsAt > now);
        const assets = (await tx.socialMediaAsset.findMany({
          where: { artistId, uploadStatus: "ready", storageKey: { not: null } }, orderBy: { createdAt: "desc" }, take: 40,
          select: { id: true, artistId: true, filename: true, kind: true, storageKey: true, updatedAt: true,
            uploadStatus: true, mimeType: true, byteSize: true, receivedBytes: true }
        })).filter(a => {
          if (a.artistId !== artistId || a.uploadStatus !== "ready" || a.receivedBytes !== a.byteSize ||
              a.storageKey !== socialMediaStorageKey(artistId, a.id)) return false;
          try {
            return assertSocialMediaLimits(a).kind === a.kind;
          } catch {
            return false;
          }
        });
        if (input.action === "options") return { artistId, accountCount: accounts.length,
          shows: shows.map(s => ({ id: s.id, title: s.title, date: campaignDate(s.startsAt!, s.timezone) })),
          assets: assets.map(a => ({ id: a.id, filename: a.filename })) };

        const show = shows.find(s => s.id === input.eventId);
        const asset = assets.find(a => a.id === input.assetId);
        if (!show?.startsAt || (input.assetId && !asset) || !accounts.length) throw campaignConflict();
        const audit = { artistId, actorLabel: actor.label, actorOperatorId: actor.operatorId,
          aggregateType: "BandEvent", aggregateId: show.id };
        if (input.action === "preview") {
          const count = await tx.auditEvent.count({ where: { artistId, actorOperatorId: actor.operatorId,
            action: "social_campaign.preview", createdAt: { gte: new Date(now.getTime() - 60000) } } });
          if (count >= 12) throw new HttpException("Wait a minute before previewing again.", 429);
        }
        const artist = await tx.artist.findUnique({ where: { id: artistId }, select: { id: true, socialMetadata: true } });
        if (artist?.id !== artistId) throw campaignConflict();
        const blogId = readMetricoolBandRecord(artist.socialMetadata)?.blogId ?? null;
        const start = show.startsAt.getTime();
        const minute = Math.floor(start / 60_000) * 60_000;
        const posts = await tx.socialPost.findMany({
          where: { artistId, status: { not: "cancelled" }, OR: [
            { eventId: show.id },
            { event: { artistId, type: "gig", startsAt: { gte: new Date(minute), lt: new Date(minute + 60_000) } } }
          ] },
          include: { event: { select: { ...venueSelect(artistId), startsAt: true } }, targets: true, _count: { select: { sendLogs: true } } }
        });
        const date = campaignDate(show.startsAt, show.timezone);
        const captionTime = showCaptionTime(show, date);
        const week = socialWeekForInstant(show.startsAt, bandTimeZone(show.timezone));
        const ticket = await campaignTicket(tx, artistId, show.id);
        const cta = input.goal === "tickets" ? (ticket?.type ?? "Ticket link unverified")
          : input.goal === "share" ? "Share the show details." : "Save the date.";
        const closing = input.goal === "tickets" ? (ticket ? `\n${cta} · ${ticket.url}` : "") : "\n" + cta;
        const today = socialWeekForInstant(now, show.timezone).bandDay;
        const items = accounts.map(account => {
          const platform = account.platform;
          const id = "guide_" + digest([artistId, show.id, platform]);
          const post = posts.find(p => p.id === id);
          const target = post?.targets[0];
          const evidence = digest([artistId, member.id, member.role, account, blogId, show, asset, ticket, input.goal]);
          const history = variantHistory.safeParse(target?.captionVariants ?? []);
          const previous = history.success ? history.data : [];
          const locked = Boolean(post && (post.artistId !== artistId || post.eventId !== show.id || post._count.sendLogs ||
            post.createdByOperatorId !== actor.operatorId ||
            post.status !== "draft" || post.approvalRequestId || post.metricoolPostId || post.targets.length !== 1 ||
            !target || target.accountId !== account.id || target.platform !== platform || target.enabled ||
            !target.isDraftOnly || target.externalPostId || target.externalPostUrl || target.status !== "draft" ||
            !history.success || !previous.length || target.caption !== previous.at(-1)?.caption ||
            target.selectedVariantIndex !== previous.length - 1));
          // Only the original occurrence check blocks saving. Other drafts in the minute are advisory.
          const duplicate = posts.some(p => p.id !== id && p.targets.some(t => t.platform === platform) &&
            (p.eventId === show.id || ((!p.event?.startsAt || p.event.startsAt.getTime() === start) && !distinctVenues(show, p.event))));
          const drafts = posts.filter(p => p.status === "draft" &&
            p.targets.some(t => t.platform === platform && t.status === "draft"));
          const slotConflict = drafts.length > 1 || (!locked && !duplicate && drafts.some(p => p.id !== id));
          const limit = SOCIAL_CAPTION_LIMITS[platform].caption;
          const lead = platform === "instagram" ? "On stage" : "Live show";
          const place = show.locationName || show.venue?.name;
          const proposed = place ? `${lead} · ${place}\n${captionTime}${closing}` : `${lead} · ${captionTime}${closing}`;
          const valid = (text: string) => validCampaignCaption(text, limit, week.bandDay, today, ticket?.url);
          const generated = valid(proposed) ? proposed : `${lead} · ${captionTime}`;
          const latest = previous.at(-1);
          const preview = {
            accountId: account.id, account: account.accountLabel, platform, mode: account.adapterMode,
            blogId, date, weekStart: week.weekStart, eventId: show.id, title: show.title, cta,
            doors: show.doorsAt ? campaignDate(show.doorsAt, show.timezone) : null,
            ticketUrl: ticket?.url ?? null, mediaId: asset?.storageKey ? asset.id : null, kind: asset?.kind ?? null,
            asset: asset?.filename ?? null, limit, blocked: locked || duplicate, slotConflict,
            caption: !locked && latest?.evidence === evidence && valid(latest.caption) ? latest.caption : generated,
            currentRevision: latest?.evidence === evidence,
            history: locked ? [] : previous.map(v => v.caption),
            binding: draftBinding(actor.operatorId, evidence, id, previous, post)
          };
          return { preview, account, target, previous, id, evidence };
        });
        if (input.action === "preview") {
          await this.audit.log({ ...audit, action: "social_campaign.preview", metadata: { platforms: items.length } }, tx);
          return { artistId, previews: items.map(item => item.preview) };
        }
        const item = items.find(i => i.account.id === input.accountId);
        if (!item || item.preview.blocked || input.binding !== item.preview.binding || show.startsAt.getTime() <= Date.now()) {
          throw campaignConflict();
        }
        const { account, target, previous, id, evidence, preview } = item;
        const caption = input.caption;
        if (!validCampaignCaption(caption, preview.limit, week.bandDay, today, ticket?.url)) {
          throw new BadRequestException("Check the length and use upcoming show language.");
        }
        if (previous.at(-1)?.caption === caption && previous.at(-1)?.evidence === evidence) throw campaignConflict();
        const variants = [...previous, { caption, tags: [], evidence }];
        const data = { caption, captionVariants: variants, selectedVariantIndex: variants.length - 1 };
        const note = "Show campaign · " + { share: "Shares", tickets: "Tickets", attendance: "Attendance" }[input.goal];
        let saved;
        if (target) {
          const changed = await tx.socialPostTarget.updateMany({
            where: { id: target.id, postId: id, accountId: account.id, updatedAt: target.updatedAt,
              enabled: false, isDraftOnly: true, selectedVariantIndex: previous.length - 1 }, data
          });
          if (changed.count !== 1) throw campaignConflict();
          saved = await tx.socialPost.update({ select: draftVersion, where: { id, artistId, createdByOperatorId: actor.operatorId },
            data: { note, mediaAssetId: asset?.id ?? null } });
        } else {
          saved = await tx.socialPost.create({ select: draftVersion, data: {
            id, artistId, eventId: show.id, note, createdByOperatorId: actor.operatorId, voiceKey: account.voiceKey,
            status: "draft", mediaAssetId: asset?.id ?? null, targets: { create: {
              ...data, platform: account.platform, accountId: account.id, enabled: false, isDraftOnly: true, tags: []
            } }
          } });
        }
        await this.audit.log({ ...audit, action: "social_campaign.draft_saved",
          metadata: { platform: account.platform, revision: variants.length, publishes: false, externalWrites: false } }, tx);
        return { artistId, preview: {
          ...preview, caption, currentRevision: true, binding: draftBinding(actor.operatorId, evidence, id, variants, saved), history: variants.map(v => v.caption)
        } };
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034", "P2025"].includes(error.code)) {
        throw campaignConflict();
      }
      throw error;
    }
  }

  async listPlans(artistId: string, now = new Date()): Promise<SocialWeeklyPlanList> {
    return this.listPlansOn(this.prisma.client, artistId, now);
  }

  async getPlan(artistId: string, id: string): Promise<SocialWeeklyPlanView> {
    const row = await this.prisma.client.socialWeeklyPlan.findFirst({ where: { id, artistId } });
    if (!row) throw new NotFoundException("Weekly plan not found");
    return presentStoredWeeklyPlan(row);
  }

  async listSnapshots(artistId: string, now = new Date()): Promise<SocialAnalyticsSnapshotList> {
    return this.listSnapshotsOn(this.prisma.client, artistId, now);
  }

  /** Dec 17 pre-launch report for the open band. No platform is called. */
  async prelaunchReport(artistId: string, now = new Date()): Promise<PrelaunchAnalyticsReport> {
    return this.prelaunchReportOn(this.prisma.client, artistId, now);
  }

  async getSnapshot(artistId: string, id: string, now = new Date()): Promise<SocialAnalyticsSnapshotView> {
    const ctx = await this.context(this.prisma.client, artistId, now);
    const row = await this.prisma.client.socialAnalyticsSnapshot.findFirst({ where: { id, artistId } });
    const view = row ? presentStoredAnalyticsSnapshot(row, ctx.timeZone) : null;
    if (!view || view.artistId !== artistId) throw new NotFoundException("Analytics snapshot not found");
    return view;
  }

  /**
   * Saves a Monday draft from confirmed shows and ready media.
   * A week that is already waiting or approved is left unchanged.
   */
  async draftPlan(
    artistId: string,
    raw: unknown,
    actor: { label: string; operatorId: string },
    now = new Date()
  ): Promise<SocialWeeklyPlanList> {
    await requireFeature(this.prisma.client, artistId, "batch_weekly_plan");
    const parsed = socialWeeklyPlanDraftRequestSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      throw new BadRequestException("The weekly plan draft was not valid. Nothing was posted.");
    }
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const saved = await this.saveDraft(tx, artistId, parsed.data.weekStart, actor, now);
        return this.listPlansOn(tx, artistId, now, saved.voiceKey, saved.timeZone);
      });
    } catch (error) {
      if (error instanceof ConflictException || error instanceof BadRequestException || error instanceof NotFoundException) throw error;
      if (error instanceof SocialWeeklyPlanInputError) throw new BadRequestException(error.message);
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("This week's draft changed while saving. Reload and try again. Nothing was posted.");
      }
      throw error;
    }
  }

  /**
   * Approves one drafted week in a single pass.
   * Each readable item gets one local ApprovalRequest. Re-approval does not add another.
   * No send log is written and no platform is called.
   */
  async approvePlan(
    artistId: string,
    id: string,
    actor: { label: string; operatorId: string },
    now = new Date()
  ): Promise<SocialWeeklyPlanApprovalResult> {
    await requireFeature(this.prisma.client, artistId, "batch_weekly_plan");
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new NotFoundException("Weekly plan not found");
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const row = await tx.socialWeeklyPlan.findFirst({ where: { id, artistId } });
        if (!row || row.artistId !== artistId) throw new NotFoundException("Weekly plan not found");
        const view = presentStoredWeeklyPlan(row);
        if (view.artistId !== artistId) throw new NotFoundException("Weekly plan not found");
        if (view.unreadable) throw new BadRequestException("This weekly plan could not be read. Nothing was posted.");
        if (view.items.length === 0) throw new BadRequestException("This week has no items to approve. Nothing was posted.");
        if (view.status === "pending_approval") {
          throw new ConflictException("This week is not a draft. Nothing was posted.");
        }
        if (view.status !== "drafted" && view.status !== "approved") {
          throw new ConflictException("This week is not a draft. Nothing was posted.");
        }
        const eventIds = [...new Set(view.items.flatMap((item) => item.eventId ? [item.eventId] : []))];
        const events = eventIds.length === 0 ? [] : await tx.bandEvent.findMany({
          where: { artistId, id: { in: eventIds } },
          select: { id: true, artistId: true }
        });
        const ownedEvents = new Set(events.filter((event) => event.artistId === artistId).map((event) => event.id));
        const approvals: { id: string; itemId: string }[] = [];
        let createdCount = 0;
        for (const item of view.items) {
          const spec = socialWeeklyPlanApprovalPayload(view, item, item.eventId ? ownedEvents.has(item.eventId) : false);
          const existing = await tx.approvalRequest.findUnique({
            where: { artistId_sourceKey: { artistId, sourceKey: spec.sourceKey } }
          });
          if (existing) {
            this.assertLocalWeekApproval(existing, artistId, view.id, item.id);
            approvals.push({ id: existing.id, itemId: item.id });
            continue;
          }
          const created = await tx.approvalRequest.create({
            data: {
              artistId,
              eventId: spec.eventId,
              title: spec.title,
              status: "approved",
              actionType: spec.actionType,
              payload: spec.payload,
              sourceKey: spec.sourceKey,
              proposedBy: actor.label,
              approvedBy: actor.label,
              approvedAt: now
            }
          });
          createdCount += 1;
          approvals.push({ id: created.id, itemId: item.id });
        }
        if (row.status !== "approved") {
          await tx.socialWeeklyPlan.update({ where: { id: row.id }, data: { status: "approved" } });
        }
        await this.audit.log({
          artistId,
          aggregateType: "SocialWeeklyPlan",
          aggregateId: row.id,
          action: createdCount === 0 && row.status === "approved" ? "social_weekly_plan.approve_replayed" : "social_weekly_plan.approved",
          actorLabel: actor.label,
          actorOperatorId: actor.operatorId,
          metadata: {
            weekStart: view.weekStart,
            itemCount: view.items.length,
            createdCount,
            approvalCount: approvals.length,
            publishes: false,
            externalWrites: false
          }
        }, tx);
        const list = await this.listPlansOn(tx, artistId, now);
        return {
          version: SOCIAL_WEEKLY_PLAN_VERSION,
          artistId,
          planId: row.id,
          status: "approved",
          createdCount,
          approvalCount: approvals.length,
          approvals,
          publishes: false,
          externalWrites: false,
          notice: weeklyPlanApprovalNotice(),
          list
        };
      });
    } catch (error) {
      if (error instanceof ConflictException || error instanceof BadRequestException || error instanceof NotFoundException) throw error;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("This week was just approved. Reload to see it. Nothing was posted.");
      }
      throw error;
    }
  }

  /**
   * Stores one pasted analytics snapshot for this band.
   * The body is validated and secret-like fields are rejected. No platform is called.
   */
  async recordSnapshot(
    artistId: string,
    raw: unknown,
    actor: { label: string; operatorId: string },
    now = new Date()
  ): Promise<SocialAnalyticsSnapshotList> {
    let parsed;
    try {
      parsed = parseSocialAnalyticsSnapshot(raw, now);
    } catch (error) {
      if (error instanceof SocialWeeklyPlanInputError) throw new BadRequestException(error.message);
      throw error;
    }
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const ctx = await this.context(tx, artistId, now);
        let bound;
        try {
          bound = bindPrelaunchSnapshot(parsed, ctx.voiceKey);
        } catch (error) {
          if (error instanceof PrelaunchAnalyticsInputError) throw new BadRequestException(error.message);
          throw error;
        }
        const row = await tx.socialAnalyticsSnapshot.create({
          data: {
            artistId,
            platform: bound.platform,
            capturedAt: bound.capturedAt,
            metrics: bound.metrics as Prisma.InputJsonObject
          }
        });
        if (row.artistId !== artistId) throw new NotFoundException("Band not found");
        await this.audit.log({
          artistId,
          aggregateType: "SocialAnalyticsSnapshot",
          aggregateId: row.id,
          action: "social_analytics_snapshot.recorded",
          actorLabel: actor.label,
          actorOperatorId: actor.operatorId,
          metadata: {
            platform: bound.platform,
            cadence: bound.metrics.cadence ?? null,
            baselineKind: bound.metrics.baselineKind ?? null,
            siteCode: bound.metrics.siteCode ?? null,
            metricKeys: Object.keys(bound.metrics).filter((key) => key !== "cadence"),
            externalReads: false,
            publishes: false
          }
        }, tx);
        return this.listSnapshotsOn(tx, artistId, now);
      });
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof NotFoundException) throw error;
      throw error;
    }
  }

  private assertLocalWeekApproval(
    existing: {
      artistId: string;
      actionType: string;
      status: string;
      sourceKey: string | null;
      approvedAt: Date | null;
      executionAttemptedAt: Date | null;
      payload: unknown;
    },
    artistId: string,
    planId: string,
    itemId: string
  ) {
    const payload = existing.payload && typeof existing.payload === "object" && !Array.isArray(existing.payload)
      ? existing.payload as Record<string, unknown>
      : {};
    const sameItem = payload.planId === planId && payload.itemId === itemId && payload.publishes === false && payload.externalWrites === false;
    if (
      existing.artistId !== artistId ||
      existing.actionType !== SOCIAL_WEEKLY_PLAN_APPROVAL_ACTION ||
      existing.status !== "approved" ||
      !existing.approvedAt ||
      existing.executionAttemptedAt ||
      !sameItem
    ) {
      throw new ConflictException("This week is already tied to different work. Nothing was posted.");
    }
  }

  private async saveDraft(
    db: PlanDb,
    artistId: string,
    requestedWeek: string | undefined,
    actor: { label: string; operatorId: string },
    now: Date
  ) {
    const ctx = await this.context(db, artistId, now);
    let week;
    try {
      week = assertSocialDraftWeek(requestedWeek ?? ctx.week.weekStart, now, ctx.timeZone);
    } catch (error) {
      if (error instanceof SocialWeeklyPlanInputError) throw new BadRequestException(error.message);
      throw error;
    }
    const from = new Date(`${bandAddDays(week.weekStart, -2)}T00:00:00.000Z`);
    const to = new Date(`${bandAddDays(week.weekEnd, 40)}T00:00:00.000Z`);
    const [shows, assets] = await Promise.all([
      db.bandEvent.findMany({
        where: { artistId, type: "gig", status: { in: ["confirmed", "completed"] }, startsAt: { gte: from, lt: to } },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
        select: showSelect(artistId)
      }),
      db.socialMediaAsset.findMany({
        where: { artistId, uploadStatus: "ready" },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take: 12,
        select: { id: true, artistId: true, filename: true, kind: true, uploadStatus: true }
      })
    ]);
    const draft = buildSocialWeeklyPlan({
      artistId,
      now,
      voiceKey: ctx.voiceKey,
      timeZone: ctx.timeZone,
      weekStart: week.weekStart,
      shows: shows.map((show) => ({ ...show, venueName: show.venue?.name ?? null })),
      assets,
      undatedConfirmedShows: ctx.undatedConfirmedShows
    });
    const items = {
      version: SOCIAL_WEEKLY_PLAN_VERSION,
      timeZone: draft.timeZone,
      voiceKey: draft.voiceKey,
      undatedConfirmedShows: draft.source.undatedConfirmedShows,
      items: draft.items
    } satisfies Prisma.InputJsonObject;
    const weekStart = socialWeekInstant(draft.weekStart);
    const existing = await db.socialWeeklyPlan.findUnique({
      where: { artistId_weekStart: { artistId, weekStart } }
    });
    if (existing && existing.status !== "drafted") {
      throw new ConflictException("This week is already past draft. Nothing was posted.");
    }
    const row = existing
      ? await db.socialWeeklyPlan.update({ where: { id: existing.id }, data: { items, status: "drafted" } })
      : await db.socialWeeklyPlan.create({ data: { artistId, weekStart, status: "drafted", items } });
    await this.audit.log({
      artistId,
      aggregateType: "SocialWeeklyPlan",
      aggregateId: row.id,
      action: existing ? "social_weekly_plan.draft_refreshed" : "social_weekly_plan.drafted",
      actorLabel: actor.label,
      actorOperatorId: actor.operatorId,
      metadata: {
        weekStart: draft.weekStart,
        itemCount: draft.items.length,
        confirmedShowCount: draft.source.confirmedShowCount,
        assetCount: draft.source.assetCount,
        voiceKey: draft.voiceKey,
        publishes: false,
        externalWrites: false
      }
    }, db);
    return { voiceKey: ctx.voiceKey, timeZone: ctx.timeZone };
  }

  private async prelaunchReportOn(db: PlanDb, artistId: string, now: Date): Promise<PrelaunchAnalyticsReport> {
    const ctx = await this.context(db, artistId, now);
    const rows = await db.socialAnalyticsSnapshot.findMany({
      where: { artistId },
      orderBy: [{ capturedAt: "desc" }, { id: "asc" }],
      take: PRELAUNCH_SNAPSHOT_READ_CAP
    });
    const snapshots = rows.flatMap((row) => {
      const view = presentStoredAnalyticsSnapshot(row, ctx.timeZone);
      return view && view.artistId === artistId ? [{
        platform: view.platform,
        capturedAt: view.capturedAt,
        metrics: view.metrics
      }] : [];
    });
    return buildPrelaunchAnalyticsReport({ voiceKey: ctx.voiceKey, snapshots, metricool: ctx.metricool });
  }

  private async listSnapshotsOn(db: PlanDb, artistId: string, now: Date): Promise<SocialAnalyticsSnapshotList> {
    const ctx = await this.context(db, artistId, now);
    const rows = await db.socialAnalyticsSnapshot.findMany({
      where: { artistId },
      orderBy: [{ capturedAt: "desc" }, { id: "asc" }],
      take: SOCIAL_ANALYTICS_SNAPSHOT_LIST_CAP
    });
    const snapshots = rows.flatMap((row) => {
      const view = presentStoredAnalyticsSnapshot(row, ctx.timeZone);
      return view && view.artistId === artistId ? [view] : [];
    });
    return presentSocialAnalyticsSnapshotList({ artistId, snapshots });
  }

  private async listPlansOn(
    db: PlanDb,
    artistId: string,
    now: Date,
    voiceKey?: SocialVoiceKey,
    timeZone?: string
  ): Promise<SocialWeeklyPlanList> {
    const ctx = voiceKey && timeZone
      ? { voiceKey, timeZone }
      : await this.context(db, artistId, now);
    const rows = await db.socialWeeklyPlan.findMany({
      where: { artistId },
      orderBy: [{ weekStart: "desc" }, { id: "asc" }],
      take: SOCIAL_WEEKLY_PLAN_LIST_CAP
    });
    return presentSocialWeeklyPlanList({
      artistId,
      voiceKey: ctx.voiceKey,
      timeZone: ctx.timeZone,
      now,
      plans: rows.map((row) => presentStoredWeeklyPlan(row)).filter((plan) => plan.artistId === artistId)
    });
  }

  private async context(db: PlanDb, artistId: string, now: Date) {
    const artist = await db.artist.findUnique({ where: { id: artistId }, select: { id: true, name: true, socialMetadata: true } });
    if (!artist || artist.id !== artistId) throw new NotFoundException("Band not found");
    const [voice, upcoming, undatedConfirmedShows] = await Promise.all([
      db.socialVoiceProfile.findUnique({ where: { artistId }, select: { voiceKey: true } }),
      db.bandEvent.findFirst({
        where: { artistId, type: "gig", status: "confirmed", startsAt: { gte: now } },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
        select: { timezone: true }
      }),
      db.bandEvent.count({ where: { artistId, type: "gig", status: "confirmed", startsAt: null } })
    ]);
    const timeZone = bandTimeZone(upcoming?.timezone);
    return {
      voiceKey: resolveWeeklyPlanVoice(voice?.voiceKey, artist.name),
      timeZone,
      week: socialWeekForInstant(now, timeZone),
      undatedConfirmedShows,
      metricool: readMetricoolBandRecord(artist.socialMetadata)
    };
  }
}
