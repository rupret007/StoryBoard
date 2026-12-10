import assert from "node:assert/strict";
import test from "node:test";
import { buildShowPromotion } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const kit = buildShowPromotion({
  title: "Example Summer Series", bandName: "Example Band", type: "gig", status: "confirmed",
  startsAt: "2030-06-16T00:30:00Z", timezone: "America/Chicago",
  locationName: "Example Hall", voice: "unknown"
});

function render(approval = null) {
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
    artistId: "example-band", endpoint: "/events/example-show/promotion", canManage: true, activeStep: "remind",
    initial: { kit, approval, tasks: [], details: {}, revision: "revision", needsRefresh: false },
    showHref: "/operations/events/example-show"
  }));
}

test("the promotion link focuses the selected step and exports require approval", () => {
  const pending = render({ id: "example-review", status: "pending" });
  const focused = pending.find(({ type, props }) => type === "details" && props.open);
  assert.equal(focused.props.id, "remind");
  assert.equal(pending.some(({ type, props }) => type === "a" && props.href === "/approvals#approval-example-review"), true);
  assert.equal(pending.some(({ type }) => typeof type === "function" && type.name === "CopyText"), false);
  const approved = render({ id: "example-review", status: "approved" });
  assert.ok(approved.some(({ type, props }) => typeof type === "function" && type.name === "CopyText" && props.label === "Copy Instagram draft"));
});
