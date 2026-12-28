import assert from "node:assert/strict";
import test from "node:test";
import { buildBookingLoop } from "@storyboard/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

test("the loop renders setup for a new band and highlights the first actionable step", async () => {
  const artistId = "test-band";
  let replyCount = 0;
  const { default: BookingLoopPage } = loadWebModule("../src/app/(app)/booking-loop/tab.tsx", {
    imports: {
      "@storyboard/ui": { PageHeader: () => null, SurfaceCard: "section", Badge: "span" },
      "next/link": { default: "a" },
      "@/lib/api-server": {
        serverBandAccess: async () => ({ artistId, canManage: false }),
        serverApiFetch: async (path, init) => {
          assert.equal(path, "/booking-loop");
          assert.equal(init.artistId, artistId);
          return buildBookingLoop({
            artistId, replyCount, campaignFollowUpCount: 0, pipelineFollowUpCount: 0,
            targets: [], hasPitchTemplate: false, hasReadyProspect: false, pendingPitchCount: 0
          });
        }
      }
    }
  });
  const firstRun = renderToStaticMarkup(await BookingLoopPage());
  assert.match(firstRun, /href="\/setup\?goal=dates"/);
  assert.doesNotMatch(firstRun, /aria-current="step"/);
  replyCount = 2;
  const active = renderToStaticMarkup(await BookingLoopPage());
  assert.match(active, /aria-current="step"[^]*?Replies to handle<\/h2><span[^>]*>2<\/span>/);
  assert.doesNotMatch(active, /href="\/setup\?goal=dates"/);
});

test("Booking leads with the active pitch, its UTC day and one next step before any no-send note", async () => {
  const artistId = "test-band";
  const title = "Beer City Music Hall — Rad Dad";
  const { default: BookingPage } = loadWebModule("../src/app/(app)/booking/page.tsx", {
    imports: {
      "@storyboard/ui": { PageHeader: ({ description }) => description, SurfaceCard: "article", Badge: "span" },
      "next/link": { default: "a" },
      "@/components/controlled-automation-card": { ControlledAutomationLink: () => null },
      "@/components/booking-source": { bookingSource: async () => null },
      "./booking-tabs": { BookingTabs: () => null },
      "./follow-up-today": { FollowUpToday: () => "Follow up today" },
      "./booking-client": { BookingClient: () => "Pipeline" },
      "./holds-panel": { HoldsPanel: () => null },
      "@/lib/api-server": { serverApiFetch: async (path) => {
        if (path === "/auth/me") return { currentArtistId: artistId, memberships: [{ artistId, role: "member" }] };
        if (path === "/booking-opportunities") return [
          { id: "other", title: "Another room", stage: "target" },
          { id: "pitch", title, stage: "offer", targetDate: "2027-03-12T00:00:00Z" }
        ];
        if (path === "/booking-loop") return { steps: [] };
        return path === "/dashboard/insights" ? { opportunityRisks: [] } : [];
      } }
    }
  });
  const render = async (params) => renderToStaticMarkup(await BookingPage({ searchParams: Promise.resolve(params) }));
  const page = await render({});
  const lead = page.split("Follow up today")[0];
  assert.ok(lead.includes(title), "Expected the active booking before the queues");
  assert.doesNotMatch(lead.slice(0, lead.indexOf(title)), /will not send a pitch|a person still books/i);
  assert.match(lead, /Beer City Music Hall — Rad Dad.*Offer.*Mar 12, 2027.*Review terms in Replies/);
  assert.equal(lead.match(/<a /g)?.length, 1);
  const focused = (await render({ opportunity: "other" })).split("Follow up today")[0];
  assert.match(focused, /Another room.*Want to play.*No target date/);
  assert.doesNotMatch(focused, /Beer City|Mar 12/);
});

