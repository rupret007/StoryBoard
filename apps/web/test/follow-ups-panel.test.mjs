import assert from "node:assert/strict";
import test from "node:test";
import * as shared from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const row = (patch) => ({
  recipientId: "r1", campaignId: "c1", campaignName: "Example spring run", prospectName: "Example Hall",
  followUpCount: 0, followUpDueAt: "2030-03-10T12:00:00.000Z", due: true, step: 1, reason: null, ...patch
});

function load(requests, refreshes, respond) {
  let component;
  const { FollowUpsPanel } = loadWebModule("../src/app/(app)/booking-campaigns/follow-ups-panel.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
      "lucide-react": { MailCheck: "svg" },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => {
        requests.push({ scope, path, init });
        return respond ? respond(path, init) : { prepared: 2, approvals: [{}] };
      } },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(FollowUpsPanel);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const button = (tree, label) => elements(tree).find(({ type, props }) => type === "button" && text({ type, props }).includes(label));
const field = (tree, label) => elements(elements(tree).find(({ type, props }) => type === "label" && text({ type, props }).startsWith(label)))
  .find(({ type }) => type === "input");

test("due follow-ups are listed and prepared for approval, never sent", async () => {
  const requests = [];
  const refreshes = [];
  const component = load(requests, refreshes);
  const props = {
    artistId: "test-band", canManage: true,
    rows: [row(), row({ recipientId: "r2", prospectName: "Example Room", step: 2, followUpCount: 1 }),
      row({ recipientId: "r3", due: false, step: null, reason: "approval_pending" }),
      row({ recipientId: "r4", due: false, step: null, reason: "sequence_complete" })]
  };
  const tree = component.render(props);
  const all = text(tree);
  assert.match(all, /Example Hall/);
  assert.match(all, /Day-7 follow-up/);
  assert.match(all, /Last follow-up \(day 14\)/);
  const button = elements(tree).find(({ type }) => type === "button");
  assert.ok(button, "members who can manage get the prepare button");
  button.props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(requests.map(({ scope, path, init }) => [scope, path, init.method]), [["test-band", "/booking-campaigns/follow-ups/prepare", "POST"]]);
  assert.equal(refreshes.length, 1);
  const status = elements(component.render(props)).find(({ props: p }) => p?.role === "status");
  assert.match(text(status), /waiting in Approvals\. Nothing was sent\./);
});

test("read-only members see the list but cannot prepare", () => {
  const component = load([], []);
  const tree = component.render({ artistId: "test-band", canManage: false, rows: [row()] });
  assert.equal(elements(tree).find(({ type }) => type === "button"), undefined);
  const empty = component.render({ artistId: "test-band", canManage: true, rows: [row({ due: false, step: null, reason: "not_due" })] });
  assert.equal(elements(empty).find(({ type }) => type === "button"), undefined);
  assert.match(text(empty), /No follow-ups are ready to prepare\./);
});

test("due rows and copy use the band cadence instead of hardcoded 7 and 14", () => {
  const component = load([], []);
  const tree = component.render({
    artistId: "test-band", canManage: true, isOwner: false,
    cadence: { firstDays: 3, secondDays: 5 },
    rows: [row(), row({ recipientId: "r2", prospectName: "Example Room", step: 2, followUpCount: 1 })]
  });
  const all = text(tree);
  assert.match(all, /Day-3 follow-up/);
  assert.match(all, /Last follow-up \(day 5\)/);
  assert.match(all, /3 days after a pitch/);
  assert.match(all, /5 days later/);
  assert.doesNotMatch(all, /Day-7 follow-up/);
  assert.doesNotMatch(all, /day 14/);
  assert.equal(button(tree, "Save timing"), undefined, "members cannot change cadence");
});

test("owners can save cadence and nothing is sent", async () => {
  const requests = [];
  const refreshes = [];
  const component = load(requests, refreshes, async (_path, init) => init?.json ?? { firstDays: 7, secondDays: 14 });
  const props = {
    artistId: "test-band", canManage: true, isOwner: true,
    cadence: { firstDays: 7, secondDays: 14 },
    rows: [row({ due: false, step: null, reason: "not_due" })]
  };
  let tree = component.render(props);
  assert.match(text(tree), /7 days after a pitch/);
  field(tree, "First follow-up").props.onChange({ target: { value: "3" } });
  field(component.render(props), "Last follow-up").props.onChange({ target: { value: "5" } });
  elements(component.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(requests.map(({ scope, path, init }) => [scope, path, init.method, init.json]), [
    ["test-band", "/booking-campaigns/follow-ups/cadence", "PATCH", { firstDays: 3, secondDays: 5 }]
  ]);
  assert.equal(refreshes.length, 1);
  tree = component.render(props);
  assert.match(text(tree), /3 days after a pitch/);
  assert.match(text(tree), /5 days later/);
  assert.match(text(elements(tree).find(({ props: p }) => p?.role === "status")), /keep their dates\. Nothing was sent\./);
});

test("invalid cadence is refused without a request", () => {
  const requests = [];
  const component = load(requests, []);
  const props = {
    artistId: "test-band", canManage: true, isOwner: true,
    cadence: { firstDays: 7, secondDays: 14 },
    rows: [row({ due: false, step: null, reason: "not_due" })]
  };
  field(component.render(props), "First follow-up").props.onChange({ target: { value: "0" } });
  elements(component.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  assert.equal(requests.length, 0);
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "alert")), /1 to 90/);
});


