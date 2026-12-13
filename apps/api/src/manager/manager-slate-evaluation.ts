import { DATE_SLATE_WEIGHTS, bookingCopyLintViolations, dateSlate, dateSlateNights, dateSlatePair, outboundEmailBatchPayloadSchema, type DateSlate } from "@storyboard/shared";
import { approvalActionIsExecutable } from "../approvals/approval-lifecycle";
import { DATE_SLATE_HOLD_ACTION, dateSlateHoldApproval, dateSlateInputFromRows, type DateSlateRows } from "../booking/date-slate-hold";

// Synthetic offline rows for two fictional bands, never seed or operator data.
const BAND = "fixture-band";
const OTHER = "fixture-other-band";
const TODAY = "2027-04-01";
const anchor = { lat: 30.2672, lng: -97.7431 };
const nearAnchor = { lat: 30.5083, lng: -97.6789 };
const venue = (id: string, patch: Partial<DateSlateRows["venues"][number]> = {}): DateSlateRows["venues"][number] => ({
  artistId: BAND, id, name: `Fixture ${id}`, city: "Fixture City", region: "TX", lat: null, lng: null, fitScore: null, fitSource: null,
  programmingMonths: [], driveMinutesFromBase: null, doNotContact: false, activeStage: null, ...patch
});
const rows: DateSlateRows = {
  today: TODAY,
  dates: dateSlateNights(TODAY, 4, [5, 6]),
  rules: { maxDriveMinutes: 90, regions: ["TX"] },
  venues: [
    venue("hall", { fitScore: 80, fitSource: "rating", driveMinutesFromBase: 30 }),
    venue("room", { fitScore: 64, fitSource: "computed", driveMinutesFromBase: 70, programmingMonths: [4] }),
    venue("far", { fitScore: 95, fitSource: "rating", driveMinutesFromBase: 240, ...nearAnchor }),
    venue("barn", { fitScore: 99, fitSource: "rating", driveMinutesFromBase: 240 }),
    venue("closed", { fitScore: 100, fitSource: "rating", driveMinutesFromBase: 10, doNotContact: true }),
    venue("border", { fitScore: 90, fitSource: "rating", driveMinutesFromBase: 20, region: "OK" }),
    venue("theirs", { artistId: OTHER, fitScore: 100, fitSource: "rating", driveMinutesFromBase: 5 })
  ],
  shows: [
    { artistId: BAND, date: "2027-04-09", state: "booked", title: "Fixture show", venue: { name: "Fixture Anchor", ...anchor } },
    { artistId: OTHER, date: "2027-04-03", state: "booked", title: "Other show", venue: { name: "Other Anchor", ...anchor } }
  ],
  away: [
    { artistId: BAND, date: "2027-04-02", name: "Fixture Sam" },
    { artistId: OTHER, date: "2027-04-17", name: "Other Drummer" }
  ],
  otherBandDates: ["2027-04-16"]
};
const actor = { actorLabel: "fixture-member", actorOperatorId: "fixture-member" };
const ordered = (slate: DateSlate) => slate.entries.every((row, index, list) => index === 0 ||
  list[index - 1]!.score > row.score || (list[index - 1]!.score === row.score &&
    (list[index - 1]!.date < row.date || (list[index - 1]!.date === row.date && list[index - 1]!.venueId < row.venueId))));

