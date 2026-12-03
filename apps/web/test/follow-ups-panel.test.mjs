import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const row = (patch) => ({
  recipientId: "r1", campaignId: "c1", campaignName: "Example spring run", prospectName: "Example Hall",
  followUpCount: 0, followUpDueAt: "2030-03-10T12:00:00.000Z", due: true, step: 1, reason: null, ...patch
});

function load(requests, refreshes) {
  let component;
  const { FollowUpsPanel } = loadWebModule("../src/app/(app)/booking-campaigns/follow-ups-panel.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
      "lucide-react": { MailCheck: "svg" },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return { prepared: 2, approvals: [{}] }; } },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(FollowUpsPanel);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");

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
  assert.match(text(empty), /No follow-ups are due today\./);
});
