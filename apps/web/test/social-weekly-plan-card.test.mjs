import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

const plans = {
  version: "social_weekly_plan_v1",
  artistId: "band-a",
  voiceKey: "stalemate",
  voiceLabel: "Stalemate",
  voiceNote: "Dry and direct. No hype.",
  timeZone: "America/Chicago",
  currentWeekStart: "2026-12-14",
  currentWeekEnd: "2026-12-20",
  externalWrites: false,
  publishes: false,
  notice: "A draft stays in BandDuder. Nothing is posted, scheduled, or sent to Facebook, Instagram, YouTube, TikTok, or Metricool.",
  emptyDetail: null,
  plans: [{
    id: "plan-1",
    artistId: "band-a",
    weekStart: "2026-12-14",
    weekEnd: "2026-12-20",
    status: "drafted",
    statusLabel: "Draft",
    voiceKey: "stalemate",
    voiceLabel: "Stalemate",
    voiceNote: "Dry and direct. No hype.",
    timeZone: "America/Chicago",
    undatedConfirmedShows: 0,
    unreadable: false,
    publishes: false,
    externalWrites: false,
    items: [{
      id: "show-a:day-of",
      kind: "promo_arc",
      step: "day-of",
      title: "Share a day-of reminder — Example Hall",
      detail: "Sat, Dec 19, 2026 at Example Hall. Confirmed show. Draft only.",
      idea: "Example Hall today.",
      eventId: "show-a",
      assetId: null,
      dueOn: "2026-12-19",
      href: "/operations/events/show-a/promotion?step=day-of#day-of",
      publishes: false
    }]
  }]
};

const radPlans = {
  ...plans,
  artistId: "band-b",
  voiceKey: "rad_dad",
  voiceLabel: "Rad Dad",
  voiceNote: "Crowd-first and energetic.",
  plans: [{
    ...plans.plans[0],
    id: "plan-2",
    artistId: "band-b",
    voiceKey: "rad_dad",
    voiceLabel: "Rad Dad",
    voiceNote: "Crowd-first and energetic.",
    items: [{
      ...plans.plans[0].items[0],
      id: "show-b:day-of",
      title: "Share a day-of reminder — Singalong Hall",
      idea: "Tonight at Singalong Hall. The singalong is the point.",
      eventId: "show-b",
      href: "/operations/events/show-b/promotion?step=day-of#day-of"
    }]
  }]
};

const snapshots = {
  version: "social_analytics_snapshot_v1",
  artistId: "band-a",
  externalReads: false,
  notice: "These counts were already stored for this band. BandDuder did not call Facebook, Instagram, YouTube, TikTok, or Metricool.",
  emptyDetail: null,
  snapshots: [{
    id: "snap-1",
    artistId: "band-a",
    platform: "instagram",
    platformLabel: "Instagram",
    capturedAt: "2026-12-14T18:00:00.000Z",
    capturedLabel: "Mon, Dec 14, 2026",
    metrics: { impressions: 12 },
    redacted: true,
    externalReads: false
  }]
};

