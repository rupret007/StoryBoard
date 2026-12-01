import assert from "node:assert/strict";
import test from "node:test";
import { buildBookingLoop } from "@storyboard/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

test("the loop renders setup for a new band and highlights the first actionable step", async () => {
  const artistId = "test-band";
  let replyCount = 0;
  const { default: BookingLoopPage } = loadWebModule("../src/app/(app)/booking-loop/page.tsx", {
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
  assert.match(firstRun, /href="\/setup"/);
  assert.doesNotMatch(firstRun, /aria-current="step"/);
  replyCount = 2;
  const active = renderToStaticMarkup(await BookingLoopPage());
  assert.match(active, /aria-current="step"[^]*?Replies to handle<\/h2><span[^>]*>2<\/span>/);
  assert.doesNotMatch(active, /href="\/setup"/);
});

test("the weekly campaign entry loads the active band's template and only submits draft delivery", async () => {
  const template = { id: "test-template", bodyTemplate: "Test Band pitch for {{prospectName}}." };
  const artistId = "test-band";
  const requests = [];
  const { default: CampaignPage } = loadWebModule("../src/app/(app)/booking-campaigns/page.tsx", {
    imports: {
      "@storyboard/ui": { PageHeader: "header" },
      "./booking-campaigns-client": { BookingCampaignsClient: "campaign-client" },
      "@/lib/api-server": {
        serverBandAccess: async () => ({ artistId, isOwner: true, accessState: "manage" }),
        serverApiFetch: async (path, init) => {
          assert.equal(init.artistId, artistId);
          return path === "/document-templates/latest-pitch" ? template : [];
        }
      }
    }
  });
  const { BookingCampaignsClient } = loadWebModule("../src/app/(app)/booking-campaigns/booking-campaigns-client.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span", EmptyState: "div" },
      "@/components/buyer-contact-linker": { BuyerContactLinker: "contact-linker" },
      "@/lib/api": {
        scopedApiFetch: (scope) => async (path, init) => requests.push({ scope, path, init })
      },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  const component = mountComponent(BookingCampaignsClient);
  const page = await CampaignPage({ searchParams: Promise.resolve({ from: "weekly-loop" }) });
  const props = elements(page).find(({ type }) => type === "campaign-client").props;
  const form = () => elements(component.render(props)).find(({ type }) => type === "form");
  const fields = elements(form());
  assert.equal(fields.find(({ type }) => type === "textarea").props.value, template.bodyTemplate);
  assert.ok(!fields.some(({ type, props }) => type === "option" && props.value === "send_on_execution"));
  assert.deepEqual(requests, []);
  fields.find(({ type, props }) => type === "input" && props.placeholder)
    .props.onChange({ target: { value: "Test weekly batch" } });
  form().props.onSubmit({ preventDefault() {} });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].scope, artistId);
  assert.equal(requests[0].path, "/booking-campaigns");
  assert.equal(requests[0].init.json.deliveryMode, "draft_only");
  assert.equal(requests[0].init.json.bodyTemplate, template.bodyTemplate);
});