test("manual follow-up reviews link to their recipient without offering preparation", () => {
  const component = load([], []);
  const tree = component.render({
    artistId: "test-band", canManage: true,
    rows: [row({ due: false, step: null, reason: "manual_send_reported" })]
  });
  const link = elements(tree).find(({ type, props }) => type === "a" && props.href === "#campaign-recipient-r1");
  assert.ok(link);
  assert.match(text(link), /Example Hall/);
  assert.match(text(tree), /Check the original mailbox/);
  assert.equal(button(tree, "Prepare"), undefined);
});

test("a campaign needing dates stays visible even when nothing can be prepared", () => {
  const dates = { issue: "This campaign has no future nights.", start: "2027-03-01", end: "2027-03-31", approvalId: null };
  const tree = load([], []).render({ artistId: "test-band", canManage: true,
    rows: [row({ due: false, reason: "check_dates", dateCheck: dates })] });
  assert.match(text(tree), /This campaign has no future nights/);
  assert.match(text(tree), /Example Hall/);
  assert.match(text(tree), /Mar 31, 2027/);
  assert.doesNotMatch(text(tree), /None due/);
  assert.equal(button(tree, "Prepare"), undefined);
  assert.ok(elements(tree).some(e => e.props?.href === "#campaign-recipient-r1"));
});

test("paused date notices give viewers a useful next step without inaccessible review links", async () => {
  const { FollowUpToday } = loadWebModule("../src/app/(app)/booking/follow-up-today.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section" },
      "next/link": { default: "a" },
      "./follow-up-queue": { FollowUpQueue: "form" },
      "@/lib/api-server": { serverApiFetch: async () => [null, "saved"].map((approvalId, index) => ({
        recipientId: "r" + index, prospectName: "Example Room", dateCheck: { issue: "No nights.", approvalId }
      })) }
    }
  });
  for (const canManage of [false, true]) {
    const tree = await FollowUpToday({ artistId: "example", canManage });
    assert.match(text(tree), /No nights/);
    assert.equal(elements(tree).filter(({ props }) => props?.href?.includes("#")).length, canManage ? 2 : 0);
    if (!canManage) assert.match(text(tree), /Ask a band member/);
  }
});

test("Campaigns gives viewers the same next step as the paused Booking reminder", () => {
  const rows = [row({ due: false, reason: "check_dates", dateCheck: { issue: "Check dates.", approvalId: "saved" } })];
  const panel = canManage => load([], []).render({ artistId: "band", canManage, rows });
  assert.match(text(panel(false)), /Ask a band member or owner/);
  assert.doesNotMatch(text(panel(false)), /Review saved reminder/);
  assert.match(text(panel(true)), /Review saved reminder/);
});
