import test from "node:test";
import assert from "node:assert/strict";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function campaignForm(initialCampaigns = []) {
  const requests = [];
  let mounted;
  const { BookingCampaignsClient } = loadWebModule("../src/app/(app)/booking-campaigns/booking-campaigns-client.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span", EmptyState: "div" },
      "@/components/buyer-contact-linker": { BuyerContactLinker: "contact-linker" },
      "./pitch-templates": { PitchTemplates: "pitch-templates" },
      "@/lib/api": { scopedApiFetch: () => async (path, init) => { requests.push({ path, init }); return { id: "example-campaign" }; } },
      "@/lib/observability/analytics": { track() {} },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      react: { useState: (initial) => mounted.useState(initial), useEffect: () => {} }
    }
  });
  mounted = mountComponent(BookingCampaignsClient);
  const props = {
    artistId: "example-band", accessState: "manage", campaignsLoaded: true, loadError: null,
    bookingProfile: { profile: { genres: ["rock"] }, ready: true, missing: [] },
    initialCampaigns, qualifiedProspects: [], contacts: [], sprints: []
  };
  const form = () => elements(mounted.render(props)).find(({ type }) => type === "form");
  return {
    requests,
    name: () => {
      const label = elements(form()).find(({ type, props: attrs }) => type === "label" &&
        elements(attrs.children).some(({ props: child }) => child?.children === "Campaign name"));
      return elements(label).find(({ type }) => type === "input").props;
    },
    async submit() {
      form().props.onSubmit({ preventDefault() {} });
      await new Promise(setImmediate);
    }
  };
}

test("a band's first campaign can be created with the name it shows", async () => {
  const form = campaignForm();
  assert.equal(form.name().value, "First booking outreach");
  await form.submit();
  assert.equal(form.requests.length, 1);
  assert.equal(form.requests[0].init.json.name, "First booking outreach");
  assert.equal(form.name().value, "", "a second tap cannot create the same campaign again");
});

test("a later campaign asks for a name instead of looking already named", () => {
  const form = campaignForm([{
    id: "example-campaign", name: "First booking outreach", status: "draft", deliveryMode: "draft_only",
    defaultFollowUpDays: 7, recipients: [], approvalRequestId: null, approvalState: null
  }]);
  assert.equal(form.name().value, "");
  assert.equal(form.name().placeholder, "Name this campaign");
});