function view(props) {
  const { SocialWeeklyPlanView } = loadWebModule("../src/app/(app)/manager/social-weekly-plan-card.tsx", {
    imports: {
      "@/lib/api": { scopedApiFetch: () => { throw new Error("the view does not fetch"); } },
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" }
    }
  });
  return SocialWeeklyPlanView({
    plans,
    snapshots,
    plansError: null,
    snapshotsError: null,
    canManage: true,
    saving: false,
    saveError: null,
    onDraft() {},
    ...props
  });
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string")).join(" ");

test("Stalemate and Rad Dad drafts stay distinct and nothing offers to post", () => {
  let drafted = 0;
  const stale = view({ onDraft: () => { drafted += 1; } });
  const rad = view({ plans: radPlans });
  assert.equal(elements(stale).find((node) => node.props?.["data-testid"] === "social-weekly-plan").props["data-voice"], "stalemate");
  assert.equal(elements(rad).find((node) => node.props?.["data-testid"] === "social-weekly-plan").props["data-voice"], "rad_dad");
  assert.match(text(stale), /Dry and direct/);
  assert.match(text(stale), /Example Hall today/);
  assert.match(text(rad), /Crowd-first and energetic/);
  assert.match(text(rad), /singalong is the point/);
  assert.doesNotMatch(text(stale), /singalong|Rad Dad|band-b/);
  assert.doesNotMatch(text(rad), /Example Hall today|Stalemate/);
  const button = elements(stale).find((node) => node.type === "button");
  assert.match(text(button), /Draft this week/);
  button.props.onClick();
  assert.equal(drafted, 1);
  assert.equal(elements(stale).find((node) => node.type === "a").props.href, "/operations/events/show-a/promotion?step=day-of#day-of");
  assert.match(text(stale), /Nothing is posted/);
  assert.doesNotMatch(text(stale), /Approve & post|Schedule post|access_token/);
  assert.match(text(stale), /Impressions: 12/);
  assert.match(text(stale), /Some stored fields were hidden/);
  const approve = elements(stale).find((node) => node.props?.["data-testid"] === "approve-social-week");
  const radApprove = elements(rad).find((node) => node.props?.["data-testid"] === "approve-social-week");
  assert.match(text(approve), /Approve week/);
  assert.match(text(radApprove), /Approve week/);
  assert.doesNotMatch(text(approve), /post/);
  let approved = 0;
  let recorded = 0;
  const interactive = view({ onApprove() { approved += 1; }, onRecordSnapshot() { recorded += 1; } });
  elements(interactive).find((node) => node.props?.["data-testid"] === "approve-social-week").props.onClick();
  const form = elements(interactive).find((node) => node.props?.["data-testid"] === "record-analytics-form");
  form.props.onSubmit({ preventDefault() {} });
  assert.equal(approved, 1);
  assert.equal(recorded, 1);
  assert.match(text(form), /GoatCounter/);
  assert.match(text(form), /Landing-page arrivals/);
  const locked = view({ plans: { ...plans, plans: [{ ...plans.plans[0], status: "approved", statusLabel: "Approved" }] } });
  assert.equal(elements(locked).find((node) => node.props?.["data-testid"] === "approve-social-week"), undefined);
  assert.match(text(locked), /approved in BandDuder/);
  assert.match(text(locked), /After you mark the show completed, review the thank-you/);
  const kitLink = tree => elements(tree).find(node => node.type === "a" && text(node) === "Open promotion kit");
  assert.equal(kitLink(locked).props.href, "/operations/events/show-a/promotion");
  assert.equal(kitLink(stale).props.href, plans.plans[0].items[0].href);
});

test("a viewer can read and cannot save, and empty and error states stay explicit", () => {
  const reader = view({ canManage: false, plans: { ...plans, plans: [], emptyDetail: "No weekly plan is saved. A draft uses confirmed shows and saved media. Nothing is posted." }, snapshots: { ...snapshots, snapshots: [], emptyDetail: "No analytics snapshot is recorded for this band." } });
  assert.equal(elements(reader).find((node) => node.type === "button"), undefined);
  assert.match(text(reader), /A member drafts, approves, and records counts/);
  assert.match(text(reader), /A member records a snapshot/);
  assert.equal(elements(reader).find((node) => node.props?.["data-testid"] === "approve-social-week"), undefined);
  assert.equal(elements(reader).find((node) => node.props?.["data-testid"] === "record-analytics-form"), undefined);
  assert.match(text(reader), /No weekly plan is saved/);
  assert.match(text(reader), /No analytics snapshot is recorded/);
  const loading = view({ plans: null, snapshots: null });
  assert.match(text(loading), /Checking this week’s draft/);
  assert.match(text(loading), /Checking recorded analytics/);
  const failed = view({ plans: null, snapshots: null, plansError: "The weekly plan did not load. Reload to try again.", snapshotsError: "Recorded analytics did not load. Reload to try again." });
  const alerts = elements(failed).filter((node) => node.props?.role === "alert").map((node) => text(node));
  assert.deepEqual(alerts, [
    "The weekly plan did not load. Reload to try again.",
    "Recorded analytics did not load. Reload to try again."
  ]);
});

test("Social hub renders the weekly plan and Manager keeps one status link", () => {
  const manager = readFileSync(new URL("../src/app/(app)/duder/page.tsx", import.meta.url), "utf8");
  const hub = readFileSync(new URL("../src/app/(app)/social/social-hub.tsx", import.meta.url), "utf8");
  assert.match(manager, /SocialStatusLinkCard/);
  assert.doesNotMatch(manager, /SocialWeeklyPlanCard/);
  assert.match(hub, /SocialWeeklyPlanCard artistId=\{artistId\} canManage=\{canManage\} part="plan"/);
});

test("Social’s weekly plan names the work before approval and gives an empty week a next step", () => {
  const draft = text(view({ part: "plan" }));
  assert.match(draft, /Needs approval.*Share a day-of reminder.*Example Hall.*Approve week/);
  assert.doesNotMatch(draft, /Monday draft|records that decision locally|Nothing is posted|Draft only|2026-12-14|America\/Chicago/);
  const items = Array.from({ length: 7 }, (_, i) => ({ ...plans.plans[0].items[0], id: String(i), title: `Show ${i + 1}` }));
  const fullWeek = view({ part: "plan", plans: { ...plans, plans: [{ ...plans.plans[0], items }] } });
  assert.match(text(fullWeek), /Show 7.*Approve week.*Compose/);
  const empty = text(view({ part: "plan", plans: { ...plans, plans: [], emptyDetail: null } }));
  assert.match(empty, /No weekly plan is saved.*confirmed shows and saved media.*Draft this week/);
  assert.doesNotMatch(empty, /Approve week|Nothing is posted/);
});

test("This week leads with the plan unless a link opens a specific show campaign", () => {
  function order(show) {
    const { SocialWeeklyPlanCard, SocialWeeklyPlanView } = loadWebModule("../src/app/(app)/manager/social-weekly-plan-card.tsx", {
      imports: {
        react: { useState: value => [value, () => {}], useEffect() {} },
        "next/navigation": { useSearchParams: () => new URLSearchParams(show ? { show } : {}) },
        "../social/campaign-guide": { CampaignGuide: "campaign" },
        "@storyboard/ui": { SurfaceCard: "section" }
      }
    });
    const tree = SocialWeeklyPlanCard({ part: "plan", artistId: "band-a", canManage: true });
    return elements(tree).flatMap(node => node.type === SocialWeeklyPlanView ? ["plan"] : node.type === "campaign" ? ["campaign"] : []);
  }
  assert.deepEqual(order(), ["plan", "campaign"]);
  assert.deepEqual(order("show-a"), ["campaign", "plan"]);
});

test("locked weeks give members a next step without asking readers to seek approval again", () => {
  const week = (status, canManage) => view({
    part: "plan", canManage, plans: { ...plans, plans: [{ ...plans.plans[0], status }] }
  });
  const pending = text(week("pending_approval", true));
  assert.match(pending, /Waiting for approval.*Compose/);
  assert.doesNotMatch(pending, /Approve week|Draft this week/);
  const approved = text(week("approved", false));
  assert.match(approved, /approved in BandDuder/);
  assert.doesNotMatch(approved, /draft and approve|Approve week/);
});
