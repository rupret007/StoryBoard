import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { buildFirstRunChecklist } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const input = {
  artistId: "test-band", bandName: "Test Band", bookingProfile: {
    homeCity: "Example City", homeRegion: "Example Region", genres: ["Rock"], bookingPitch: "Example pitch",
    targetCapacityMin: 50, targetCapacityMax: 150
  }, bookingPreferences: { minFeeMinor: 0, blackoutDates: [] },
  hasVenueOrLead: true, hasPitchTemplate: true, hasDraftCampaign: false
};
const status = { ...buildFirstRunChecklist(input), operatorId: "test-operator", role: "owner" };
const ui = { PageHeader: ({ actions }) => actions, SurfaceCard: "section" };
const links = { default: "a" };

function fixture() {
  const flags = new Map();
  let mounted;
  const components = loadWebModule("../src/components/first-run-checklist.tsx", {
    imports: {
      "@storyboard/ui": ui,
      "next/link": links,
      react: { useState: (value) => mounted.useState(value), useSyncExternalStore: (_subscribe, snapshot) => snapshot() }
    },
    globals: { Event, window: { localStorage: { getItem: (key) => flags.get(key), setItem: (key, value) => flags.set(key, value) }, dispatchEvent() {} } }
  });
  return {
    components,
    mount(Component) {
      const instance = mountComponent(Component);
      return (props) => { mounted = instance; return instance.render(props); };
    }
  };
}

test("the card shows one next action, then the saved-template path and draft safety copy", () => {
  const { components, mount } = fixture();
  const card = mount(components.GetStartedCard);
  const review = mount(components.PressKitReview);
  const before = renderToStaticMarkup(card({ status }));
  assert.match(before, /4 of 6 steps complete/);
  assert.match(before, /href="\/band\/epk\?from=first-run"[^>]*>Review your press kit/);
  assert.equal(elements(card({ status })).filter(({ type }) => type === "a").length, 1);

  elements(review({ scope: status })).find(({ type }) => type === "button").props.onClick();
  const after = renderToStaticMarkup(card({ status }));
  assert.match(after, /5 of 6 steps complete/);
  assert.match(after, /from=first-run#new-campaign[^>]*>Create your first pitch draft/);
  assert.match(after, /This creates a draft\. Nothing is sent\./);
  assert.equal(card({ status: { ...status, ...buildFirstRunChecklist({ ...input, hasDraftCampaign: true }) } }), null);
});

test("read-only roles see no card and a dismissal is scoped to the operator and band", () => {
  const { components, mount } = fixture();
  const card = mount(components.GetStartedCard);
  for (const role of ["member", "viewer"]) assert.equal(card({ status: { ...status, role } }), null);

  elements(card({ status })).find(({ type }) => type === "button").props.onClick();
  assert.equal(mount(components.GetStartedCard)({ status }), null);
  assert.ok(card({ status: { ...status, operatorId: "example-operator" } }));
  assert.ok(card({ status: { ...status, artistId: "example-band" } }));
});

test("Get started still links to the glossary and demo guide if the checklist cannot load", async () => {
  const { default: SetupPage } = loadWebModule("../src/app/(app)/setup/page.tsx", {
    imports: {
      "@/components/first-run-checklist": { SetupChecklist: "setup-checklist" },
      "@/lib/setup-status": { getSetupStatus: async () => { throw new Error("Example load error"); } },
      "./setup-csv-import": { SetupCsvImport: "setup-csv-import" },
      "@storyboard/ui": ui, "next/link": links
    }
  });
  const html = renderToStaticMarkup(await SetupPage());
  assert.match(html, /href="\/help\/glossary"[^>]*>Glossary/);
  assert.match(html, /demo-workspace\.md/);
  assert.match(html, /Setup progress could not be loaded/);
});

test("booking preferences save only the fee and blocked dates for the selected band", async () => {
  let mounted;
  const requests = [];
  const { BookingAgentClient } = loadWebModule("../src/app/(app)/booking-agent/booking-agent-client.tsx", {
    imports: {
      "@storyboard/ui": ui,
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      react: { useState: (value) => mounted.useState(value) },
      "@/lib/api": { scopedApiFetch: (artistId) => async (path, request) => {
        requests.push([artistId, path, JSON.parse(JSON.stringify(request))]);
        return {};
      } }
    },
    globals: { FormData: class { get(key) { return { minFeeMinor: "0", blackoutDates: "2030-06-15, 2030-06-22" }[key]; } } }
  });
  mounted = mountComponent(BookingAgentClient);
  const fields = elements(mounted.render({
    artistId: status.artistId, isOwner: true, canManage: true,
    settings: { minFeeMinor: null, blackoutDates: [] }, optOuts: null, firstRun: true
  }));
  assert.deepEqual(fields.filter(({ type }) => type === "input").map(({ props }) => props.name), ["minFeeMinor", "blackoutDates"]);
  fields.find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(requests, [[status.artistId, "/booking-agent/settings", {
    method: "PUT", json: { minFeeMinor: 0, blackoutDates: ["2030-06-15", "2030-06-22"] }
  }]]);
});
