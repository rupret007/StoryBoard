import { describeTaskDueDate, formatSetlistDuration, isShowAdvanceTask, isTaskOverdueByUtcDay, openAdvanceJobsLabel, showAdvanceGapTitles, summarizeSetlist } from "@storyboard/shared";

const DAY_MS = 24 * 60 * 60 * 1000;

export type ShowReadinessGap = {
  code: string;
  category: "people" | "schedule" | "contacts" | "deal" | "advance" | "performance";
  severity: "low" | "med" | "high";
  title: string;
  detail: string;
  nextAction: string;
  evidenceIds: string[];
};

export type ShowReadiness = {
  eventId: string;
  title: string;
  startsAt: string | null;
  daysUntil: number | null;
  score: number;
  status: "ready" | "attention" | "not_ready" | "blocked";
  confidence: number;
  confidenceLabel: "low" | "medium" | "high";
  observedAt: string;
  headline: string;
  nextAction: string | null;
  categories: { category: ShowReadinessGap["category"]; score: number; maxScore: number; detail: string }[];
  gaps: ShowReadinessGap[];
  evidenceIds: string[];
};

export type ShowReadinessInput = {
  id: string;
  title: string;
  startsAt: Date | null;
  venueId?: string | null;
  locationName?: string | null;
  contactId?: string | null;
  loadInAt?: Date | null;
  soundcheckAt?: Date | null;
  doorsAt?: Date | null;
  setAt?: Date | null;
  curfewAt?: Date | null;
  productionNotes?: string | null;
  stagePlotUrl?: string | null;
  inputListUrl?: string | null;
  techRiderUrl?: string | null;
  guaranteeMinor?: number | null;
  depositMinor?: number | null;
  currency?: string;
  participants: { id: string; bandMemberId: string; response: string }[];
  tasks: { id: string; title: string; status: string; dueAt: Date | null; ownerLabel?: string | null }[];
  setlist?: { id: string; items: { id: string; itemType?: string; label?: string | null; song?: { id?: string; title?: string; durationSeconds?: number | null } | null }[] } | null;
  deals: {
    id: string;
    status: string;
    title?: string;
    offerAmountMinor?: number | null;
    depositMinor?: number | null;
    buyerName?: string | null;
    buyerEmail?: string | null;
    agreements?: { id: string; status: string }[];
    invoices?: { id: string; totalMinor: number; paidMinor: number; status: string }[];
  }[];
  invoices: { id: string; totalMinor: number; paidMinor: number; status: string }[];
};

function unique(items: string[]) { return [...new Set(items)]; }

function severity(daysUntil: number | null, base: "low" | "med" | "high" = "med"): "low" | "med" | "high" {
  if (base === "high" || (daysUntil !== null && daysUntil <= 7)) return "high";
  if (base === "med" || (daysUntil !== null && daysUntil <= 30)) return "med";
  return "low";
}

