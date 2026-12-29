import { formatSetlistDuration, isTaskOverdueByUtcDay, summarizeSetlist } from "@storyboard/shared";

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
    title?: string;
    status: string;
    offerAmountMinor?: number | null;
    depositMinor?: number | null;
    buyerName?: string | null;
    buyerEmail?: string | null;
    agreements?: { id: string; status: string }[];
    invoices?: { id: string; totalMinor: number; paidMinor: number; status: string }[];
  }[];
  invoices: { id: string; totalMinor: number; paidMinor: number; status: string }[];
};

function unique(items: string[]) { return Array.from(new Set(items)); }

/** Names two deals at most, so a long list still fits the one line a step gets on a phone. */
function dealNames(deals: ShowReadinessInput["deals"]) {
  const names = deals.map((deal) => `“${deal.title?.trim() || "Untitled deal"}”`);
  return names.length > 2 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(" and ");
}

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
  if (!activeMembers.length && inactivePeople) addGap({ code: "lineup_all_inactive", category: "people", severity: "high", title: "Everyone is inactive", detail: "Everyone in this band is marked inactive, so you can’t see who can play.", nextAction: "Open Band profile and tap Reactivate for each person who plays. Then come back to Shows to record who is available.", evidenceIds: [event.id] });
  else if (!activeMembers.length) addGap({ code: "no_active_lineup", category: "people", severity: "high", title: "Nobody in the band yet", detail: "Nobody who plays in this band has been added, so you can’t see who can play.", nextAction: "Open Band profile and add each person who plays. Then come back to Shows to record who is available.", evidenceIds: [event.id] });
  if (unavailable.length) addGap({ code: "member_unavailable", category: "people", severity: "high", title: "Someone can’t play", detail: `${unavailable.length} ${unavailable.length === 1 ? "person" : "people"} in the band can’t play this show.`, nextAction: "Find someone to fill in, or change the date with the venue.", evidenceIds: unique([event.id, ...unavailable.flatMap((member) => responseByMember.get(member.id) ? [responseByMember.get(member.id)!.id, member.id] : [member.id])]) });
  if (unknown.length || tentative.length) addGap({ code: "availability_unresolved", category: "people", title: "Not sure who can play", detail: unknown.length + tentative.length === 1 ? "1 person still needs to say yes or no." : `${unknown.length + tentative.length} people still need to say yes or no.`, nextAction: "Ask anyone who hasn’t answered or isn’t sure if they can play, then save their availability.", evidenceIds: unique([event.id, ...unknown.map((member) => member.id), ...tentative.map((member) => member.id)]) });
  categories.push({ category: "people", score: peopleScore, maxScore: 25, detail: `${activeMembers.length - unknown.length - tentative.length - unavailable.length}/${activeMembers.length} active members are recorded available.` });

  let scheduleScore = 0;
  if (event.startsAt) scheduleScore += 5;
  else addGap({ code: "start_missing", category: "schedule", severity: "high", title: "No show date yet", detail: "This show has no date or start time.", nextAction: "Add the show date and start time.", evidenceIds: [event.id] });
  if (event.venueId || event.locationName) scheduleScore += 5;
  else addGap({ code: "location_missing", category: "schedule", title: "No venue yet", detail: "This show has no venue or place name.", nextAction: "Choose the venue, or name the place.", evidenceIds: [event.id] });
  if (event.setAt) scheduleScore += 4;
  else addGap({ code: "set_time_missing", category: "schedule", title: "No set time yet", detail: "The time you go on hasn’t been added.", nextAction: "Ask the venue for your set time, then add it here.", evidenceIds: [event.id] });
  if (event.loadInAt) scheduleScore += 2;
  if (event.soundcheckAt) scheduleScore += 2;
  if (event.doorsAt || event.curfewAt) scheduleScore += 2;
  if (!event.loadInAt && !event.soundcheckAt) addGap({ code: "arrival_schedule_missing", category: "schedule", title: "No arrival times yet", detail: "The venue’s load-in and soundcheck times haven’t been added.", nextAction: "Ask the venue when to load in and soundcheck, then add the times.", evidenceIds: [event.id] });
  categories.push({ category: "schedule", score: scheduleScore, maxScore: 20, detail: `${scheduleScore}/20 timing and location points are recorded.` });

  // The database returns a show's deals in no fixed order. Sort them so the steps never depend on it.
  const deals = [...event.deals].sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  const buyerEvidence = deals.find((deal) => deal.buyerName || deal.buyerEmail);
  const contactScore = event.contactId ? 10 : buyerEvidence ? 5 : 0;
  if (!event.contactId) addGap({ code: "day_of_contact_missing", category: "contacts", title: "No show-day contact yet", detail: buyerEvidence ? "The deal names a buyer, but this show doesn’t say who to call." : "This show doesn’t say who to call if something comes up.", nextAction: "Add the person to call on show day.", evidenceIds: unique([event.id, ...(buyerEvidence ? [buyerEvidence.id] : [])]) });
  categories.push({ category: "contacts", score: contactScore, maxScore: 10, detail: event.contactId ? "An event contact is attached." : buyerEvidence ? "Buyer details are partial contact coverage." : "No contact is attached." });

  const acceptedDeals = deals.filter((deal) => ["accepted", "completed"].includes(deal.status));
  const severalDeals = acceptedDeals.length > 1;
  const allInvoices = [...event.invoices, ...deals.flatMap((deal) => deal.invoices ?? [])].filter((invoice, index, rows) => rows.findIndex((candidate) => candidate.id === invoice.id) === index);
  const expectedDeposit = Math.max(event.depositMinor ?? 0, ...event.deals.map((deal) => deal.depositMinor ?? 0), 0);
  const paid = allInvoices.reduce((sum, invoice) => sum + invoice.paidMinor, 0);
  let dealScore = 0;
  if (acceptedDeals.length) dealScore += 8;
  else addGap({ code: "deal_not_accepted", category: "deal", title: "No agreed deal yet", detail: "This show has no deal marked accepted.", nextAction: "Save the fee and terms you agreed, then mark the deal accepted.", evidenceIds: unique([event.id, ...deals.map((deal) => deal.id)]) });
  // The show's guarantee stands in for a fee only while no accepted deal has its own. After that it can't speak for the others.
  const withoutFee = acceptedDeals.filter((deal) => deal.offerAmountMinor == null);
  const guaranteeCovers = event.guaranteeMinor != null && withoutFee.length === acceptedDeals.length;
  if (guaranteeCovers || (acceptedDeals.length && !withoutFee.length)) dealScore += 4;
  else addGap({ code: "fee_missing", category: "deal", title: "Fee not settled yet",
    detail: severalDeals ? `${dealNames(withoutFee)} ${withoutFee.length === 1 ? "is accepted but has no fee on it" : "are accepted but have no fee on them"}.` : acceptedDeals.length ? "An accepted deal for this show has no fee on it." : "This show has no guarantee and no accepted deal with a fee.",
    nextAction: severalDeals ? `Add the fee for ${dealNames(withoutFee)}, or note that it is unpaid.` : "Add what the show pays, or note that it is unpaid.",
    evidenceIds: unique([event.id, ...withoutFee.map((deal) => deal.id)])
  });
  const unsigned = acceptedDeals.filter((deal) => !deal.agreements?.some((agreement) => agreement.status === "signed"));
  if (acceptedDeals.length && !unsigned.length) dealScore += 4;
  else addGap({ code: "agreement_unsigned", category: "deal", title: "Agreement not settled yet",
    detail: severalDeals ? `${dealNames(unsigned)} ${unsigned.length === 1 ? "is accepted but has" : "are accepted but have"} no signed agreement.` : acceptedDeals.length ? "An accepted deal for this show has no signed agreement." : "This show has no accepted deal with a signed agreement.",
    nextAction: severalDeals ? `Check whether the agreement for ${dealNames(unsigned)} is signed, then record it.` : "Check whether the agreement is signed, then record it.",
    evidenceIds: unique([event.id, ...unsigned.flatMap((deal) => [deal.id, ...(deal.agreements ?? []).map((agreement) => agreement.id)])])
  });
  if (expectedDeposit <= 0 || paid >= expectedDeposit) dealScore += 4;
  else addGap({ code: "deposit_unpaid", category: "deal", severity: severity(daysUntil, daysUntil !== null && daysUntil <= 14 ? "high" : "med"), title: "Deposit not fully paid", detail: `${event.currency ?? "USD"} ${((expectedDeposit - paid) / 100).toFixed(2)} of the deposit isn’t marked paid.`, nextAction: "Check whether the deposit came in. Record it, or draft a reminder.", evidenceIds: unique([event.id, ...allInvoices.map((invoice) => invoice.id)]) });
  categories.push({ category: "deal", score: dealScore, maxScore: 20, detail: `${dealScore}/20 deal, agreement, and deposit points are satisfied.` });

  const advanceTasks = event.tasks.filter((task) => task.ownerLabel === "Show advance" || /confirm|readiness/i.test(task.title));
  const completedAdvance = advanceTasks.filter((task) => task.status === "done");
  const overdueAdvance = advanceTasks.filter((task) => task.status !== "done" && isTaskOverdueByUtcDay(task.dueAt, now));
  const advanceScore = advanceTasks.length ? Math.round((completedAdvance.length / advanceTasks.length) * 15) : 0;
  if (!advanceTasks.length) addGap({ code: "advance_missing", category: "advance", title: "No advance checklist yet", detail: "The list of jobs to do before this show hasn’t been made.", nextAction: "Make the advance checklist, then give each job a person and a date.", evidenceIds: [event.id] });
  if (overdueAdvance.length) addGap({ code: "advance_overdue", category: "advance", severity: "high", title: "Advance jobs are late", detail: `${overdueAdvance.length} ${overdueAdvance.length === 1 ? "job" : "jobs"} on the advance checklist ${overdueAdvance.length === 1 ? "is" : "are"} overdue.`, nextAction: "Finish each overdue job, move its date, or say what is holding it up.", evidenceIds: unique([event.id, ...overdueAdvance.map((task) => task.id)]) });
  categories.push({ category: "advance", score: advanceScore, maxScore: 15, detail: `${completedAdvance.length}/${advanceTasks.length} advance tasks are complete.` });

  let performanceScore = 0;
  const setlistSummary = event.setlist ? summarizeSetlist(event.setlist.items) : null;
  if (setlistSummary?.songCount) {
    performanceScore += 3;
    if (setlistSummary.timingStatus === "timed") performanceScore += 2;
    else addGap({ code: "setlist_duration_incomplete", category: "performance", title: "Some songs have no length", detail: `${setlistSummary.unknownDurationSongCount} ${setlistSummary.unknownDurationSongCount === 1 ? "song has" : "songs have"} no length yet.${setlistSummary.knownDurationSongCount ? ` The rest add up to ${formatSetlistDuration(setlistSummary.totalSongDurationSeconds)}, not counting breaks.` : ""}`, nextAction: "Add a length to every song so you know how long the set runs.", evidenceIds: unique([event.id, event.setlist!.id, ...event.setlist!.items.map((item) => item.id)]) });
  } else addGap({ code: "setlist_missing", category: "performance", title: event.setlist ? "Setlist is empty" : "No setlist yet", detail: event.setlist ? "The setlist for this show has no songs in it." : "This show has no setlist.", nextAction: "Choose a setlist and check how long it runs.", evidenceIds: unique([event.id, ...(event.setlist ? [event.setlist.id] : [])]) });
  if (event.productionNotes || event.stagePlotUrl || event.inputListUrl || event.techRiderUrl) performanceScore += 5;
  else addGap({ code: "production_details_missing", category: "performance", title: "Stage needs not added yet", detail: "There are no production notes, stage plot, input list or tech rider.", nextAction: "Add what you need on stage for this show.", evidenceIds: [event.id] });
  categories.push({ category: "performance", score: performanceScore, maxScore: 10, detail: setlistSummary?.songCount ? `${performanceScore}/10 performance points are recorded; ${setlistSummary.durationLabel}.` : `${performanceScore}/10 setlist and production points are recorded.` });

  const score = categories.reduce((sum, category) => sum + category.score, 0);
  const blocked = !event.startsAt || unavailable.length > 0;
  const highRisk = gaps.some((gap) => gap.severity === "high");
  const status: ShowReadiness["status"] = blocked ? "blocked" : score < 60 || (highRisk && daysUntil !== null && daysUntil <= 7) ? "not_ready" : score < 85 || gaps.length ? "attention" : "ready";
  const coverageSignals = [
    activeMembers.length > 0,
    Boolean(event.startsAt),
    Boolean(event.venueId || event.locationName),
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
  // No gaps but short of ready: only advance jobs that are not late can still be holding the score down.
  const openAdvance = advanceTasks.length - completedAdvance.length;
  const headline = status === "ready"
    ? `${event.title} is show-ready. Nothing needs sorting out right now.`
    : status === "blocked"
      ? `${event.title} isn’t ready: ${gaps[0]?.title.toLowerCase() ?? "something important is missing"}.`
      : status === "not_ready"
        ? `${event.title} is not show-ready yet. ${gaps.length} thing${gaps.length === 1 ? "" : "s"} left to sort out.`
        : !gaps.length
          ? `${event.title} is coming together. ${openAdvance === 1 ? "1 advance job is still open, and it is not late." : `${openAdvance} advance jobs are still open, and none are late.`}`
          : `${event.title} is coming together. ${gaps.length} thing${gaps.length === 1 ? "" : "s"} left to sort out.`;
  return { eventId: event.id, title: event.title, startsAt: event.startsAt?.toISOString() ?? null, daysUntil, score, status, confidence, confidenceLabel, observedAt: now.toISOString(), headline, nextAction: gaps[0]?.nextAction ?? null, categories, gaps, evidenceIds: unique([event.id, ...gaps.flatMap((gap) => gap.evidenceIds)]) };
}
