import { BadRequestException, Injectable } from "@nestjs/common";
import {
  enqueueResearchRefreshPayloadSchema,
  isBookingOptedOut,
  isPlaceholderRecipient,
  outboundEmailBatchPayloadSchema,
  researchBookingIntelPayloadSchema,
  venueContactEmailSchema
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { ApprovalStatus } from "../generated/prisma/enums";
import { ApprovalsService } from "../approvals/approvals.service";
import { AuditService } from "../audit/audit.service";
import { providerModes } from "../integrations/build-registry";
import { AdapterRegistryResolver } from "../integrations/adapter-registry.resolver";
import type { StoryboardAdapterRegistry } from "../integrations/adapters/adapter.types";
import { PrismaService } from "../prisma/prisma.service";
import { StoryboardQueueService } from "../queue/storyboard-queue.service";
import { TasksService } from "../tasks/tasks.service";
import type {
  ExecuteCommandBody,
  StructuredCommandIntent
} from "./execute-command.schema";

function norm(s: string) {
  return s.trim().toLowerCase();
}

@Injectable()
export class CommandsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly tasks: TasksService,
    private readonly registryResolver: AdapterRegistryResolver,
    private readonly storyboardQueue: StoryboardQueueService
  ) {}

  async execute(
    artistId: string,
    body: ExecuteCommandBody,
    actorLabel: string,
    actorOperatorId?: string | null
  ): Promise<{
    intent: string;
    dryRun: boolean;
    result: Record<string, unknown>;
    commandRunId: string;
    providerModes?: ReturnType<typeof providerModes>;
  }> {
    const adapters = await this.registryResolver.resolveForArtist(artistId);
    const dryRun = body.dryRun ?? true;
    let intent: string;
    let result: Record<string, unknown>;
    let rawInputForLog: string;
    let extraProviderModes: ReturnType<typeof providerModes> | undefined;

    if (body.intent) {
      rawInputForLog = `[structured:${body.intent}]`;
      const r = await this.runStructuredIntent(
        body.intent,
        artistId,
        actorLabel,
        adapters,
        body.payload,
        actorOperatorId
      );
      intent = r.intent;
      result = r.result;
      if (r.providerModes) {
        extraProviderModes = r.providerModes;
      }
    } else {
      const text = body.text!.trim();
      rawInputForLog = text;
      const r = await this.resolveFromNaturalLanguage(
        artistId,
        text,
        actorLabel,
        adapters,
        actorOperatorId
      );
      intent = r.intent;
      result = r.result;
      if (r.providerModes) {
        extraProviderModes = r.providerModes;
      }
    }

    result = {
      ...result,
      providerModes:
        extraProviderModes ??
        (result["providerModes"] as object) ??
        providerModes(adapters)
    };

    const run = await this.prisma.client.commandRun.create({
      data: {
        artistId,
        rawInput: body.text?.trim() ? body.text.trim() : rawInputForLog,
        intent,
        resolvedAction: result as object,
        dryRun,
        status: "completed"
      }
    });

    await this.audit.log({
      artistId,
      aggregateType: "CommandRun",
      aggregateId: run.id,
      action: "command.executed",
      actorLabel,
      actorOperatorId: actorOperatorId ?? null,
      metadata: { intent, dryRun, structured: Boolean(body.intent) }
    });

    return {
      intent,
      dryRun,
      result,
      commandRunId: run.id,
      providerModes: providerModes(adapters)
    };
  }

  private async runStructuredIntent(
    intent: StructuredCommandIntent,
    artistId: string,
    actorLabel: string,
    adapters: StoryboardAdapterRegistry,
    payload?: Record<string, unknown>,
    actorOperatorId?: string | null
  ): Promise<{
    intent: string;
    result: Record<string, unknown>;
    providerModes?: ReturnType<typeof providerModes>;
  }> {
    switch (intent) {
      case "list_pending_approvals":
        return this.runListPendingApprovals(artistId);
      case "list_overdue_tasks":
        return this.runListOverdueTasks(artistId);
      case "list_stale_followups":
        return this.runListStaleFollowups(artistId, payload);
      case "booking_pipeline_health":
        return this.runBookingPipelineHealth(artistId);
      case "draft_venue_outreach":
        return this.runDraftVenueOutreach(
          artistId,
          actorLabel,
          adapters,
          actorOperatorId
        );
      case "rank_venues_by_fit":
        return this.runRankVenuesByFit(artistId, adapters);
      case "draft_release_checklist":
        return this.runDraftReleaseChecklist(artistId, actorOperatorId);
      case "research_booking_intel":
        return this.runResearchBookingIntel(artistId, adapters, payload);
      case "enqueue_research_refresh": {
        const parsed = enqueueResearchRefreshPayloadSchema.safeParse(
          payload ?? {}
        );
        const city = parsed.success ? parsed.data.city : undefined;
        await this.storyboardQueue.enqueueResearchRefresh(artistId, city);
        return {
          intent: "enqueue_research_refresh",
          result: {
            queued: true,
            city: city ?? null,
            note:
              "Enqueued research.refresh on storyboard-enrichment when Redis is available."
          },
          providerModes: providerModes(adapters)
        };
      }
      default: {
        const _exhaustive: never = intent;
        return _exhaustive;
      }
    }
  }

  private async runListPendingApprovals(artistId: string) {
    const pending = await this.approvals.pending(artistId);
    return {
      intent: "list_pending_approvals",
      result: { pendingApprovals: pending, count: pending.length }
    };
  }

  private async runListOverdueTasks(artistId: string) {
    const overdue = await this.tasks.overdueByDueDate(artistId);
    return {
      intent: "list_overdue_tasks",
      result: { overdueTasks: overdue, count: overdue.length }
    };
  }

  private async runListStaleFollowups(
    artistId: string,
    payload?: Record<string, unknown>
  ) {
    const raw = payload?.["days"];
    const days =
      typeof raw === "number" && Number.isFinite(raw)
        ? Math.min(365, Math.max(1, Math.trunc(raw)))
        : 7;
    const stale = await this.tasks.followUpsOlderThan(artistId, days);
    return {
      intent: "list_stale_followups",
      result: { staleFollowUps: stale, count: stale.length, days }
    };
  }

  private async runBookingPipelineHealth(artistId: string) {
    const opps = await this.prisma.client.bookingOpportunity.findMany({
      where: { artistId }
    });
    const counts: Record<string, number> = {};
    for (const o of opps) {
      counts[o.stage] = (counts[o.stage] ?? 0) + 1;
    }
    return {
      intent: "booking_pipeline_health",
      result: { stageCounts: counts, total: opps.length }
    };
  }

  private async *rankedOutreachVenues(tx: Prisma.TransactionClient, artistId: string) {
    const pageSize = 50;
    for (let skip = 0; ; skip += pageSize) {
      const venues = await tx.venue.findMany({
        where: { artistId },
        orderBy: [{ fitScore: "desc" }, { updatedAt: "desc" }, { id: "asc" }],
        skip, take: pageSize,
        select: {
          id: true, name: true, doNotContact: true,
          contacts: { where: { artistId }, orderBy: { createdAt: "asc" }, select: { id: true, email: true } }
        }
      });
      yield* venues;
      if (venues.length < pageSize) return;
    }
  }

  private async runDraftVenueOutreach(
    artistId: string,
    actorLabel: string,
    adapters: StoryboardAdapterRegistry,
    actorOperatorId?: string | null
  ) {
    const createdIds: string[] = [];
    const result = await this.prisma.client.$transaction(async tx => {
      // A second confirmation must see the first pending batch before choosing recipients.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`venue-outreach:${artistId}`}, 0))`;
      return this.prepareVenueOutreach(tx, createdIds, artistId, actorLabel, actorOperatorId);
    });
    if (createdIds.length) {
      this.approvals.notifyCreatedApprovals(artistId, createdIds);
      this.approvals.recordFirstDraft(artistId, "first_booking_draft", actorOperatorId);
    }
    return { intent: "draft_venue_outreach", result: { ...result, gmailModeAtProposal: adapters.gmail.mode } };
  }

  private async prepareVenueOutreach(
    tx: Prisma.TransactionClient, createdIds: string[], artistId: string, actorLabel: string, actorOperatorId?: string | null
  ) {
    const pending = await tx.approvalRequest.findMany({
      where: {
        artistId, actionType: "outbound_email_batch", status: ApprovalStatus.pending,
        payload: { path: ["proposedInCommand"], equals: true }
      },
      select: { payload: true }
    });
    const pendingRecipients = new Map<string, Set<string>>();
    const blockedVenues = new Set<string>();
    for (const { payload } of pending) {
      const batch = outboundEmailBatchPayloadSchema.safeParse(payload);
      if (!batch.success) continue;
      // A single placeholder blocks the entire approval, including its real recipients.
      const blocked = batch.data.drafts.some(d => isPlaceholderRecipient(d.message.to));
      for (const { venueId, message } of batch.data.drafts) {
        if (!venueId) continue;
        if (blocked) {
          blockedVenues.add(venueId);
          continue;
        }
        const recipients = pendingRecipients.get(venueId) ?? new Set<string>();
        recipients.add(norm(message.to));
        pendingRecipients.set(venueId, recipients);
      }
    }
    const drafts: {
      venueId: string;
      message: { to: string; subject: string; body: string };
    }[] = [];
    const draftPreviews: { venueId: string; subject: string; preview: string }[] =
      [];
    const draftedNames: string[] = [];
    const skippedVenues: { venueId: string; name: string; contactId: string | null }[] = [];
    const alreadyWaiting: string[] = [];
    const outdated: string[] = [];
    const blocked: string[] = [];
    const excluded: string[] = [];
    const optOuts = await tx.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } });
    for await (const v of this.rankedOutreachVenues(tx, artistId)) {
      if (blockedVenues.has(v.id)) blocked.push(v.name);
      if (v.doNotContact) {
        excluded.push(`${v.name} is marked do not contact.`);
        continue;
      }
      const to = v.contacts.map(contact => contact.email?.trim()).find(email => venueContactEmailSchema.safeParse(email).success);
      if (!to) {
        skippedVenues.push({ venueId: v.id, name: v.name, contactId: v.contacts[0]?.id ?? null });
        continue;
      }
      if (isBookingOptedOut(to, optOuts)) {
        excluded.push(`The contact for ${v.name} opted out of booking email.`);
        continue;
      }
      const recipients = pendingRecipients.get(v.id);
      const currentPending = recipients?.has(norm(to));
      if (recipients && (!currentPending || recipients.size > 1)) outdated.push(v.name);
      if (currentPending) {
        alreadyWaiting.push(v.name);
        continue;
      }
      const subject = `Show inquiry for ${v.name}`;
      const body = `Hi, we're routing dates through BandDuder. Interested in ${v.name} for a future date. Can we grab 15 minutes?\n\n${actorLabel}`;
      const preview = `To: ${to}\nSubject: ${subject}\n\n${body}`;
      drafts.push({
        venueId: v.id,
        message: { to, subject, body }
      });
      draftedNames.push(v.name);
      draftPreviews.push({ venueId: v.id, subject, preview });
      if (drafts.length === 3) break;
    }
    const [approval] = drafts.length ? await this.approvals.createMany(artistId, [{
      title: "Draft outreach emails (do not send)",
      actionType: "outbound_email_batch",
      payload: {
        drafts,
        provider: "gmail",
        proposedInCommand: true
      },
      proposedBy: actorLabel,
      status: ApprovalStatus.pending,
      actorOperatorId: actorOperatorId ?? null
    }], { tx, collectCreatedIds: createdIds }) : [];

    const names = new Intl.ListFormat("en");
    const note = [
      approval
        ? `${drafts.length === 1 ? "1 draft is" : `${drafts.length} drafts are`} waiting in Approvals for ${names.format(draftedNames)}.`
        : "No drafts were prepared.",
      !drafts.length && !skippedVenues.length && !alreadyWaiting.length && !excluded.length && "This band has no venues yet. Add a venue, then ask again.",
      skippedVenues.length > 0 && `I left out ${names.format(skippedVenues.map(v => v.name))}. ${skippedVenues.length === 1 ? "It needs" : "They need"} a valid contact email in Contacts.`,
      ...excluded,
      alreadyWaiting.length > 0 && `${names.format(alreadyWaiting)} already ${alreadyWaiting.length === 1 ? "has a draft" : "have drafts"} in Approvals.`,
      outdated.length > 0 && `An older draft for ${names.format(outdated)} uses a different email address. Check it in Approvals before approving.`,
      blocked.length > 0 && `An older batch for ${names.format(blocked)} is blocked by a placeholder address. Reject that batch in Approvals.`,
      approval && "Nothing is emailed until you approve."
    ].filter(Boolean).join("\n\n");
    return { draftPreviews, skippedVenues, approvalId: approval?.id ?? null, note };
  }

  private async runRankVenuesByFit(
    artistId: string,
    adapters: StoryboardAdapterRegistry
  ) {
    const venues = await this.prisma.client.venue.findMany({
      where: { artistId }
    });
    const ranked = [...venues].sort(
      (a, b) => (b.fitScore ?? 0) - (a.fitScore ?? 0)
    );
    return {
      intent: "rank_venues_by_fit",
      result: {
        rankedVenues: ranked.map((v) => ({
          id: v.id,
          name: v.name,
          city: v.city,
          fitScore: v.fitScore,
          driveMinutesFromBase: v.driveMinutesFromBase
        })),
        providerModes: providerModes(adapters),
        note:
          "Ranking orders only artist-owned CRM venues by fitScore. Use Find shows for Ticketmaster or manual market prospecting."
      }
    };
  }

  private async runResearchBookingIntel(
    artistId: string,
    adapters: StoryboardAdapterRegistry,
    payload?: Record<string, unknown>
  ) {
    const parsed = researchBookingIntelPayloadSchema.safeParse(payload ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const artist = await this.prisma.client.artist.findUniqueOrThrow({
      where: { id: artistId }
    });
    const city = parsed.data.city?.trim() || null;
    const bandsintownConfigured = adapters.bandsintown.mode === "real";
    const ticketmasterConfigured = adapters.ticketmaster.mode === "real";

    let bandsintownArtist: Awaited<
      ReturnType<StoryboardAdapterRegistry["bandsintown"]["resolveArtist"]>
    > | null = null;
    let bandsintownUpcomingEvents: Awaited<
      ReturnType<StoryboardAdapterRegistry["bandsintown"]["listUpcomingEvents"]>
    > = [];
    if (bandsintownConfigured) {
      const resolved = await adapters.bandsintown.resolveArtist(artist.name);
      bandsintownArtist = resolved;
      bandsintownUpcomingEvents = resolved
        ? await adapters.bandsintown.listUpcomingEvents(resolved.name)
        : await adapters.bandsintown.listUpcomingEvents(artist.name);
    }

    let ticketmasterVenues: Awaited<
      ReturnType<StoryboardAdapterRegistry["ticketmaster"]["searchVenues"]>
    > = [];
    let ticketmasterEvents: Awaited<
      ReturnType<StoryboardAdapterRegistry["ticketmaster"]["searchEvents"]>
    > = [];
    if (ticketmasterConfigured && city) {
      ticketmasterVenues = await adapters.ticketmaster.searchVenues(city, {
        size: 8
      });
      ticketmasterEvents = await adapters.ticketmaster.searchEvents(city, {
        size: 8
      });
    }

    const notes: string[] = [];
    if (bandsintownConfigured) {
      notes.push(
        "Bandsintown is limited to the active BandDuder artist's own event context."
      );
    } else {
      notes.push(
        "Bandsintown is not configured. No synthetic artist tour dates are shown."
      );
    }
    if (!ticketmasterConfigured) {
      notes.push(
        "Ticketmaster is not configured. Add prospects from Find shows or manually; no synthetic market leads are shown."
      );
    } else if (!city) {
      notes.push("Ticketmaster market discovery requires an explicit city.");
    } else {
      notes.push("Ticketmaster supplies market discovery for the requested city.");
    }

    return {
      intent: "research_booking_intel",
      result: {
        city,
        mode: ticketmasterConfigured && city ? "ticketmaster" : "manual",
        bandsintownArtist,
        bandsintownUpcomingEvents,
        ticketmasterVenues,
        ticketmasterEvents,
        note: notes.join(" "),
        providerModes: providerModes(adapters)
      },
      providerModes: providerModes(adapters)
    };
  }

  private async runDraftReleaseChecklist(
    artistId: string,
    actorOperatorId?: string | null
  ) {
    const steps = [
      "Confirm distributor upload date",
      "Prep social grid + draft posts",
      "Book listening session or live Q&A",
      "Update pitch sheet for promoters"
    ];
    const approval = await this.approvals.create(artistId, {
      title: "Release planning checklist (draft)",
      actionType: "release_checklist_draft",
      payload: { steps, dryRun: true },
      proposedBy: "command-bar",
      status: ApprovalStatus.pending,
      actorOperatorId: actorOperatorId ?? null
    });
    return {
      intent: "draft_release_checklist",
      result: { steps, approvalId: approval.id }
    };
  }

  private async resolveFromNaturalLanguage(
    artistId: string,
    rawInput: string,
    actorLabel: string,
    adapters: StoryboardAdapterRegistry,
    actorOperatorId?: string | null
  ): Promise<{
    intent: string;
    result: Record<string, unknown>;
    providerModes?: ReturnType<typeof providerModes>;
  }> {
    const text = norm(rawInput);

    if (
      text.includes("approval") ||
      text.includes("needs approval") ||
      text.includes("approve today")
    ) {
      return this.runListPendingApprovals(artistId);
    }

    if (
      text.includes("overdue") ||
      text.includes("follow up") ||
      text.includes("follow-up")
    ) {
      if (text.includes("7") || text.includes("seven")) {
        const stale = await this.tasks.followUpsOlderThan(artistId, 7);
        return {
          intent: "list_stale_followups",
          result: { staleFollowUps: stale, count: stale.length, days: 7 }
        };
      }
      return this.runListOverdueTasks(artistId);
    }

    if (
      text.includes("pipeline") ||
      text.includes("booking health") ||
      text.includes("summarize booking")
    ) {
      return this.runBookingPipelineHealth(artistId);
    }

    if (
      text.includes("draft") &&
      (text.includes("email") ||
        text.includes("outreach") ||
        text.includes("venue"))
    ) {
      return this.runDraftVenueOutreach(
        artistId,
        actorLabel,
        adapters,
        actorOperatorId
      );
    }

    if (
      text.includes("venue") &&
      (text.includes("rank") ||
        text.includes("fit") ||
        text.includes("driving") ||
        text.includes("distance"))
    ) {
      return this.runRankVenuesByFit(artistId, adapters);
    }

    if (text.includes("release") && text.includes("checklist")) {
      return this.runDraftReleaseChecklist(artistId, actorOperatorId);
    }

    if (
      text.includes("enqueue") &&
      (text.includes("research") || text.includes("refresh"))
    ) {
      return this.runStructuredIntent(
        "enqueue_research_refresh",
        artistId,
        actorLabel,
        adapters,
        {},
        actorOperatorId
      );
    }

    if (
      text.includes("research") ||
      text.includes("bandsintown") ||
      text.includes("ticketmaster") ||
      text.includes("show calendar") ||
      text.includes("events in")
    ) {
      return this.runResearchBookingIntel(artistId, adapters, undefined);
    }

    return {
      intent: "unknown",
      result: { message: "No matching intent." }
    };
  }
}
