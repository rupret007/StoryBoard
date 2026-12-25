import { BadRequestException, Injectable } from "@nestjs/common";
import {
  SHORT_NOTICE_BODY,
  SHORT_NOTICE_SUBJECT,
  bandToday,
  defaultPreferredShowDays,
  sameMarket,
  shortNoticeCampaignName,
  shortNoticeFollowUpDays,
  shortNoticeWindow,
  type ShortNoticeCreateInput
} from "@storyboard/shared";
import { AuditService } from "../audit/audit.service";
import { BookingCampaignDeliveryMode, BookingCampaignRecipientStatus, BookingCampaignStatus, BookingProspectStatus } from "../generated/prisma/enums";
import { PrismaService } from "../prisma/prisma.service";
import { venueTimeZone } from "../venues/venue-contact-history";
import { BookingCampaignsService } from "./booking-campaigns.service";
import { bandOpenDates } from "./open-dates";

const OPEN_PITCH = [BookingCampaignRecipientStatus.approval_requested, BookingCampaignRecipientStatus.drafted, BookingCampaignRecipientStatus.sent];

/**
 * Short-notice pushes: the band's open nights in the next few weeks and the
 * venues in one market that can take a pitch. Creating one makes a draft-only
 * campaign; an owner still prepares and approves every email.
 */
@Injectable()
export class ShortNoticeService {
  constructor(private readonly prisma: PrismaService, private readonly campaigns: BookingCampaignsService, private readonly audit: AuditService) {}

  private async weekdays(artistId: string) {
    const db = this.prisma.client;
    const [rules, profile] = await Promise.all([
      db.bandBookingRules.findUnique({ where: { artistId }, select: { preferredNights: true } }),
      db.artistBookingProfile.findUnique({ where: { artistId }, select: { preferredShowDays: true } })
    ]);
    if (rules?.preferredNights.length) return rules.preferredNights;
    if (profile?.preferredShowDays.length) return profile.preferredShowDays;
    return [...defaultPreferredShowDays];
  }

  async preview(artistId: string, query: { city?: string | undefined; weeks: number }) {
    const db = this.prisma.client;
    const now = new Date();
    const zone = await venueTimeZone(db, artistId);
    const window = shortNoticeWindow(bandToday(now, zone), query.weeks);
    const weekdays = await this.weekdays(artistId);
    const [dates, prospects] = await Promise.all([
      bandOpenDates(db, artistId, { now, timezone: zone, weekdays, days: window.days, limit: 6 }),
      db.bookingProspect.findMany({
        where: { artistId, status: BookingProspectStatus.qualified, contactId: { not: null }, contact: { email: { not: null } }, OR: [{ venueId: null }, { venue: { doNotContact: false } }] },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: 500,
        select: {
          id: true, name: true, city: true, contactId: true,
          venue: { select: { city: true } },
          campaignRecipients: { where: { status: { in: OPEN_PITCH }, campaign: { artistId } }, select: { id: true }, take: 1 }
        }
      })
    ]);
    const markets = new Map<string, number>();
    for (const prospect of prospects) {
      const city = (prospect.city ?? prospect.venue?.city ?? "").trim();
      if (city) markets.set(city, (markets.get(city) ?? 0) + 1);
    }
    const inMarket = prospects.filter((prospect) => query.city !== undefined && sameMarket(prospect.city ?? prospect.venue?.city, query.city));
    return {
      window: { start: window.start, end: window.end }, dates, weekdays, followUpDays: shortNoticeFollowUpDays(query.weeks),
      venues: inMarket.map((prospect) => ({ prospectId: prospect.id, name: prospect.name, city: prospect.city ?? prospect.venue?.city ?? null, inOpenPitch: prospect.campaignRecipients.length > 0 })),
      markets: [...markets].map(([city, count]) => ({ city, venues: count })).sort((a, b) => b.venues - a.venues || a.city.localeCompare(b.city)),
      /** Internal only: the controller never returns this. */
      contacts: new Map(inMarket.map((prospect) => [prospect.id, prospect.contactId]))
    };
  }

  async create(artistId: string, input: ShortNoticeCreateInput, actor: { actorLabel: string; actorOperatorId: string }) {
    const preview = await this.preview(artistId, input);
    if (!preview.dates.length) throw new BadRequestException("No open nights in that window. Check the calendar or pick more weeks.");
    const chosen = [...new Set(input.prospectIds)];
    const eligible = new Map(preview.venues.map((venue) => [venue.prospectId, venue]));
    const missing = chosen.filter((id) => !eligible.has(id));
    if (missing.length) throw new BadRequestException(`Pick qualified ${input.city} venues with a booking email that are not marked do not contact.`);
    const draft = {
      name: shortNoticeCampaignName(input.city.trim(), preview.dates),
      subjectTemplate: SHORT_NOTICE_SUBJECT,
      bodyTemplate: SHORT_NOTICE_BODY,
      defaultFollowUpDays: preview.followUpDays,
      deliveryMode: BookingCampaignDeliveryMode.draft_only
    };
    const dateWindowStart = `${preview.window.start}T00:00:00.000Z`;
    const dateWindowEnd = `${preview.window.end}T23:59:59.000Z`;
    // One transaction, so a venue that cannot be added leaves no half-made draft.
    // The lock makes a double tap or a retry find the draft the first one saved.
    const campaignId = await this.prisma.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["short-notice", artistId])}, 0))`;
      const drafts = await tx.bookingCampaign.findMany({
        where: {
          artistId, ...draft, status: BookingCampaignStatus.draft, approvalRequestId: null,
          dateWindowStart: new Date(dateWindowStart), dateWindowEnd: new Date(dateWindowEnd)
        },
        orderBy: { createdAt: "asc" },
        select: { id: true, recipients: { select: { prospectId: true, contactId: true, status: true } } }
      });
      const same = drafts.find(({ recipients }) => recipients.length === chosen.length && recipients.every((row) =>
        chosen.includes(row.prospectId) && row.contactId === preview.contacts.get(row.prospectId) && row.status === BookingCampaignRecipientStatus.ready));
      if (same) return same.id;
      const campaign = await this.campaigns.create(artistId, { ...draft, dateWindowStart, dateWindowEnd }, actor.actorLabel, actor.actorOperatorId, tx);
      for (const prospectId of chosen) {
        await this.campaigns.addRecipient(artistId, campaign.id, { prospectId, contactId: preview.contacts.get(prospectId) ?? null }, actor.actorLabel, actor.actorOperatorId, tx);
      }
      await this.audit.log({
        artistId, aggregateType: "BookingCampaign", aggregateId: campaign.id, action: "booking_campaign.short_notice_created", actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
        metadata: { weeks: input.weeks, dates: preview.dates.length, venues: chosen.length, alreadyPitched: chosen.filter((id) => eligible.get(id)?.inOpenPitch).length }
      }, tx);
      return campaign.id;
    }, { maxWait: 10_000, timeout: 30_000 });
    return { campaign: await this.campaigns.get(artistId, campaignId), dates: preview.dates, followUpDays: preview.followUpDays };
  }
}