export function deterministicShowReadiness(event: ShowReadinessInput, activeMembers: { id: string; name?: string }[], now = new Date(), inactivePeople = 0): ShowReadiness {
  const daysUntil = event.startsAt ? Math.ceil((event.startsAt.getTime() - now.getTime()) / DAY_MS) : null;
  const gaps: ShowReadinessGap[] = [];
  const addGap = (gap: Omit<ShowReadinessGap, "severity"> & { severity?: "low" | "med" | "high" }) => gaps.push({ ...gap, severity: gap.severity ?? severity(daysUntil) });
  const categories: ShowReadiness["categories"] = [];

  const responseByMember = new Map(event.participants.map((participant) => [participant.bandMemberId, participant]));
  const unavailable = activeMembers.filter((member) => responseByMember.get(member.id)?.response === "unavailable");
  const tentative = activeMembers.filter((member) => responseByMember.get(member.id)?.response === "tentative");
  const unknown = activeMembers.filter((member) => !responseByMember.has(member.id) || responseByMember.get(member.id)?.response === "unknown");
  let peopleScore = 0;
  if (activeMembers.length) {
    const points = activeMembers.reduce((sum, member) => {
      const response = responseByMember.get(member.id)?.response;
      return sum + (response === "available" ? 1 : response === "tentative" ? 0.5 : 0);
    }, 0);
    peopleScore = Math.round((points / activeMembers.length) * 25);
  }
  if (!activeMembers.length && inactivePeople) addGap({ code: "lineup_all_inactive", category: "people", severity: "high", title: "Everyone is inactive", detail: "Everyone on the band profile is marked inactive.", nextAction: "Open Band profile and tap Reactivate for each person who plays. Then come back to Shows to record who is available.", evidenceIds: [event.id] });
  else if (!activeMembers.length) addGap({ code: "no_active_lineup", category: "people", severity: "high", title: "No bandmates yet", detail: "The band profile doesn’t list anyone yet.", nextAction: "Open Band profile and add each person who plays. Then come back to Shows to record who is available.", evidenceIds: [event.id] });
  if (unavailable.length) addGap({ code: "member_unavailable", category: "people", severity: "high", title: "Someone can’t play", detail: `${unavailable.length} bandmate${unavailable.length === 1 ? "" : "s"} can’t make this show.`, nextAction: "Find someone to fill in, or change the date with the venue.", evidenceIds: unique([event.id, ...unavailable.flatMap((member) => responseByMember.get(member.id) ? [responseByMember.get(member.id)!.id, member.id] : [member.id])]) });
  const waiting = unknown.length + tentative.length;
  if (waiting) addGap({ code: "availability_unresolved", category: "people", title: "Still waiting on the lineup", detail: `${waiting} ${waiting === 1 ? "bandmate hasn’t answered or isn’t" : "bandmates haven’t answered or aren’t"} sure yet.`, nextAction: "Ask anyone who hasn’t answered or isn’t sure if they can play, then save their availability.", evidenceIds: unique([event.id, ...unknown.map((member) => member.id), ...tentative.map((member) => member.id)]) });
  categories.push({ category: "people", score: peopleScore, maxScore: 25, detail: `${activeMembers.length - unknown.length - tentative.length - unavailable.length}/${activeMembers.length} active members are recorded available.` });

  const advanceTasks = event.tasks.filter(isShowAdvanceTask);
  const titles = showAdvanceGapTitles(event, advanceTasks.length);
  let scheduleScore = 0;
  if (event.startsAt) scheduleScore += 5;
  else addGap({ code: "start_missing", category: "schedule", severity: "high", title: "No show date yet", detail: "The show needs a date and start time.", nextAction: "Record the confirmed show date and time.", evidenceIds: [event.id] });
  if (!titles.location) scheduleScore += 5;
  else addGap({ code: "location_missing", category: "schedule", title: titles.location, detail: "The show doesn’t list a venue or meeting place.", nextAction: "Attach the venue or record the event location.", evidenceIds: [event.id] });
  if (!titles.setTime) scheduleScore += 4;
  else addGap({ code: "set_time_missing", category: "schedule", title: titles.setTime, detail: "The schedule doesn’t say when you go on.", nextAction: "Ask the venue for your set time, then add it here.", evidenceIds: [event.id] });
  if (event.loadInAt) scheduleScore += 2;
  if (event.soundcheckAt) scheduleScore += 2;
  if (event.doorsAt || event.curfewAt) scheduleScore += 2;
  if (titles.arrival) addGap({ code: "arrival_schedule_missing", category: "schedule", title: titles.arrival, detail: "The schedule has no time for load-in or soundcheck.", nextAction: "Ask the venue when to load in and soundcheck, then add the times.", evidenceIds: [event.id] });
  categories.push({ category: "schedule", score: scheduleScore, maxScore: 20, detail: `${scheduleScore}/20 timing and location points are recorded.` });

  const deals = [...event.deals].sort((a, b) => a.id.localeCompare(b.id));
  const buyerEvidence = deals.find((deal) => deal.buyerName || deal.buyerEmail);
  const contactScore = event.contactId ? 10 : buyerEvidence ? 5 : 0;
  if (titles.contact) addGap({ code: "day_of_contact_missing", category: "contacts", title: titles.contact, detail: buyerEvidence ? "The buyer is listed, but the show-day contact is blank." : "The show doesn’t list anyone to call on the day.", nextAction: "Add the person to call on show day.", evidenceIds: unique([event.id, ...(buyerEvidence ? [buyerEvidence.id] : [])]) });
  categories.push({ category: "contacts", score: contactScore, maxScore: 10, detail: event.contactId ? "An event contact is attached." : buyerEvidence ? "Buyer details are partial contact coverage." : "No contact is attached." });

  const acceptedDeals = deals.filter((deal) => ["accepted", "completed"].includes(deal.status));
  const allInvoices = [...event.invoices, ...deals.flatMap((deal) => deal.invoices ?? [])].filter((invoice, index, rows) => rows.findIndex((candidate) => candidate.id === invoice.id) === index);
  const expectedDeposit = Math.max(event.depositMinor ?? 0, ...deals.map((deal) => deal.depositMinor ?? 0), 0);
  const paid = allInvoices.reduce((sum, invoice) => sum + invoice.paidMinor, 0);
  let dealScore = 0;
  if (acceptedDeals.length) dealScore += 8;
  else addGap({ code: "deal_not_accepted", category: "deal", title: "No accepted deal yet", detail: "None of the deals for this show are marked accepted.", nextAction: "Save the fee and terms you agreed, then mark the deal accepted.", evidenceIds: unique([event.id, ...deals.map((deal) => deal.id)]) });
  // A show guarantee can stand in for one deal, but cannot identify the fee for each of several deals.
  const multiple = acceptedDeals.length > 1;
  const missingFees = acceptedDeals.filter((deal) => deal.offerAmountMinor == null);
  const unsigned = acceptedDeals.filter((deal) => !deal.agreements?.some((agreement) => agreement.status === "signed"));
  const dealNames = (rows: typeof acceptedDeals) => rows.map((deal) => deal.title?.trim() || deal.id).join(", ");

  const guaranteeCoversFee = !multiple && event.guaranteeMinor != null;
  if (guaranteeCoversFee || (acceptedDeals.length > 0 && missingFees.length === 0)) dealScore += 4;
  else addGap({
    code: "fee_missing", category: "deal", title: "No fee yet",
    detail: multiple ? `Missing fee for ${dealNames(missingFees)}.` : "The show doesn’t say what the band will earn.",
    nextAction: multiple ? `Record the fee or unpaid terms for ${dealNames(missingFees)}.` : "Add what the show pays, or note that it is unpaid.",
    evidenceIds: unique([event.id, ...missingFees.map((deal) => deal.id)])
  });
  if (acceptedDeals.length && !unsigned.length) dealScore += 4;
  else addGap({
    code: "agreement_unsigned", category: "deal", title: "No signed agreement yet",
    detail: multiple ? `No signed agreement on file for ${dealNames(unsigned)}.` : "No agreement is marked as signed for this show.",
    nextAction: multiple ? `Check and record the signature for ${dealNames(unsigned)}.` : "Check whether the agreement is signed, then record it.",
    evidenceIds: unique([event.id, ...unsigned.flatMap((deal) => [deal.id, ...(deal.agreements ?? []).map((agreement) => agreement.id)])])
  });
  if (expectedDeposit <= 0 || paid >= expectedDeposit) dealScore += 4;
  else addGap({ code: "deposit_unpaid", category: "deal", severity: severity(daysUntil, daysUntil !== null && daysUntil <= 14 ? "high" : "med"), title: "Deposit still due", detail: `${event.currency ?? "USD"} ${((expectedDeposit - paid) / 100).toFixed(2)} is still due on the deposit.`, nextAction: "Check whether the deposit came in. Record it, or draft a reminder.", evidenceIds: unique([event.id, ...allInvoices.map((invoice) => invoice.id)]) });
  categories.push({ category: "deal", score: dealScore, maxScore: 20, detail: `${dealScore}/20 deal, agreement, and deposit points are satisfied.` });

  const openJobs = advanceTasks.filter((task) => task.status !== "done");
  const completedCount = advanceTasks.length - openJobs.length;
  const overdueAdvance = openJobs.filter((task) => isTaskOverdueByUtcDay(task.dueAt, now));
  const advanceScore = advanceTasks.length ? Math.round((completedCount / advanceTasks.length) * 15) : 0;
  if (titles.checklist) addGap({ code: "advance_missing", category: "advance", title: titles.checklist, detail: "There are no advance jobs for this show yet.", nextAction: "Make the advance checklist, then give each job a person and a date.", evidenceIds: [event.id] });
  if (overdueAdvance.length) addGap({ code: "advance_overdue", category: "advance", severity: "high", title: "Late advance jobs", detail: `${overdueAdvance.length} advance job${overdueAdvance.length === 1 ? " is" : "s are"} past due.`, nextAction: "Finish each overdue job, move its date, or say what is holding it up.", evidenceIds: unique([event.id, ...overdueAdvance.map((task) => task.id)]) });
  categories.push({ category: "advance", score: advanceScore, maxScore: 15, detail: `${completedCount}/${advanceTasks.length} advance tasks are complete.` });

  let performanceScore = 0;
  const setlistSummary = event.setlist ? summarizeSetlist(event.setlist.items) : null;
  if (setlistSummary?.songCount) {
    performanceScore += 3;
    if (setlistSummary.timingStatus === "timed") performanceScore += 2;
    else addGap({ code: "setlist_duration_incomplete", category: "performance", title: "Missing song lengths", detail: `${setlistSummary.unknownDurationSongCount} song${setlistSummary.unknownDurationSongCount === 1 ? " needs" : "s need"} a length. Timed songs total ${formatSetlistDuration(setlistSummary.totalSongDurationSeconds)}, excluding breaks.`, nextAction: "Add a length to every song so you know how long the set runs.", evidenceIds: unique([event.id, event.setlist!.id, ...event.setlist!.items.map((item) => item.id)]) });
  } else addGap({ code: "setlist_missing", category: "performance", title: event.setlist ? "No songs on the setlist" : "No setlist yet", detail: event.setlist ? "The setlist for this show has no songs yet." : "This show doesn’t have a setlist yet.", nextAction: "Choose a setlist and check how long it runs.", evidenceIds: unique([event.id, ...(event.setlist ? [event.setlist.id] : [])]) });
  if (event.productionNotes || event.stagePlotUrl || event.inputListUrl || event.techRiderUrl) performanceScore += 5;
  else addGap({ code: "production_details_missing", category: "performance", title: "No stage details yet", detail: "The show has no stage notes, stage plot, input list or tech rider.", nextAction: "Add what you need on stage for this show.", evidenceIds: [event.id] });
  categories.push({ category: "performance", score: performanceScore, maxScore: 10, detail: setlistSummary?.songCount ? `${performanceScore}/10 performance points are recorded; ${setlistSummary.durationLabel}.` : `${performanceScore}/10 setlist and production points are recorded.` });

  const score = categories.reduce((sum, category) => sum + category.score, 0);
  const blocked = !event.startsAt || unavailable.length > 0;
  const highRisk = gaps.some((gap) => gap.severity === "high");
  const status: ShowReadiness["status"] = blocked ? "blocked" : score < 60 || (highRisk && daysUntil !== null && daysUntil <= 7) ? "not_ready" : score < 85 || gaps.length ? "attention" : "ready";
  const coverageSignals = [
    activeMembers.length > 0,
    Boolean(event.startsAt),
    !titles.location,
    activeMembers.length > 0 && activeMembers.every((member) => {
      const response = responseByMember.get(member.id)?.response;
      return response && response !== "unknown";
    }),
    Boolean(event.contactId || buyerEvidence),
    Boolean(event.deals.length || event.guaranteeMinor != null),
    advanceTasks.length > 0,
    Boolean(setlistSummary?.songCount),
    Boolean(event.productionNotes || event.stagePlotUrl || event.inputListUrl || event.techRiderUrl)
  ];
  const confidence = Number((coverageSignals.filter(Boolean).length / coverageSignals.length).toFixed(2));
  const confidenceLabel: ShowReadiness["confidenceLabel"] = confidence >= 0.78 ? "high" : confidence >= 0.45 ? "medium" : "low";
  const severityOrder = { high: 0, med: 1, low: 2 } as const;
  gaps.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
  const evidenceIds = [event.id, ...gaps.flatMap((gap) => gap.evidenceIds)];
  let nextAction: string | null = gaps[0]?.nextAction ?? null;
  if (!gaps.length && openJobs.length) {
    const nextJob = openJobs.reduce((earliest, job) =>
      job.dueAt && (!earliest.dueAt || job.dueAt < earliest.dueAt) ? job : earliest
    );
    const due = describeTaskDueDate(nextJob.dueAt, now);
    nextAction = due ? `${nextJob.title} (due ${due.label}).` : nextJob.title;
    evidenceIds.push(nextJob.id);
  }
  const remaining = `${gaps.length} thing${gaps.length === 1 ? "" : "s"} left to sort out.`;
  const headline = status === "ready"
    ? `${event.title} is show-ready based on the records currently in BandDuder.`
    : !event.startsAt
      ? `${event.title} needs a date and start time.`
      : unavailable.length
        ? `${event.title} needs a lineup change or a new date.`
        : !gaps.length
          ? `${event.title} is coming together. ${openAdvanceJobsLabel(openJobs.length)}, and ${openJobs.length === 1 ? "it is not late" : "none are late"}.`
          : status === "not_ready"
            ? `${event.title} is not show-ready yet. ${remaining}`
            : `${event.title} has ${remaining}`;
  return { eventId: event.id, title: event.title, startsAt: event.startsAt?.toISOString() ?? null, daysUntil, score, status, confidence, confidenceLabel, observedAt: now.toISOString(), headline, nextAction, categories, gaps, evidenceIds: unique(evidenceIds) };
}