test("booking previews the first three actions and links to the full weekly loop", async () => {
  const artistId = "test-band";
  const { default: BookingPage } = loadWebModule("../src/app/(app)/booking/page.tsx", {
    imports: {
      "@storyboard/ui": { PageHeader: () => null, SurfaceCard: "div", Badge: "span" },
      "next/link": { default: "a" },
      "@/components/controlled-automation-card": { ControlledAutomationLink: () => null },
      "@/components/booking-source": { bookingSource: async () => null },
      "./booking-tabs": { BookingTabs: () => null },
      "./follow-up-today": { FollowUpToday: () => null },
      "./booking-client": { BookingClient: () => null },
      // The holds panel has its own tests (holds-panel.test.mjs).
      "./holds-panel": { HoldsPanel: () => null },
      "@/lib/api-server": { serverApiFetch: async (path, init) => {
        if (path === "/auth/me") return { currentArtistId: artistId, memberships: [{ artistId, role: "viewer" }] };
        assert.equal(init.artistId, artistId);
        if (path === "/booking-loop") return {
          targets: [],
          steps: ["replies", "offers", "holds", "advance", "settle"].map((id, i) => ({
            id, title: id, count: i, href: "/booking-loop",
            items: [{ id, label: `Example ${id}`, detail: "Example detail", href: `/example/${id}` }]
          }))
        };
        return path === "/dashboard/insights" ? { opportunityRisks: [] } : [];
      } }
    }
  });
  const page = await BookingPage({ searchParams: Promise.resolve({}) });
  assert.deepEqual(elements(page).filter(node => node.props.artistId === artistId).map(node => node.key),
    ["today-test-band", "holds-test-band", "pipeline-test-band"]);
  const markup = renderToStaticMarkup(page);
  assert.match(markup, /<section aria-labelledby="next-booking-actions"/);
  assert.match(markup, /href="\/booking\?tab=weekly-loop"[^>]*>See all/);
  assert.match(markup, /\/example\/offers[^]*?Example offers[^]*?\/example\/holds[^]*?\/example\/advance/);
  assert.doesNotMatch(markup, /Example (replies|settle)/);
});

test("the weekly-loop and first-run campaign entries lock delivery to draft_only", async () => {
  const artistId = "test-band";
  const requests = [];
  const template = { id: "tpl-1", kind: "pitch_first", name: "First pitch", version: 1, active: true,
    bodyTemplate: "Subject: Test Band at {{prospectName}}\nHi {{contactName}}, Test Band would love to play." };
  const { default: CampaignPage } = loadWebModule("../src/app/(app)/booking-campaigns/tab.tsx", {
    imports: {
      "@storyboard/ui": { PageHeader: "header" },
      "./booking-campaigns-client": { BookingCampaignsClient: "campaign-client" },
      "./follow-ups-panel": { FollowUpsPanel: "follow-ups-panel" },
      "./short-notice-card": { ShortNoticeCard: "short-notice-card" },
      "./outreach-planner": { OutreachPlanner: "outreach-planner" },
      "./weekend-board-card": { WeekendBoardCard: "weekend-board-card" },
      "./best-dates-card": { BestDatesCard: "best-dates-card" },
      "./trip-routes-card": { TripRoutesCard: "trip-routes-card" },
      "./outcome-learning-card": { OutcomeLearningCard: "outcome-learning-card" },
      "@/lib/api-server": {
        serverBandAccess: async () => ({ artistId, artistName: "Test Band", isOwner: true, canManage: true, accessState: "manage" }),
        serverApiFetch: async (path, init) => {
          assert.equal(init.artistId, artistId);
          if (path === "/document-templates?kind=pitch_first") return [template];
          if (path === "/booking-profile") return {
            profile: { homeCity: "Austin", genres: ["rock"], targetCapacityMin: 100, targetCapacityMax: 400, bookingPitch: "A live set." },
            ready: true, missing: []
          };
          return [];
        }
      }
    }
  });
  const props = async (searchParams) =>
    elements(await CampaignPage({ searchParams: Promise.resolve(searchParams) })).find(({ type }) => type === "campaign-client").props;
  assert.equal((await props({})).lockDraftOnly, false);
  const weekly = await props({ from: "weekly-loop" });
  assert.equal(weekly.lockDraftOnly, true);
  const firstRun = await props({ from: "first-run" });
  assert.equal(firstRun.lockDraftOnly, true);

  const { BookingCampaignsClient } = loadWebModule("../src/app/(app)/booking-campaigns/booking-campaigns-client.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span", EmptyState: "div" },
      "@/components/buyer-contact-linker": { BuyerContactLinker: "contact-linker" },
      "./pitch-templates": { PitchTemplates: "pitch-templates" },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return {}; } },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      react: { useState: (initial) => component.useState(initial), useEffect: () => {} }
    }
  });
  let component = mountComponent(BookingCampaignsClient);
  const form = () => elements(component.render(weekly)).find(({ type }) => type === "form");
  const fields = elements(form());
  assert.ok(!fields.some(({ type, props }) => type === "option" && props.value === "send_on_execution"),
    "weekly loop must not offer send-on-execution");
  assert.ok(fields.some(({ props }) => props?.["data-testid"] === "weekly-loop-draft-only"), "locked draft-only notice is shown");
  fields.find(({ type, props }) => type === "input" && props.placeholder === "First booking outreach")
    .props.onChange({ target: { value: "Test weekly batch" } });
  await form().props.onSubmit({ preventDefault() {} });
  const created = requests.find(({ path }) => path === "/booking-campaigns");
  assert.ok(created, "campaign create request sent");
  assert.equal(created.scope, artistId);
  assert.equal(created.init.json.deliveryMode, "draft_only");

  component = mountComponent(BookingCampaignsClient);
  const firstRunForm = elements(component.render(firstRun)).find(({ type }) => type === "form");
  const firstRunFields = elements(firstRunForm);
  assert.ok(firstRunFields.some(({ props }) => props.children === "This creates a draft. Nothing is sent."));
  assert.ok(!firstRunFields.some(({ props }) => props.value === "send_on_execution"));
  assert.equal(firstRunFields.find(({ type }) => type === "textarea").props.value, "Hi {{contactName}}, Test Band would love to play.");
  requests.length = 0;
  firstRunForm.props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].scope, artistId);
  assert.equal(requests[0].path, "/booking-campaigns");
  assert.equal(requests[0].init.json.deliveryMode, "draft_only");
  assert.equal(requests[0].init.json.subjectTemplate, "Test Band at {{prospectName}}");
  assert.ok(elements(component.render(firstRun)).some(({ props }) =>
    props.children === "Your pitch draft is saved. Nothing has been sent."));
});

