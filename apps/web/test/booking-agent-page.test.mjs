import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";
import shared from "@storyboard/shared";

const base = "../src/app/(app)/booking-agent/";
const deps = {
  "next/link": { default: ({ prefetch, scroll, ...props }) => createElement("a", props) },
  "next/navigation": { useRouter: () => ({ refresh() {} }) },
  "@/lib/api": { scopedApiFetch: (artistId) => assert.equal(artistId, "test-band") },
  "@storyboard/ui": { SurfaceCard: "section", Badge: "span", PageHeader: ({ title }) => title }
};
const live = { ...shared.defaultBookingAgentSettings, enabled: true, killSwitchEngaged: false };
const action = { id: "action-1", createdAt: "2030-06-02T03:00:00Z", kind: "first_pitch", status: "blocked",
  decision: "block", reasons: ["opt_out"], targetEmail: "•••@example.com", targetName: "Example Hall", subject: "Example pitch", body: "Example message" };

const step = (id, done) => ({ id, title: `Step ${id}`, done, detail: `Detail ${id}.`, href: `/example/${id}` });
const readySetup = { artistId: "test-band", completed: 6, total: 6, nextStepId: null,
  steps: ["booking_profile", "venues", "press_kit", "templates"].map((id) => step(id, true)) };
const newBandSetup = { ...readySetup, completed: 0, nextStepId: "booking_profile",
  steps: ["booking_profile", "venues", "press_kit", "templates"].map((id) => step(id, false)) };

