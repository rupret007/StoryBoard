import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

const panel = {
  version: "social_status_panel_v1",
  artistId: "band-a",
  externalWrites: false,
  readOnly: true,
  lastConfirmedPost: {
    postId: "post-real",
    label: "Manic",
    platform: "Instagram",
    postedAt: "2026-04-25T03:30:00.000Z",
    dateLabel: "Sat, Apr 25, 2026",
    daysAgo: 52,
    href: "/social"
  },
  daysDark: 52,
  pendingApprovals: {
    count: 2,
    href: "/approvals",
    items: [
      { id: "approval-1", title: "Review the Manic clip", status: "pending", actionType: "social_post_batch", href: "/approvals#approval-approval-1" },
      { id: "approval-2", title: "A very long promotion review title that must wrap inside a narrow phone column without widening the page", status: "proposed", actionType: "show_promotion_review", href: "/approvals#approval-approval-2" }
    ]
  },
  stuckReceipts: {
    count: 1,
    href: "/social",
    items: [{ id: "log-lost", summary: "Lost response · Facebook — Outcome unknown", outcome: "unknown", href: "/social" }]
  },
  promotionKit: {
    count: 1,
    items: [{
      id: "kit-today",
      title: "Share a day-of reminder",
      dueOn: "2026-06-15",
      dateLabel: "Mon, Jun 15, 2026 (today)",
      eventTitle: "Late show",
      timeZone: "America/Chicago",
      href: "/operations/events/show-1/promotion",
      timing: "today"
    }]
  },
  savedReferences: {
    count: 1,
    href: "/social",
    items: [{
      id: "post-legacy",
      summary: "Acoustic teaser - saved Metricool reference awaiting verification. Open Social to check the date, platform, and caption before relying on it.",
      reason: "legacy_reference",
      href: "/social"
    }]
  },
  empty: false,
  emptyDetail: "No confirmed public post, pending social approval, stuck receipt, promotion-kit task, or saved reference is recorded for this band.",
  scheduleNote: "Metricool and native platform schedules aren't visible yet.",
  truncated: false
};

function view(props) {
  const { SocialStatusView } = loadWebModule("../src/app/(app)/manager/social-status-card.tsx", {
    imports: {
      "@/lib/api": { scopedApiFetch: () => { throw new Error("the view does not fetch"); } },
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" }
    }
  });
  return SocialStatusView(props);
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string")).join(" ");

test("the card shows days dark, approvals, stuck receipts, and the venue kit date", () => {
  const tree = view({ panel, error: null });
  assert.match(text(tree), /52/);
  assert.match(text(tree), /Sat, Apr 25, 2026/);
  assert.match(text(tree), /Manic/);
  assert.match(text(tree), /1 stuck receipt/);
  assert.match(text(tree), /Lost response/);
  assert.match(text(tree), /Mon, Jun 15, 2026 \(today\)/);
  assert.match(text(tree), /America\/Chicago/);
  assert.match(text(tree), /Late show/);
  assert.match(text(tree), /Saved references awaiting verification/);
  assert.match(text(tree), /Acoustic teaser - saved Metricool reference awaiting verification/);
  assert.match(text(tree), /Metricool and native platform schedules aren't visible yet/);
  assert.match(text(tree), /This card does not post/);
  const waitingRow = (id) => text(elements(tree).find((node) => node.props?.["data-testid"] === `social-status-approval-${id}`));
  assert.match(waitingRow("approval-1"), /Pending · an Admin approves social posts/);
  assert.match(waitingRow("approval-2"), /Proposed$/, "a promotion review is not kept for an Admin");
  assert.equal(elements(tree).some((node) => node.props?.["data-testid"] === "social-status-truncated"), false);
  assert.doesNotMatch(text(tree), /band-b|Other band|Simulated/);
  const links = elements(tree).filter((node) => node.type === "a");
  assert.ok(links.some((node) => node.props.href === "/social"));
  assert.ok(links.some((node) => node.props.href === "/approvals#approval-approval-1"));
  assert.ok(links.some((node) => node.props.href === "/operations/events/show-1/promotion"));
  assert.doesNotMatch(text(tree), /Open Social to verify/);
  const longLink = links.find((node) => String(node.props.href).includes("approval-2"));
  assert.match(longLink.props.className, /overflow-wrap|break-words/);
  assert.match(longLink.props.className, /min-h-11/);
  assert.equal(elements(tree).some((node) => node.type === "button"), false);
});

test("loading, error, empty, and dark states stay explicit", () => {
  assert.match(text(view({ panel: null, error: null })), /Checking recorded posts/);
  const failed = view({ panel: null, error: "Social status could not be loaded." });
  assert.equal(elements(failed).find((node) => node.props?.role === "alert").props.children, "Social status could not be loaded.");
  const empty = view({
    panel: {
      ...panel,
      empty: true,
      daysDark: null,
      lastConfirmedPost: null,
      pendingApprovals: { count: 0, href: "/approvals", items: [] },
      stuckReceipts: { count: 0, href: "/social", items: [] },
      promotionKit: { count: 0, items: [] },
      savedReferences: { count: 0, href: "/social", items: [] }
    },
    error: null
  });
  assert.match(text(empty), /No confirmed public post, pending social approval, stuck receipt, promotion-kit task, or saved reference is recorded/);
  assert.match(text(empty), /Days dark - No confirmed public post is recorded/);
  assert.equal(elements(empty).some((node) => node.props?.["data-testid"] === "social-status-stuck"), false);
  assert.equal(elements(empty).some((node) => node.props?.["data-testid"] === "social-status-saved-references"), false);
  const dark = view({
    panel: {
      ...panel,
      empty: false,
      daysDark: null,
      lastConfirmedPost: null,
      stuckReceipts: { count: 0, href: "/social", items: [] },
      promotionKit: { count: 0, items: [] }
    },
    error: null
  });
  assert.match(text(dark), /No confirmed public post is recorded/);
  assert.match(text(dark), /Review the Manic clip/);
  assert.doesNotMatch(text(dark), /0 days dark/);
});

test("a truncated 100-row read says older posts are not included", () => {
  const truncated = view({
    panel: { ...panel, truncated: true },
    error: null
  });
  assert.match(text(truncated), /Showing the 100 most recently updated posts\. Older posts are not included\./);
});
