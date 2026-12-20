import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { defaultBandAutomationSettings } from "@storyboard/shared";
import { elements, loadWebModule } from "./component-harness.mjs";

const load = (name, imports = {}) => loadWebModule("../src/app/(app)/dashboard/" + name + ".tsx", {
  imports: { "next/link": { default: "a" }, "@storyboard/ui": { SurfaceCard: "section" }, ...imports }
});
const { HomeHub } = load("home-hub", {
  "../manager/ask-storyboard-panel": { AskStoryBoardPanel: "ask" },
  "./home-quick-actions": { HomeQuickActions: "actions" },
  "./home-scorecard": { Scorecard: "score" },
  "./home-automation-summary": { AutomationSummary: "automation" }
});
const { Scorecard } = load("home-scorecard");
const { AutomationSummary } = load("home-automation-summary");
const { HomeQuickActions } = load("home-quick-actions", {
  react: { useRef: () => ({ current: null }) },
  "@/components/controlled-automation-card": { CONTROLLED_AUTOMATION_HREF: "/settings#controlled-automation" }
});

test("only managers can ask, band changes remount interactions and foreign results stay hidden", () => {
  for (const role of ["owner", "member", "viewer"]) {
    const permissions = { isOwner: role === "owner", canManage: role !== "viewer" };
    const foreign = { artistId: "b" };
    const tree = elements(HomeHub({ ...permissions, artistId: "a", scorecard: foreign, automation: foreign }));
    const ask = tree.find((node) => node.type === "ask");
    assert.equal(Boolean(ask), permissions.canManage);
    if (ask) {
      assert.equal(ask.key, "a");
      assert.equal(ask.props.variant, "home");
    }
    assert.equal(tree.find((node) => node.type === "actions").key, "a");
    for (const type of ["score", "automation"]) assert.equal(tree.find((node) => node.type === type).props.data, null);
    const actions = elements(HomeQuickActions(permissions));
    assert.deepEqual(actions.filter((node) => node.type === "a").map((node) => node.props.href), [
      "/social?tab=week", "/booking?tab=venues", permissions.isOwner ? "/settings#controlled-automation" : "#home-automation",
      "/booking?tab=replies", "/social?tab=inbox"
    ]);
  }
});

test("real zero, unsupported, disconnected, missing and sample results remain distinct", () => {
  const values = (data) => elements(Scorecard({ data })).filter((node) => node.type === "strong").map((node) => node.props.children);
  const live = { workspace: "live", venuesResearched: { state: "available", value: 0 },
    bookingReplies: { state: "not_connected" }, showsBooked: { state: "unavailable" },
    postsScheduled: { state: "not_tracked" }, postsPublished: { state: "available", value: 3 } };
  assert.deepEqual(values(live), [0, "Unavailable", "Not connected", "Unavailable", "Not tracked yet", 3]);
  assert.deepEqual(values(null), Array(6).fill("Unavailable"));
  assert.deepEqual(values({ ...live, workspace: "sample" }), []);
});

test("global pause overrides all levels, owners alone manage, and failure never implies approval", () => {
  const data = { canEdit: true, settings: { ...defaultBandAutomationSettings, pausedAll: true,
    socialPostsLevel: "DRAFT_ONLY", socialRepliesLevel: "AUTO_WITHIN_RULES" }, today: { booking_email_replies: 0, social_posts: 0, social_replies: 0 }, inQuietHours: false };
  for (const isOwner of [true, false]) {
    const tree = elements(AutomationSummary({ data, isOwner }));
    assert.deepEqual(tree.filter((node) => node.type === "dd").map((node) => node.props.children), Array(3).fill("Paused"));
    assert.equal(tree.some((node) => node.type === "a"), isOwner);
  }
  const failed = elements(AutomationSummary({ data: null, isOwner: true }));
  assert.equal(failed.find((node) => node.props.role === "status").props.children, "Automation status unavailable");
  assert.ok(!failed.some((node) => node.type === "dd"));
});

test("automatic channels require a complete set of nonnegative safe usage counts", () => {
  const today = { booking_email_replies: 0, social_posts: 1, social_replies: 2 };
  const render = (counts) => elements(AutomationSummary({ isOwner: true, data: {
    today: counts, inQuietHours: false, canEdit: true,
    settings: { ...defaultBandAutomationSettings, socialRepliesLevel: "AUTO_WITHIN_RULES" }
  } }));
  assert.equal(render(today).filter((node) => node.type === "dd").length, 3);
  for (const channel of Object.keys(today)) {
    for (const value of [undefined, null, "0", -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      const counts = { ...today, [channel]: value };
      if (value === undefined) delete counts[channel];
      const tree = render(counts);
      assert.equal(tree.find((node) => node.props.role === "status")?.props.children, "Automation status unavailable");
      assert.ok(!tree.some((node) => node.type === "dd" || node.type === "a"));
    }
  }
});

test("Home hub never adds a second header landmark that repeats the band name", () => {
  const hub = readFileSync(new URL("../src/app/(app)/dashboard/home-hub.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(hub, /<header[\s>]/);
  assert.match(hub, /<h1 className="text-xl font-semibold">Home<\/h1>/);
});