async function render(role, settings = shared.defaultBookingAgentSettings, query = {}, flags = {}, setup = readySetup) {
  const reads = [];
  const { default: Page } = loadWebModule(base + "page.tsx", { globals: { URLSearchParams }, imports: {
    ...deps, "./booking-agent-client": loadWebModule(base + "booking-agent-client.tsx", { imports: deps }),
    "./console-client": loadWebModule(base + "console-client.tsx", { imports: deps }),
    "./agent-setup-guide": loadWebModule(base + "agent-setup-guide.tsx", { imports: deps }),
    "@/lib/api-server": {
      serverBandAccess: async () => {
        if (role === "unavailable") throw new Error("Unavailable");
        return { artistId: "test-band", isOwner: role === "owner", canManage: role !== "viewer" };
      },
      serverApiFetch: async (path, options) => {
        assert.equal(options.artistId, "test-band");
        reads.push(path);
        if (path === "/setup-status") { if (!setup) throw new Error("Unavailable"); return setup; }
        if (path.endsWith("/status")) return settings && { settings, realSendingEnabled: false, schedulerEnabled: false, ...flags,
          today: { pitched: 2, drafted: 1, approval_requested: 0, sent: 0, blocked: 1 }, openEscalations: 0, dueFollowUps: 0 };
        if (path === "/booking-profile/open-dates") return { dates: ["2030-06-07", "2030-06-08"], weekdays: [5, 6], horizonDays: 60 };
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
  assert.deepEqual(reads, ["/setup-status", "/booking-agent/status", "/booking-profile/open-dates"]);
  assert.match(html, /<time dateTime="2030-06-07">.*<time dateTime="2030-06-08">/);
  assert.match(html, /Agent OFF.*Booking agent paused.*Agent delivery: simulated.*Scheduler: OFF/);
  assert.match(html, /First pitches evaluated.*Sent \(mock\) \/ daily cap.*0 \/ 10.*Open escalations.*Follow-ups due now/);
  assert.match(html, /Disengage kill switch.*disabled="">Run once now/);
  assert.match((await render("owner", { ...live, killSwitchEngaged: true })).html, /Agent stopped.*Booking agent paused/);
  assert.match((await render("owner", live)).html, /Agent enabled · Draft only.*Engage kill switch.*>Run once now/);
  assert.match((await render("owner", live, {}, { realSendingEnabled: true, schedulerEnabled: true })).html,
    /Agent delivery: simulated.*Manual run disabled by server settings.*Scheduler: ON.*disabled="">Run once now/);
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
  assert.match(html, /<caption[^>]*>Booking agent activity · America\/Chicago<\/caption>/);
  assert.match(html, /<th scope="col">Decision<\/th>/);
  assert.match((await render("viewer", live, { tab: "activity" })).html, /agent hasn’t done anything yet.*Settings.*Booking agent docs/);

  let opened = false, harness;
  const { ActivityTable } = loadWebModule(base + "console-client.tsx", { imports: { ...deps, react: {
    useState: (...args) => harness.useState(...args), useRef: () => ({ current: { showModal: () => { opened = true; } } })
  } } });
  harness = mountComponent(ActivityTable);
  const props = { actions: [action], timeZone: live.timeZone };
  let focused = false;
  elements(harness.render(props)).find(({ props }) => props["aria-label"]?.startsWith("View")).props.onClick({
    currentTarget: { focus: () => { focused = true; } }
  });
  assert.ok(focused);
  assert.ok(opened);
  const detail = renderToStaticMarkup(harness.render(props));
  assert.match(detail, /<dialog aria-modal="true" aria-labelledby="agent-action-title"[^>]*>.*<form[^>]*method="dialog".*id="agent-action-title">Action detail/);
  assert.match(detail, /Example pitch.*Example message.*Policy reasons.*This address or domain has opted out/);
});

test("console tabs pair with panels and only the selected view is exposed", async () => {
  const { html } = await render("viewer", live, { tab: "activity" });
  assert.match(html, /role="tablist" aria-label="Booking agent"/);
  for (const tab of ["overview", "activity", "replies", "holds", "audit", "settings"]) {
    const selected = tab === "activity";
    assert.match(html, new RegExp(`href="/booking-agent\\?tab=${tab}" role="tab" id="agent-tab-${tab}"[^>]*aria-selected="${selected}" aria-controls="agent-panel-${tab}" tabIndex="${selected ? 0 : -1}"`, "i"));
    assert.match(html, new RegExp(`role="tabpanel" id="agent-panel-${tab}" aria-labelledby="agent-tab-${tab}" ${selected ? 'tabindex="0"' : 'hidden=""'}`, "i"));
  }
});

test("console arrows wrap and move focus, while Space activates the focused link", () => {
  const { BookingAgentTabs } = loadWebModule(base + "console-client.tsx", { imports: { ...deps, react: {
    useState: (...args) => harness.useState(...args)
  } } });
  const harness = mountComponent(BookingAgentTabs);
  const tabs = ["overview", "activity", "settings"].map((id) => ({ id, label: id, href: `/booking-agent?tab=${id}` }));
  const renderTabs = () => elements(harness.render({ tabs, activeTab: "overview" }));
  const tabElements = () => renderTabs().filter(({ props }) => props.role === "tab");
  let focus = 0, clicked;
  const anchors = tabs.map(({ href }, index) => ({
    focus: () => { focus = index; tabElements()[index].props.onFocus(); },
    click: () => { clicked = href; },
    closest: () => ({ querySelectorAll: () => anchors })
  }));
  const key = (key) => {
    let prevented = false;
    tabElements()[focus].props.onKeyDown({ key, currentTarget: anchors[focus], preventDefault: () => { prevented = true; } });
    return prevented;
  };
  for (const [name, expected] of [["ArrowLeft", 2], ["ArrowRight", 0], ["End", 2], ["Home", 0], ["ArrowRight", 1]]) {
    assert.ok(key(name));
    assert.equal(focus, expected);
    assert.equal(tabElements()[focus].props.tabIndex, 0);
    assert.equal(tabElements()[0].props["aria-selected"], true);
  }
  assert.equal(clicked, undefined);
  assert.ok(key(" "));
  assert.equal(clicked, "/booking-agent?tab=activity");
  assert.equal(key("Enter"), false); // Native link activation.
  assert.equal(key("Tab"), false);
  renderTabs().find(({ props }) => props.role === "tablist").props.onBlur({
    currentTarget: { contains: () => false }, relatedTarget: null
  });
  assert.equal(tabElements()[0].props.tabIndex, 0);
});

test("a new band sees what to set up first; a ready band, other tabs and failed reads do not", async () => {
  const fresh = (await render("owner", shared.defaultBookingAgentSettings, {}, {}, newBandSetup)).html;
  assert.match(fresh, /data-testid="agent-setup-guide".*Set up these first.*Nothing is sent/);
  assert.match(fresh, /href="\/example\/booking_profile"[^>]*>Step booking_profile<\/a> - Detail booking_profile\./);
  assert.match(fresh, /href="\/example\/venues".*href="\/example\/templates"/);
  assert.doesNotMatch(fresh, /Step press_kit/); // not something the agent needs
  assert.match(fresh, /href="\/setup\?goal=dates"[^>]*>See all Get started steps/);
  assert.match(fresh, /Disengage kill switch/); // controls are still there
  const partial = { ...newBandSetup, steps: newBandSetup.steps.map((item) => item.id === "venues" ? item : { ...item, done: true }) };
  const some = (await render("owner", shared.defaultBookingAgentSettings, {}, {}, partial)).html;
  assert.match(some, /Step venues/);
  assert.doesNotMatch(some, /Step booking_profile|Step templates/);
  assert.doesNotMatch((await render("owner")).html, /agent-setup-guide/);
  assert.doesNotMatch((await render("owner", shared.defaultBookingAgentSettings, {}, {}, null)).html, /agent-setup-guide/);
  const other = await render("owner", shared.defaultBookingAgentSettings, { tab: "activity" }, {}, newBandSetup);
  assert.doesNotMatch(other.html, /agent-setup-guide/);
  assert.ok(!other.reads.includes("/setup-status"));
});

test("only owners see the collapsible sending health card, and Check now reads checks for the active band", async () => {
  const owner = await render("owner");
  assert.match(owner.html, /<details><summary[^>]*>.*Sending health.*Check now/);
  assert.ok(!owner.reads.includes("/booking-agent/sending-health"));
  for (const role of ["member", "viewer"]) assert.doesNotMatch((await render(role)).html, /Sending health/);

  let harness, reads = 0;
  const { SendingHealthCard } = loadWebModule(base + "console-client.tsx", { imports: { ...deps,
    react: { useState: (...args) => harness.useState(...args) },
    "@/lib/api": { scopedApiFetch: (artistId) => async (path, init) => {
      assert.equal(artistId, "test-band");
      assert.equal(path, "/booking-agent/sending-health");
      assert.equal(init.method ?? "GET", "GET");
      reads++;
      return { ready: false, checkedAt: "2031-06-02T12:00:00Z", checks: [
        { id: "dkim", status: "pass", message: "Key published.", fix: null },
        { id: "spf", status: "warn", message: "IP unverified.", fix: "Set the sending IP." },
        { id: "dmarc", status: "fail", message: "Policy missing.", fix: "Publish a DMARC record." }
      ] };
    } }
  } });
  harness = mountComponent(SendingHealthCard);
  const props = { artistId: "test-band" };
  const button = elements(harness.render(props)).find(({ props }) => props.children === "Check now");
  assert.equal(reads, 0);
  await button.props.onClick();
  assert.equal(reads, 1);
  assert.match(renderToStaticMarkup(harness.render(props)), /DKIM.*pass.*SPF.*warn.*Set the sending IP.*DMARC.*fail.*Publish a DMARC record/);
});

test("booking agent separates mock mail from real internal changes at both controls", async () => {
  for (const tab of ["settings", "overview"]) {
    const { html } = await render("owner", live, { tab });
    assert.match(html, /Agent emails are simulated/);
    assert.match(html, /create, confirm or release holds/);
    assert.match(html, /channel pause/i);
    assert.doesNotMatch(html, /All automation paused|sends only when|human to send from Approvals/);
    if (tab === "settings") assert.match(html, /Auto within limits - simulate eligible emails/);
  }
});
