import assert from "node:assert/strict";
import test from "node:test";
import { buildShowPromotion } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const kit = buildShowPromotion({
  title: "Example Summer Series", bandName: "Example Band", type: "gig", status: "confirmed",
  startsAt: "2030-06-16T00:30:00Z", timezone: "America/Chicago",
  locationName: "Example Hall", voice: "unknown"
});

function render(approval = null, options = {}) {
  let mounted;
  const { PromotionKit } = loadWebModule("../src/app/(app)/operations/events/[id]/promotion/promotion-kit.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span", SurfaceCard: "section" },
      "next/link": { default: "a" },
      "@/lib/api": { scopedApiFetch: () => () => assert.fail("render must be read-only") },
      react: { useState: (initial) => mounted.useState(initial) }
    }
  });
  mounted = mountComponent(PromotionKit);
  return elements(mounted.render({
    artistId: "example-band", endpoint: "/events/example-show/promotion", canManage: options.canManage ?? true, activeStep: options.step,
    initial: { kit, approval, tasks: [], details: {}, revision: "revision", needsRefresh: false,
      timing: { today: "2030-05-16", remaining: kit.steps.map(step => step.key) }, ...options.workspace },
    showHref: "/operations/events/example-show"
  }));
}

test("the promotion link focuses the selected step and exports require approval", () => {
  const pending = render({ id: "example-review", status: "pending" }, { step: "remind" });
  const focused = pending.find(({ type, props }) => type === "details" && props.open);
  assert.equal(focused.props.id, "remind");
  assert.equal(pending.some(({ type, props }) => type === "a" && props.href === "/approvals#approval-example-review"), true);
  assert.equal(pending.some(({ type }) => typeof type === "function" && type.name === "CopyText"), false);
  const approved = render({ id: "example-review", status: "approved" });
  assert.ok(approved.some(({ type, props }) => typeof type === "function" && type.name === "CopyText" && props.label === "Copy Instagram draft"));
});

test("the venue warning sits directly before each available draft copy button", () => {
  const approved = render({ id: "example-review", status: "approved" });
  const drafts = approved.filter(row => row.type === "details" && row.props.id);
  const warning = "Confirm the venue allows a public announcement before sharing.";
  for (const draft of drafts) {
    const content = elements(draft);
    const copy = content.findIndex(row => row.type?.name === "CopyText");
    if (copy === -1) {
      assert.equal(content.some(row => row.props.children === warning), false);
    } else {
      assert.equal(content[copy - 1].props.children, warning);
    }
  }
});

test("one preview opens, completed tasks are skipped, and a changed or blocked draft cannot be copied", () => {
  const focused = rows => rows.filter(row => row.type === "details" && row.props.open).map(row => row.props.id);
  const copy = rows => rows.filter(row => row.type?.name === "CopyText").map(row => row.props.label);
  const approved = { id: "example-review", status: "approved" };
  const timing = { today: "2030-06-12", remaining: ["remind", "day-of", "thank"] };
  assert.deepEqual(focused(render()), ["announce"]);
  assert.deepEqual(focused(render(null, { step: "unknown", workspace: { timing } })), ["remind"]);
  const tasks = [{ key: "remind", status: "done" }];
  assert.deepEqual(focused(render(null, { workspace: { timing, tasks } })), ["day-of"]);
  assert.deepEqual(focused(render(null, { workspace: { tasks: kit.steps.map(({ key }) => ({ key, status: "done" })) } })), []);
  const refreshed = render(approved, { workspace: { timing, needsRefresh: true } });
  assert.deepEqual(copy(refreshed), []);
  assert.ok(refreshed.some(row => row.type === "p" && JSON.stringify(row.props.children).includes("draft wording changed")));
  assert.deepEqual(copy(render(approved, { workspace: { timing, tasks: [{ key: "remind", status: "blocked" }] } })), ["Copy Instagram draft"]);
  for (const rows of [render(null, { canManage: false }), render(approved, { workspace: { timing: { today: "2030-06-16", remaining: [] } } })]) {
    assert.equal(rows.some(row => row.type === "form"), false);
    assert.deepEqual(copy(rows), []);
  }
});

test("future completed shows stay on hold without calling an upcoming date a past step", () => {
  const rows = render(null, { workspace: { timing: { today: "2030-06-12", remaining: [], started: false } } });
  assert.equal(rows.find(row => row.type === "h2").props.children, "Check the show date");
  assert.equal(rows.some(row => row.type === "form"), false);
  const labels = rows.filter(row => row.type === "span" && Array.isArray(row.props.children));
  assert.equal(labels.filter(row => row.props.children.includes("On hold")).length, 4);
});

test("Customize reflects a saved venue tag even with no ticket link", () => {
  const rows = render(null, { workspace: { details: { venueHandle: "@examplehall" } } });
  const summaries = rows.filter(row => row.type === "summary").map(row => [row.props.children].flat().join(""));
  assert.ok(summaries.includes("Customize · Ticket link and @examplehall"));
});

test("after a move the kit explains how to replace the old review and keeps obsolete controls off", () => {
  const tasks = kit.steps.map(({ key }) => ({ key, status: "open" }));
  const rows = render(null, { workspace: { tasks, needsRefresh: true, previousStartLabel: "Friday 7 pm" } });
  assert.ok(rows.some(row => row.type === "p" && JSON.stringify(row.props.children).includes("replaces any pending review")));
  for (const result of [rows, render(null, { workspace: { tasks, timing: { today: "2030-06-16", remaining: [], started: true } } })]) {
    assert.equal(result.some(row => row.type === "button" && row.props.children === "Mark task done"), false);
    assert.equal(result.some(row => row.type?.name === "CopyText"), false);
  }
});

test("an approved post-show thank-you can be copied without an announcement warning", () => {
  const rows = render({ id: "example-review", status: "approved" }, {
    workspace: { timing: { today: "2030-06-16", remaining: ["thank"], started: true } }
  });
  const recap = rows.find(row => row.type === "details" && row.props.id === "thank");
  assert.ok(elements(recap).some(row => row.type?.name === "CopyText"));
  assert.equal(rows.some(row => row.props.children === "Confirm the venue allows a public announcement before sharing."), false);
});

test("the upcoming announcement preview keeps the venue check below the draft while approval is pending", () => {
  const rows = render({ id: "example-review", status: "pending" });
  const announcement = rows.find(row => row.type === "details" && row.props.id === "announce");
  const content = elements(announcement);
  const text = content.findIndex(row => row.props.children === kit.steps[0].drafts.instagram);
  assert.ok(text >= 0);
  assert.equal(content[text + 1]?.props.children, "Confirm the venue allows a public announcement before sharing.");
});