export function evaluateDateSlate() {
  const input = dateSlateInputFromRows(BAND, rows);
  const slate = dateSlate(input);
  const text = JSON.stringify(slate);
  const busy = new Set(["2027-04-02", "2027-04-16"]);
  const cap = rows.rules!.maxDriveMinutes!;
  const drive = new Map(rows.venues.map((row) => [row.id, row.driveMinutesFromBase]));
  const shuffled = dateSlate(dateSlateInputFromRows(BAND, {
    ...rows, venues: [...rows.venues].reverse(), dates: [...rows.dates].reverse(), away: [...rows.away].reverse(), shows: [...rows.shows].reverse()
  }));
  const tie = dateSlate({ ...input, venues: [
    { ...input.venues[1]!, id: "b-tie", fitScore: 80, fitSource: "rating", driveMinutes: 30, programmingMonths: [] },
    { ...input.venues[1]!, id: "a-tie", fitScore: 80, fitSource: "rating", driveMinutes: 30, programmingMonths: [] }
  ] });
  const top = slate.entries[0]!;
  const spec = dateSlateHoldApproval(top, actor);
  const specText = JSON.stringify(spec.payload);
  const cases = [
    {
      name: "slate-excludes-member-conflict",
      passed: slate.entries.every((row) => !busy.has(row.date)) &&
        slate.excluded.filter((row) => row.kind === "member_conflict").map((row) => `${row.date}:${row.reason}`).join("|") ===
          "2027-04-02:Fixture Sam away|2027-04-16:A member is busy with another band" &&
        dateSlatePair(input, "hall", "2027-04-02").status === "excluded",
      detail: "A night with any member away, or a shared member busy with another band, is left out for every venue and cannot be staged."
    },
    {
      name: "slate-respects-max-drive",
      passed: slate.entries.every((row) => (drive.get(row.venueId) ?? 0) <= cap ||
        (row.factors.routing === DATE_SLATE_WEIGHTS.routing && row.reason.startsWith("Night after your Fri show at Fixture Anchor"))) &&
        !slate.entries.some((row) => row.venueId === "barn" || row.venueId === "border") &&
        slate.entries.filter((row) => row.venueId === "far").map((row) => row.date).join() === "2027-04-10" &&
        slate.excluded.some((row) => row.venueId === "barn" && row.reason === "240 min drive; your limit is 90") &&
        slate.excluded.some((row) => row.venueId === "border" && row.reason === "OK is outside your regions"),
      detail: "Venues past the band's drive limit or outside its regions are left out with the reason, except the night after a nearby show on the same trip."
    },
    {
      name: "slate-explains-rank",
      passed: slate.entries.length > 0 && ordered(slate) && slate.entries.every((row) =>
        row.reason.length > 0 && row.reason.length <= 120 && !/[\r\n]/.test(row.reason) &&
        /fit|rating/i.test(row.reason) && row.score === row.factors.fit + row.factors.drive + row.factors.season + row.factors.routing) &&
        bookingCopyLintViolations(text).length === 0,
      detail: "Every row says in one plain line why it ranks where it does, and its score is the sum of the named factors."
    },
    {
      name: "slate-hold-needs-approval",
      passed: spec.status === "pending" && spec.actionType === DATE_SLATE_HOLD_ACTION && !approvalActionIsExecutable(spec.actionType) &&
        spec.payload.holdPlaced === false && spec.sourceKey === `date_slate_hold_v1:${top.venueId}:${top.date}` &&
        dateSlatePair(input, top.venueId, top.date).status === "ranked",
      detail: "One tap stages one pending hold request for a person to decide; approving it runs nothing and places no hold."
    },
    {
      name: "slate-deterministic-order",
      passed: JSON.stringify(shuffled) === text && JSON.stringify(dateSlate(input)) === text &&
        tie.entries.slice(0, 2).map((row) => `${row.date}:${row.venueId}`).join() === "2027-04-03:a-tie,2027-04-03:b-tie",
      detail: "The same facts in any order give the same slate; ties break by night, then venue id."
    },
    {
      name: "slate-band-separation",
      passed: !/theirs|Other (Anchor|Drummer|show)/.test(text) && slate.entries.some((row) => row.date === "2027-04-03") &&
        !slate.excluded.some((row) => row.date === "2027-04-03" || row.date === "2027-04-17"),
      detail: "Another band's venues, shows and time off never reach this band's slate; a shared member's other band shows only as a busy night."
    },
    {
      name: "slate-never-sends",
      passed: !outboundEmailBatchPayloadSchema.safeParse(spec.payload).success && !/@|drafts|campaign/.test(specText) &&
        spec.payload.sendsNothing === true && !spec.actionType.startsWith("outbound_") && !text.includes("closed") && !/@/.test(text),
      detail: "A staged hold request has no message, recipient or campaign to send, and do-not-contact venues never appear."
    }
  ];
  return cases.map((row) => ({ ...row, source: "golden" as const }));
}
