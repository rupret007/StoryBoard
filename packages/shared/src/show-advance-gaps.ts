export type ShowAdvanceFacts = {
  venueId?: string | null;
  venueName?: string | null;
  locationName?: string | null;
  loadInAt?: Date | string | null;
  soundcheckAt?: Date | string | null;
  setAt?: Date | string | null;
  contactId?: string | null;
};

export function isShowAdvanceTask(task: { ownerLabel?: string | null; title: string }) {
  return task.ownerLabel === "Show advance" || /confirm|readiness/i.test(task.title);
}

/** The report and readiness box use the same saved facts and short titles. */
export function showAdvanceGapTitles(event: ShowAdvanceFacts, advanceTaskCount: number) {
  return {
    checklist: advanceTaskCount > 0 ? null : "No advance checklist yet",
    location: event.venueId || event.venueName?.trim() || event.locationName?.trim() ? null : "No venue yet",
    setTime: event.setAt ? null : "No set time yet",
    arrival: event.loadInAt || event.soundcheckAt ? null : "No arrival times yet",
    contact: event.contactId ? null : "No show-day contact yet"
  };
}

export function openAdvanceJobsLabel(count: number) {
  return count === 1 ? "1 advance job is still open" : `${count} advance jobs are still open`;
}
