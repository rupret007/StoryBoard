"use client";

import { useState } from "react";
import { activityIngestSchema, describeTaskDueDate } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import type { AuditEvent } from "@/lib/types";

const categories = {
  outreach: "Booking",
  booking: "Booking",
  reply: "Replies",
  social: "Social",
  system: "Other"
} as const;

const actionTitles: Record<string, string> = {
  "approval.created": "Approval requested",
  "approval.approved": "Request approved",
  "approval.rejected": "Request rejected",
  "approval.execution.dry_run": "Approved action previewed",
  "approval.execution.started": "Approved action started",
  "approval.execution.succeeded": "Approved action completed",
  "approval.execution.failed": "Approved action failed",
  "approval.reconciliation_recorded": "Approval result recorded",
  "booking_prospect.created": "Booking lead added",
  "booking_prospect.updated": "Booking lead updated",
  "booking_prospect.contact_linked": "Contact linked to a booking lead",
  "booking_prospect.converted": "Booking started from a lead",
  "booking_campaign.created": "Campaign draft created",
  "booking_campaign.drafts_created": "Campaign drafts created",
  "booking_campaign.manual_send_recorded": "A band member reported sending a pitch",
  "booking_campaign.manual_send_removed": "Manual send report removed",
  "booking.booked": "Show booked",
  "booking_profile.saved": "Booking profile saved",
  "setup.imported": "Band details added from pasted text",
  "booking_campaign.approval_prepared": "Pitch drafts ready for approval",
  "booking_campaign.follow_up_prepared": "Follow-up drafts ready for approval",
  "booking_campaign.follow_up_cadence_changed": "Follow-up timing changed",
  "booking_reply.detected": "New booking reply",
  "booking_reply.logged": "Booking reply recorded",
  "booking_reply.answer_prepared": "Reply drafted",
  "automation.followup_stale.scan": "Checked for missed follow-ups",
  "automation.task_overdue.scan": "Checked for overdue tasks",
  "automation.telegram.scan": "Checked for Telegram alerts",
  "workflow.notify_prefs.updated": "Notification settings updated",
  "command.executed": "Command completed",
  audit_exported: "Activity exported"
};

function activityTitle(action: string) {
  if (Object.hasOwn(actionTitles, action)) return actionTitles[action]!;
  // Older entries have only an action key. Never display opaque references.
  if (!/^[a-z]+(?:[._-][a-z]+)+$/i.test(action)) return "Band activity recorded";
  const words = action.replace(/[._-]+/g, " ").replace(/follow up/g, "follow-up");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function legacyCategory(action: string) {
  if (/^(booking_reply|reply|inbox_reader)[._]/.test(action)) return categories.reply;
  if (/^(booking|venue|network|outreach|contact)[._]/.test(action)) return categories.booking;
  if (/^social[._]/.test(action)) return categories.social;
  return categories.system;
}

function actorName(label: string) {
  if (label === "bullmq" || label === "automation") return "BandDuder";
  if (label === "telegram") return "Telegram";
  return label;
}

const eventTime = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC"
});

export function ActivityTimeline({ events }: { events: AuditEvent[] }) {
  const [filter, setFilter] = useState("All");
  const timeline = events.map((event) => {
    const { metadata, action } = event;
    const detail = metadata && typeof metadata === "object"
      ? activityIngestSchema.safeParse({ ...metadata, action }).data
      : undefined;
    return {
      event,
      detail,
      category: detail ? categories[detail.category] : legacyCategory(action),
      date: detail?.occurredAt ?? event.createdAt
    };
  }).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  const filters = ["All", "Booking", "Replies", "Social", "Other"];
  const rows = timeline.filter((row) => filter === "All" || row.category === filter);

  return (
    <SurfaceCard className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Recent activity</h2>
        <label className="block min-w-0 flex-1 sm:hidden">
          <span className="sr-only">Activity category</span>
          <select className="sb-select min-w-0" value={filter} onChange={(event) => setFilter(event.target.value)}>
            {filters.map((tab) => <option key={tab}>{tab}</option>)}
          </select>
        </label>
        <div className="hidden flex-wrap gap-1 sm:flex" role="group" aria-label="Activity category">
          {filters.map((tab) => (
            <button
              type="button"
              key={tab}
              aria-pressed={filter === tab}
              onClick={() => setFilter(tab)}
              className={filter === tab ? "sb-btn-secondary" : "sb-btn-ghost"}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>
      {!rows.length && <p role="status" className="py-4 text-sm text-[var(--text-secondary)]">No recent activity in this category. Choose All to see the full list.</p>}
      <ul className="divide-y divide-[var(--border-strong)]">
        {rows.map(({ event, detail, category, date }) => {
          const due = describeTaskDueDate(detail?.nextActionDueAt);
          const wave = detail?.wave && /^(?:wave[ _-]*)?(\d+)$/i.exec(String(detail.wave));
          return (
            <li key={event.id} className="space-y-2 py-5 text-sm last:pb-0">
              <div className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1">
                <h3 className="min-w-0 font-semibold">{detail?.title ?? activityTitle(event.action)}</h3>
                <time dateTime={date} className="text-xs text-[var(--text-muted)]">{eventTime.format(new Date(date))} UTC</time>
              </div>
              {detail && <p className="text-[var(--text-secondary)]">{detail.summary}</p>}
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                <Badge>{category}</Badge>
                {wave && <Badge>{"Wave " + wave[1]}</Badge>}
                {due && <Badge variant="warning">Due {due.label}</Badge>}
                {detail?.recipientName && <span>{detail.recipientName}</span>}
                {event.actorLabel && <span>By {actorName(event.actorLabel)}</span>}
              </div>
              {detail?.externalUrl && (
                <a className="sb-btn-secondary" href={detail.externalUrl} target="_blank" rel="noopener noreferrer">
                  View original
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </SurfaceCard>
  );
}
