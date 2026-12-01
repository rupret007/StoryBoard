import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";
import shared from "@storyboard/shared";

const base = "../src/app/(app)/booking-agent/";
async function render(role, settings = shared.defaultBookingAgentSettings) {
  const reads = [];
  const { BookingAgentClient } = loadWebModule(base + "booking-agent-client.tsx", { imports: {
    "@/lib/api": { scopedApiFetch: (artistId) => assert.equal(artistId, "test-band") },
    "@storyboard/ui": { SurfaceCard: "section" }
  } });
  const { default: Page } = loadWebModule(base + "page.tsx", { imports: {
    "./booking-agent-client": { BookingAgentClient },
    "@storyboard/ui": { PageHeader: ({ title }) => title },
    "@/lib/api-server": {
      serverBandAccess: async () => {
        if (role === "unavailable") throw new Error("Unavailable");
        return { artistId: "test-band", isOwner: role === "owner", canManage: role !== "viewer" };
      },
      serverApiFetch: async (path, options) => {
        assert.equal(options.artistId, "test-band");
        reads.push(path);
        if (path === "/booking-agent/settings") return settings;
        return [{ id: "example-opt-out", value: "booking@example.com", kind: "email", source: "manual" }];
      }
    }
  } });
  const html = renderToStaticMarkup(await Page());
  assert.deepEqual(reads, role === "unavailable" ? [] : ["/booking-agent/settings", "/booking-agent/opt-outs"]);
  return html;
}

test("default owner page shows OFF, settings, suppression controls, and disabled real delivery", async () => {
  const html = await render("owner");
  assert.match(html, /Agent is OFF.*Kill switch engaged/);
  assert.match(html, /Real sending is globally disabled in this build/);
  for (const label of ["Disengage kill switch", "Auto within limits", "Save settings", "Add opt-out", "Remove opt-out", "docs/booking-agent.md"]) {
    assert.ok(html.includes(label), label);
  }
});

test("members can engage only, viewers have read-only settings and opt-outs", async () => {
  const live = { ...shared.defaultBookingAgentSettings, enabled: true, killSwitchEngaged: false };
  assert.match(await render("member"), /Kill switch engaged/);
  assert.doesNotMatch(await render("member"), /Disengage kill switch/);
  const member = await render("member", live);
  assert.match(member, /Agent enabled in settings.*Kill switch disengaged.*Engage kill switch/);
  assert.match(member, /Add opt-out/);
  assert.doesNotMatch(member, /Save settings|Remove opt-out/);
  const viewer = await render("viewer", live);
  assert.match(viewer, /<fieldset disabled=""[^>]*>.*Autonomy/);
  assert.match(viewer, /booking@example.com/);
  assert.doesNotMatch(viewer, /Engage kill switch|Save settings|Add opt-out|Remove opt-out/);
});

test("failed settings read still permits engaging the switch with verified access", async () => {
  assert.match(await render("member", null), /Agent status unavailable.*Engage kill switch/);
  assert.match(await render("unavailable"), /Band access could not be verified/);
});
