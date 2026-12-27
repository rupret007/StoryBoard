import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

export function campaignClient(respond) {
  let mounted;
  const { BookingCampaignsClient } = loadWebModule("../src/app/(app)/booking-campaigns/booking-campaigns-client.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span", EmptyState: "div" },
      "@/components/buyer-contact-linker": { BuyerContactLinker: "contact-linker" },
      "./pitch-templates": { PitchTemplates: "pitch-templates" },
      "@/lib/api": { scopedApiFetch: () => respond },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      react: { useState: (initial) => mounted.useState(initial), useEffect: () => {} }
    }
  });
  mounted = mountComponent(BookingCampaignsClient);
  const defaults = {
    artistId: "example-band", accessState: "manage", campaignsLoaded: true, loadError: null,
    bookingProfile: { profile: { genres: ["rock"] }, ready: true, missing: [] },
    initialCampaigns: [], qualifiedProspects: [], contacts: [], sprints: []
  };
  return (props = {}) => mounted.render({ ...defaults, ...props });
}

export function campaignRecipientRow(campaign, respond, accessState = "manage") {
  const render = campaignClient(respond);
  const card = elements(render({ initialCampaigns: [campaign], accessState })).find(node => node.type?.name === "CampaignCard");
  const item = elements(card.type(card.props)).find(node => node.type?.name === "RecipientRow");
  return elements(item.type(item.props));
}