test("the follow-ups panel is given the band cadence, not hardcoded 7 and 14", async () => {
  const artistId = "test-band";
  const paths = [];
  const { default: CampaignPage } = loadWebModule("../src/app/(app)/booking-campaigns/tab.tsx", {
    imports: {
      "@storyboard/ui": { PageHeader: "header" },
      "./booking-campaigns-client": { BookingCampaignsClient: "campaign-client" },
      "./follow-ups-panel": { FollowUpsPanel: "follow-ups-panel" },
      "./short-notice-card": { ShortNoticeCard: "short-notice-card" },
      "./outreach-planner": { OutreachPlanner: "outreach-planner" },
      "./weekend-board-card": { WeekendBoardCard: "weekend-board-card" },
      "./best-dates-card": { BestDatesCard: "best-dates-card" },
      "./trip-routes-card": { TripRoutesCard: "trip-routes-card" },
      "./outcome-learning-card": { OutcomeLearningCard: "outcome-learning-card" },
      "@/lib/api-server": {
        serverBandAccess: async () => ({ artistId, artistName: "Test Band", isOwner: true, canManage: true, accessState: "manage" }),
        serverApiFetch: async (path, init) => {
          assert.equal(init.artistId, artistId);
          paths.push(path);
          if (path === "/booking-campaigns/follow-ups/cadence") return { firstDays: 3, secondDays: 5 };
          if (path === "/booking-campaigns/follow-ups") return [{ recipientId: "r1" }];
          return [];
        }
      }
    }
  });
  const panel = elements(await CampaignPage({ searchParams: Promise.resolve({}) }))
    .find(({ type }) => type === "follow-ups-panel");
  assert.ok(paths.includes("/booking-campaigns/follow-ups/cadence"));
  assert.ok(paths.includes("/weekend-board/best-dates"));
  assert.ok(paths.includes("/booking-outreach/workspace"));
  assert.deepEqual(panel.props.cadence, { firstDays: 3, secondDays: 5 });
  assert.equal(panel.props.isOwner, true);
  assert.equal(panel.props.canManage, true);
});
