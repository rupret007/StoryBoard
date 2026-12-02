import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";
import shared from "@storyboard/shared";

const base = "../src/app/(app)/booking-agent/";
const deps = {
  "next/link": { default: "a" }, "next/navigation": { useRouter: () => ({ refresh() {} }) },
  "@/lib/api": { scopedApiFetch: (artistId) => assert.equal(artistId, "test-band") },
  "@storyboard/ui": { SurfaceCard: "section", Badge: "span", PageHeader: ({ title }) => title }
};
const live = { ...shared.defaultBookingAgentSettings, enabled: true, killSwitchEngaged: false };
const action = { id: "action-1", createdAt: "2030-06-02T03:00:00Z", kind: "first_pitch", status: "blocked",
  decision: "block", reasons: ["opt_out"], targetEmail: "•••@example.com", targetName: "Example Hall", subject: "Example pitch", body: "Example message" };

async function render(role, settings = shared.defaultBookingAgentSettings, query = {}, flags = {}) {
  const reads = [];
  const { default: Page } = loadWebModule(base + "page.tsx", { globals: { URLSearchParams }, imports: {
    ...deps, "./booking-agent-client": loadWebModule(base + "booking-agent-client.tsx", { imports: deps }),
    "./console-client": loadWebModule(base + "console-client.tsx", { imports: deps }),
    "@/lib/api-server": {
      serverBandAccess: async () => {
        if (role === "unavailable") throw new Error("Unavailable");
        return { artistId: "test-band", isOwner: role === "owner", canManage: role !== "viewer" };
      },
      serverApiFetch: async (path, options) => {
        assert.equal(options.artistId, "test-band");
        reads.push(path);
        if (path.endsWith("/status")) return settings && { settings, realSendingEnabled: false, schedulerEnabled: false, ...flags,
          today: { pitched: 2, drafted: 1, approval_requested: 0, sent: 0, blocked: 1 }, openEscalations: 0, dueFollowUps: 0 };
        if (path.endsWith("/settings")) return settings;
        if (path.includes("/actions?")) return { actions: query.kind ? [action] : [], hasMore: Boolean(query.kind) };
        return [{ id: "example-opt-out", value: "booking@example.com", kind: "email", source: "manual" }];
      }
    }
  } });
  return { html: renderToStaticMarkup(await Page({ searchParams: Promise.resolve(query) })), reads };
}

test("overview shows default OFF, killed and enabled states and the server flags", async () => {
  const { html, reads } = await render("owner");
  assert.deepEqual(reads, ["/booking-agent/status"]);
  assert.match(html, /Agent OFF.*Kill switch engaged.*Real sending: OFF \(mock adapter\).*Scheduler: OFF/);
  assert.match(html, /First pitches evaluated.*Sent \(mock\) \/ daily cap.*0 \/ 10.*Open escalations.*Follow-ups due now/);
  assert.match(html, /Disengage kill switch.*disabled="">Run once now/);
  assert.match((await render("owner", { ...live, killSwitchEngaged: true })).html, /Agent stopped.*Kill switch engaged/);
  assert.match((await render("owner", live)).html, /Agent enabled · Draft only.*Engage kill switch.*>Run once now/);
  assert.match((await render("owner", live, {}, { realSendingEnabled: true, schedulerEnabled: true })).html,
    /Real sending: ON.*Scheduler: ON.*disabled="">Run once now/);
});

test("stop and run controls respect roles, including failed status reads", async () => {
  assert.match((await render("member", live)).html, /Engage kill switch/);
  assert.doesNotMatch((await render("member")).html, /Disengage kill switch|Run once now/);
  assert.doesNotMatch((await render("viewer", live)).html, /Engage kill switch|Run once now/);
  assert.match((await render("member", null)).html, /Agent status unavailable.*Engage kill switch/);
  assert.match((await render("unavailable")).html, /Band access could not be verified/);
  const settings = (await render("viewer", live, { tab: "settings" })).html;
  assert.match(settings, /<fieldset disabled=""[^>]*>.*Autonomy.*booking@example.com/);
  assert.doesNotMatch(settings, /Save settings|Add opt-out|Remove opt-out/);
});

test("activity filters, pagination, band time and message drawer render recorded actions", async () => {
  const { html, reads } = await render("viewer", live, { tab: "activity", kind: "first_pitch", status: "blocked", page: "2" });
  assert.deepEqual(reads, ["/booking-agent/status", "/booking-agent/actions?kind=first_pitch&status=blocked&page=2"]);
  assert.match(html, /Jun 1, 2030, 10:00 PM.*First pitch.*Example Hall.*•••@example.com.*This address or domain has opted out/);
  assert.match(html, /page=3/);
  assert.match((await render("viewer", live, { tab: "activity" })).html, /agent hasn’t done anything yet.*Settings.*Booking agent docs/);

  let opened = false, harness;
  const { ActivityTable } = loadWebModule(base + "console-client.tsx", { imports: { ...deps, react: {
    useState: (...args) => harness.useState(...args), useRef: () => ({ current: { showModal: () => { opened = true; } } })
  } } });
  harness = mountComponent(ActivityTable);
  const props = { actions: [action], timeZone: live.timeZone };
  elements(harness.render(props)).find(({ props }) => props["aria-label"]?.startsWith("View")).props.onClick();
  assert.ok(opened);
  const detail = renderToStaticMarkup(harness.render(props));
  assert.match(detail, /Example pitch.*Example message.*Policy reasons.*This address or domain has opted out/);
});
