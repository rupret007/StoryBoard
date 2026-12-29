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

function bookingPage({ artistId, role, opportunities = [], steps = [] }) {
  return loadWebModule("../src/app/(app)/booking/page.tsx", {
    imports: {
      "@storyboard/ui": { PageHeader: ({ description }) => description, SurfaceCard: "article", Badge: "span" },
      "next/link": { default: "a" },
      "@/components/controlled-automation-card": { ControlledAutomationLink: () => null },
      "@/components/booking-source": { bookingSource: async () => null },
      "@/components/connect-gmail-banner": { ConnectGmailBanner: () => "Manage email accounts" },
      "./booking-tabs": { BookingTabs: () => null },
      "./follow-up-today": { FollowUpToday: () => "Follow up today" },
      "./booking-client": { BookingClient: () => "Pipeline" },
      "./holds-panel": { HoldsPanel: () => null },
      "@/lib/api-server": {
        serverSession: async () => ({ currentArtistId: artistId, memberships: [{ artistId, role }] }),
        serverApiFetch: async (path, init) => {
          assert.equal(init.artistId, artistId);
          if (path === "/booking-opportunities") return opportunities;
          if (path === "/booking-loop") return { targets: [], steps };
          return path === "/dashboard/insights" ? { opportunityRisks: [] } : [];
        }
      }
    }
  }).default;
}

test("Booking leads with the active pitch, its UTC day and one next step before any no-send note", async () => {
  const title = "The Lantern Room — Glass Harbor";
  const BookingPage = bookingPage({
    artistId: "test-band", role: "member",
    opportunities: [
      { id: "other", title: "Friday residency", venue: { name: "Another room" }, stage: "target" },
      { id: "pitch", title, stage: "offer", targetDate: "2027-03-12T00:00:00Z" }
    ]
  });
  const render = async (params) => renderToStaticMarkup(await BookingPage({ searchParams: Promise.resolve(params) }));
  const page = await render({});
  const lead = page.split("Follow up today")[0];
  assert.ok(lead.includes(title), "Expected the active booking before the queues");
  assert.match(lead, /<h1 aria-describedby="booking-summary".*<section id="booking-summary".*The Lantern Room/);
  assert.doesNotMatch(lead.slice(0, lead.indexOf(title)), /will not send a pitch|a person still books/i);
  assert.match(lead, /The Lantern Room — Glass Harbor.*Offer.*Mar 12, 2027.*href="\/booking\?opportunity=pitch#opportunity-pitch".*Review offer/);
  assert.equal(lead.match(/<a /g)?.length, 1);
  assert.ok(page.indexOf("Manage email accounts") > page.indexOf(title));
  const focused = (await render({ opportunity: "other" })).split("Follow up today")[0];
  assert.match(focused, /Friday residency.*Another room.*Want to play.*No target date/);
  assert.doesNotMatch(focused, /The Lantern Room|Mar 12/);
});

test("booking previews the first three actions and links to the full weekly loop", async () => {
  const artistId = "test-band";
  const BookingPage = bookingPage({
    artistId, role: "viewer",
    steps: ["replies", "offers", "holds", "advance", "settle"].map((id, i) => ({
      id, title: id, count: i, href: "/booking-loop",
      items: [{ id, label: `Example ${id}`, detail: "Example detail", href: `/example/${id}` }]
    }))
  });
  const page = await BookingPage({ searchParams: Promise.resolve({}) });
  assert.deepEqual(elements(page).filter(node => node.props.artistId === artistId).map(node => node.key),
    ["today-test-band", "holds-test-band", "pipeline-test-band"]);
  const markup = renderToStaticMarkup(page);
  assert.doesNotMatch(markup, /Manage email accounts/);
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

test("Booking shows the latest booked date when no pitch remains open", async () => {
  const booked = { id: "booked", title: "Maple Room", stage: "confirmed", targetDate: "2099-09-11", event: { id: "gig" } };
  const render = async (opportunities) => {
    const Page = bookingPage({ artistId: "band", role: "member", opportunities });
    return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) })).split("Follow up today")[0];
  };
  const past = { ...booked, id: "old", title: "Past date", targetDate: "2000-01-01" };
  const lead = await render([past, booked]);
  assert.match(lead, /Maple Room.*Booked.*Sep 11, 2099.*event=gig.*Check show details in Shows/);
  assert.doesNotMatch(lead, /No open bookings|Title field|Past date/);
  assert.match(await render([past]), /No open bookings/);
  assert.match(await render([booked, { id: "other", title: "Open pitch", stage: "target" }]), /Open pitch.*Want to play/);
});

test("a cancelled gig cannot be the booked show on Booking, even via its link", async () => {
  const cancelled = { id: "pitch", title: "Maple Room", stage: "confirmed", targetDate: "2099-09-11",
    event: { id: "gig", status: "cancelled" } };
  const Page = bookingPage({ artistId: "band", role: "member", opportunities: [cancelled] });
  const lead = async (params) => renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) })).split("Follow up today")[0];
  assert.doesNotMatch(await lead({}), /Booked|Check show details/);
  const focused = await lead({ opportunity: cancelled.id });
  assert.match(focused, /Maple Room.*Cancelled.*event=gig.*View show in Shows/);
  assert.doesNotMatch(focused, /Booked|Check show details/);
});

test("a hand-entered pitch opens the exact booking, with or without a conversation", async () => {
  for (const stage of ["outreach", "conversation"]) {
    const Page = bookingPage({
      artistId: "band", role: "member", opportunities: [{ id: "manual", stage, title: "Maple Room" }]
    });
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) })).split("Follow up today")[0];
    assert.match(html, /Maple Room.*href="\/booking\?opportunity=manual#opportunity-manual".*View booking/);
    assert.doesNotMatch(html, /Campaigns|booking-inbox|tab=replies/);
  }
});

test("a Maybe later room leads Booking when nothing else is open", async () => {
  const later = { id: "later", title: "Maple Room", stage: "nurture", targetDate: "2099-09-11T12:00:00.000Z" };
  const lead = async (opportunities, role = "member") => {
    const Page = bookingPage({ artistId: "band", role, opportunities });
    return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) })).split("Follow up today")[0];
  };
  const closed = { id: "closed", title: "Old pitch", stage: "closed" };
  for (const role of ["member", "viewer"]) {
    const html = await lead([closed, later], role);
    assert.match(html, /Maple Room.*Maybe later.*Sep 11, 2099.*Check when the venue wants to hear from you again.*href="\/booking\?opportunity=later#opportunity-later".*View booking/);
    assert.doesNotMatch(html, /No open bookings|Title field|Old pitch|href="\/venues"/);
  }
  // A saved venue holds the next contact date, so that room opens Venues.
  assert.match(await lead([{ ...later, venue: { name: "Maple Room" } }]), /Maybe later.*href="\/venues".*Check when the venue wants to hear from you again/);
  const booked = { id: "booked", title: "Harbor Hall", stage: "confirmed", targetDate: "2099-10-01", event: { id: "gig" } };
  assert.match(await lead([later, booked]), /Harbor Hall.*Booked/);
  assert.match(await lead([later, { id: "open", title: "Open pitch", stage: "target" }]), /Open pitch.*Want to play/);
  assert.match(await lead([closed]), /No open bookings/);
});
