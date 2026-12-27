import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import { BOOKING_SETUP_HREF, bookingAgentReasonLabel, defaultBookingAgentSettings, formatBookingOpenDate, isValidIanaTimeZone, type BookingAgentSettings, type SetupStatus } from "@storyboard/shared";
import { Badge, PageHeader, SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import { AgentSetupGuide } from "./agent-setup-guide";
import { BookingAgentClient, type OptOutRow } from "./booking-agent-client";
import { ActivityTable, AgentControls, BookingAgentTabs, SendingHealthCard, type ActionRow, type AgentStatus } from "./console-client";

const sections = ["Overview", "Activity", "Replies", "Holds", "Audit", "Settings"];
const kinds = ["first_pitch", "follow_up", "reply"];
const statuses = ["planned", "drafted", "approval_requested", "sent", "blocked", "bounced", "send_uncertain", "send_failed"];
const actionFilters = [["kind", kinds], ["status", statuses]] as const;
const docs = "https://github.com/rupret007/StoryBoard/blob/main/docs/booking-agent.md";
type Query = Record<string, string | string[] | undefined>;
type Page = { hasMore: boolean };
type Reply = { id: string; reviewExcerpt?: string | null; subject: string; classification: string; status: string; escalationReason: string | null;
  receivedAt: string | null; createdAt: string; taskId: string | null; taskDone: boolean; opportunityId: string | null };
type Hold = { id: string; status: string; startsAt: string | null; timezone: string | null; venueName: string; evidence: string | null };
type Audit = { id: string; actorLabel: string | null; action: string; createdAt: string; metadata: Record<string, unknown> };

const words = (value: string) => value.replaceAll("_", " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (letter) => letter.toUpperCase());
const href = (tab: string, query = new URLSearchParams()) => `/booking-agent?${new URLSearchParams({ tab, ...Object.fromEntries(query) })}`;
const tabs = sections.map((label) => ({ id: label.toLowerCase(), label, href: href(label.toLowerCase()) }));
function pageQuery(filters: URLSearchParams, page: number) {
  const query = new URLSearchParams(filters);
  query.set("page", String(page));
  return query;
}

function Empty({ children }: { children: string }) {
  return <p>{children} <Link href={href("settings")} className="underline">Settings</Link> · <a href={docs} className="underline">Booking agent docs</a></p>;
}

function Pagination({ tab, page, hasMore, filters }: { tab: string; page: number; hasMore: boolean; filters: URLSearchParams }) {
  const link = (next: number) => href(tab, pageQuery(filters, next));
  return <nav aria-label={`${words(tab)} pages`} className="flex flex-wrap items-center gap-3">
    {page > 1 && <Link className="sb-btn-secondary" href={link(page - 1)}>Previous</Link>}
    <span>Page {page}</span>
    {hasMore && page < 100_000 && <Link className="sb-btn-secondary" href={link(page + 1)}>Next</Link>}
  </nav>;
}

function auditSummary(metadata: Audit["metadata"]) {
  function describe(key: string, value: unknown): string {
    if (value === null) return "None";
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if (Array.isArray(value)) return value.map((item) => describe(key, item)).join(", ") || "None";
    if (typeof value === "object" && value) return Object.entries(value).map(([name, item]) => `${words(name)} ${describe(name, item)}`).join(" · ");
    if (typeof value === "string" && ["reason", "reasons", "escalationReason"].includes(key)) return bookingAgentReasonLabel(value);
    return String(value);
  }
  const entries = Object.entries(metadata ?? {});
  const before = metadata?.before, after = metadata?.after;
  if (before && after && typeof before === "object" && typeof after === "object") {
    const prior = Object.fromEntries(Object.entries(before));
    return Object.entries(after).filter(([key, value]) => JSON.stringify(prior[key]) !== JSON.stringify(value))
      .map(([key, value]) => `${words(key)} from ${describe(key, prior[key])} to ${describe(key, value)}`).join(" · ") || "No settings values changed.";
  }
  return entries.map(([key, value]) => `${words(key)} - ${describe(key, value)}`).join(" · ") || "No details recorded.";
}

export default async function BookingAgentPage({ searchParams }: { searchParams: Promise<Query> }) {
  const query = await searchParams;
  const access = await serverBandAccess().catch(() => null);
  if (!access) return <div className="space-y-4">
    <PageHeader title="Booking agent" />
    <p role="alert">Band access could not be verified. Reload to try again.</p>
  </div>;
  const tab = tabs.find(({ id }) => id === query.tab)?.id ?? "overview";
  const requestedPage = typeof query.page === "string" ? Number(query.page) : NaN;
  const page = Number.isInteger(requestedPage) && requestedPage >= 1 && requestedPage <= 100_000 ? requestedPage : 1;
  const filters = new URLSearchParams();
  if (tab === "activity") {
    if (typeof query.kind === "string" && kinds.includes(query.kind)) filters.set("kind", query.kind);
    if (typeof query.status === "string" && statuses.includes(query.status)) filters.set("status", query.status);
  }
  if (tab === "audit" && query.runs === "true") filters.set("runs", "true");
  const read = <T,>(path: string) => serverApiFetch<T>(`/booking-agent/${path}`, { artistId: access.artistId, cache: "no-store" }).catch(() => null);
  const list = <T,>(path: string) => read<Page & T>(`${path}?${pageQuery(filters, page)}`);
  if (tab === "settings" && query.from === "first-run" && access.isOwner) {
    const settings = await read<BookingAgentSettings>("settings");
    return <div className="max-w-2xl space-y-4">
      <PageHeader title="Booking preferences"
        actions={<Link href={BOOKING_SETUP_HREF} className="sb-btn-secondary">Back to Get started</Link>} />
      <BookingAgentClient key={access.artistId} {...access} settings={settings} optOuts={null} firstRun />
    </div>;
  }
  const [setup, status, actions, replies, holds, audit, settings, optOuts, openDates] = await Promise.all([
    tab === "overview" ? serverApiFetch<SetupStatus>("/setup-status", { artistId: access.artistId, cache: "no-store" }).catch(() => null) : null,
    read<AgentStatus>("status"), tab === "activity" ? list<{ actions: ActionRow[] }>("actions") : null,
    tab === "replies" ? list<{ replies: Reply[] }>("replies") : null,
    tab === "holds" ? read<Hold[]>("holds") : null, tab === "audit" ? list<{ events: Audit[] }>("audit") : null,
    tab === "settings" ? read<BookingAgentSettings>("settings") : null, tab === "settings" ? read<OptOutRow[]>("opt-outs") : null,
    tab === "overview" ? serverApiFetch<{ dates: string[]; horizonDays: number }>("/booking-profile/open-dates",
      { artistId: access.artistId, cache: "no-store" }).catch(() => null) : null
  ]);
  const timeZone = status?.settings.timeZone ?? "UTC";
  const time = new Intl.DateTimeFormat("en", { timeZone, dateStyle: "medium", timeStyle: "short" });
  const stamp = (date: string) => <time dateTime={date}>{time.format(new Date(date))}</time>;
  const paging = (data: Page) => <Pagination tab={tab} page={page} hasMore={data.hasMore} filters={filters} />;
  const unavailable = <p role="alert">{words(tab)} could not be loaded. Reload to try again.</p>;
  const panel = <>
    {tab === "overview" && <AgentSetupGuide status={setup} />}
    <AgentControls key={access.artistId} {...access} status={status} overview={tab === "overview"} />
    {tab === "overview" && access.isOwner && <SendingHealthCard key={access.artistId} artistId={access.artistId} />}
    {tab === "overview" && <SurfaceCard id="booking-open-dates" className="space-y-3">
      <h2 className="text-lg font-semibold">Open dates the agent will offer</h2>
      {!Array.isArray(openDates?.dates) ? <p>Open dates could not be loaded. Reload to try again.</p> :
        openDates.dates.length ? <ul className="flex flex-wrap gap-x-4 gap-y-2">
          {openDates.dates.map((date) => <li key={date}><time dateTime={date}>{formatBookingOpenDate(date)}</time></li>)}
        </ul> : <p>No open dates on your preferred nights in the next {openDates.horizonDays} days.</p>}
      <Link href="/calendar" className="underline inline-flex min-h-11 items-center">View calendar</Link>
    </SurfaceCard>}
    {tab === "overview" && <p><Link href={href("audit", new URLSearchParams({ runs: "true" }))} className="underline inline-flex min-h-11 items-center">Run history</Link></p>}
    {tab === "activity" && <SurfaceCard className="space-y-4">
      <h2 className="text-lg font-semibold">Activity <span className="text-sm font-normal">· {timeZone}</span></h2>
      <form action="/booking-agent" className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="tab" value="activity" />
        {actionFilters.map(([name, options]) => <label key={name}>{words(name)}
          <select className="sb-select block" name={name} defaultValue={filters.get(name) ?? ""}>
            <option value="">All</option>{options.map((option) => <option key={option} value={option}>{words(option)}</option>)}
          </select></label>)}
        <button className="sb-btn-secondary">Apply filters</button>
      </form>
      {actions ? <>
        {actions.actions.length ? <ActivityTable key={`${access.artistId}:${page}:${filters}`} actions={actions.actions} timeZone={timeZone} /> :
          filters.size || page > 1 ? <p>No actions match this page and filters.</p> :
            <Empty>The agent hasn’t done anything yet. It is OFF by default.</Empty>}
        {paging(actions)}
      </> : unavailable}
    </SurfaceCard>}
    {tab === "replies" && <SurfaceCard className="space-y-3">
      <h2 className="text-lg font-semibold">Replies</h2>
      {replies ? <>
        {replies.replies.length ? <ul className="divide-y divide-[var(--border)]">{replies.replies.map((reply) => <li className="space-y-1 py-3" key={reply.id}>
          <p className="break-words font-medium">{reply.subject || "No subject"} · <Badge>{words(reply.classification)}</Badge></p>
          <p>{stamp(reply.receivedAt ?? reply.createdAt)} · {reply.taskDone ? "Review completed" : words(reply.status)}</p>
          {reply.escalationReason && <p>{bookingAgentReasonLabel(reply.escalationReason)}</p>}
          {access.isOwner && reply.reviewExcerpt && <details>
            <summary className="min-h-11 cursor-pointer py-3 text-[var(--accent)]">Read saved reply excerpt</summary>
            <blockquote className="whitespace-pre-wrap border-l-2 pl-3 [overflow-wrap:anywhere]">{reply.reviewExcerpt}</blockquote>
          </details>}
          {reply.taskId && <Link className="mr-3 inline-flex min-h-11 items-center underline" href={`/tasks#task-${encodeURIComponent(reply.taskId)}`}>Review task</Link>}
          {reply.opportunityId && <Link className="inline-flex min-h-11 items-center underline" href={`/booking?opportunity=${encodeURIComponent(reply.opportunityId)}#opportunity-${encodeURIComponent(reply.opportunityId)}`}>Booking opportunity</Link>}
        </li>)}</ul> : <Empty>No replies recorded on this page.</Empty>}
        {paging(replies)}
      </> : unavailable}
    </SurfaceCard>}
    {tab === "holds" && <SurfaceCard className="space-y-3">
      <h2 className="text-lg font-semibold">Holds and confirmations</h2>
      {holds ? holds.length ? <ul className="divide-y divide-[var(--border)]">{holds.map((hold) => <li className="space-y-1 py-3" key={hold.id}>
        <p className="font-medium">{hold.venueName} · <Badge>{hold.status === "hold" ? "Active hold" : hold.status === "cancelled" ? "Released" : words(hold.status)}</Badge></p>
        <p>{hold.startsAt ? new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone:
          hold.timezone && isValidIanaTimeZone(hold.timezone) ? hold.timezone : status?.settings.timeZone ?? defaultBookingAgentSettings.timeZone
        }).format(new Date(hold.startsAt)) : "Date unavailable"}</p>
        {hold.evidence && <blockquote className="border-l-2 pl-3 break-words">{hold.evidence}</blockquote>}
        {hold.status === "confirmed" && !hold.evidence && <p>No agent confirmation evidence recorded.</p>}
      </li>)}</ul> : <Empty>No holds recorded.</Empty> : unavailable}
    </SurfaceCard>}
    {tab === "audit" && <SurfaceCard className="space-y-3">
      <h2 className="text-lg font-semibold">{filters.has("runs") ? "Run history" : "Audit"}</h2>
      <nav aria-label="Audit event types" className="flex gap-4">
        <Link className="underline" href={href("audit")} aria-current={!filters.has("runs") ? "page" : undefined}>All events</Link>
        <Link className="underline" href={href("audit", new URLSearchParams({ runs: "true" }))} aria-current={filters.has("runs") ? "page" : undefined}>Runs</Link>
      </nav>
      {audit ? <>
        {audit.events.length ? <ul className="divide-y divide-[var(--border)]">{audit.events.map((event) => <li className="space-y-1 py-3" key={event.id}>
          <p className="font-medium">{words(event.action)} · {event.actorLabel ?? "Booking agent"}</p>
          <p>{stamp(event.createdAt)}</p><p className="break-words">{auditSummary(event.metadata)}</p>
        </li>)}</ul> : <Empty>No events recorded on this page.</Empty>}
        {paging(audit)}
      </> : unavailable}
    </SurfaceCard>}
    {tab === "settings" && <BookingAgentClient key={access.artistId} {...access} settings={settings} optOuts={optOuts} />}
  </>;

  return <div className="space-y-4">
    <PageHeader title="Booking agent" />
    <BookingAgentTabs tabs={tabs} activeTab={tab}>{panel}</BookingAgentTabs>
    <p className="text-sm"><a className="underline inline-flex min-h-11 items-center" href={docs}>Read the booking agent design and safety rules</a></p>
  </div>;
}
