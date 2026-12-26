import assert from "node:assert/strict";
import test from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function assertRecovery(copy, nextStep) {
  assert.match(copy, nextStep);
  assert.doesNotMatch(copy, /\b(?:[45]\d\d|P\d{4}|ECONNREFUSED|approval_requested|API_URL)\b/);
  assert.deepEqual(bookingCopyLintViolations(copy), []);
}

const text = (node) => [node?.props.children].flat()
  .filter((child) => typeof child === "string").join(" ");

function campaignClient(respond) {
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

for (const [actionType, modeCopy] of [
  ["outbound_email_send_batch", /Choose Approve and send to send the batch now, or Approve only and choose Carry out when ready/],
  ["outbound_email_batch", /Execution creates Gmail drafts only\. If Approvals offers Approve and send, choosing it changes the batch to send email/]
]) {
  test(`campaign previews explain the approved delivery choices for ${actionType}`, async () => {
    const requests = [];
    const render = campaignClient(async (path, init) => {
      requests.push([path, init.method]);
      return {
        approval: { actionType },
        previews: [{ recipientId: "example-recipient", to: "booker@example.test", subject: "Example subject", body: "Example pitch", followUpDueAt: "2030-01-14" }]
      };
    });
    const props = {
      initialCampaigns: [{
        id: "example-campaign", name: "Example run", status: "draft", deliveryMode: "draft_only",
        recipients: [{ id: "example-recipient", status: "ready", prospect: { id: "example-hall", name: "Example Hall" } }]
      }]
    };
    const card = elements(render(props)).find(({ type }) => typeof type === "function" && type.name === "CampaignCard");
    const prepare = elements(card.type(card.props)).find(({ props }) => props?.["aria-label"] === "Request draft review for Example run");
    prepare.props.onClick();
    await new Promise(setImmediate);
    const tree = elements(render(props));
    const preview = tree.find((node) => node.type === "p" && text(node).includes("messages are"));
    assertRecovery(text(preview), modeCopy);
    assert.ok(tree.some(({ type, props }) => type === "a" && props.href === "/approvals"));
    assert.deepEqual(requests, [["/booking-campaigns/example-campaign/prepare-approval", "POST"]]);
  });
}

test("the dashboard directs the operator to review saved approval results", async () => {
  const { default: DashboardPage } = loadWebModule("../src/app/(app)/dashboard/page.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span", MetricStat: "div", PageHeader: "header", SurfaceCard: "section" },
      "next/link": { default: "a" },
      "@/components/first-run-checklist": { GetStartedCard: "div" },
      "@/lib/setup-status": { getSetupStatus: async () => null },
      "@/lib/api-server": { serverBandAccess: async () => ({ artistId: "a", memberships: [] }), serverApiFetch: async (path) => {
        if (path === "/dashboard/home") return { artistId: "a", stats: { approvalAttention: { needsReconciliation: 1 } } };
        throw new Error("unavailable");
      } },
      "./home-hub": { HomeHub: "hub" },
      "./coming-up-card": { ComingUpCard: "div" },
      "./today-card": { TodayCard: "div" },
      "./networking-leads-card": { NetworkingLeadsCard: "div" },
      "./whats-working-card": { WhatsWorkingCard: "div" },
      "./who-we-pitched": { WhoWePitched: "div" },
      "./next-show-readiness": { NextShowReadiness: "div", NextShowEmpty: "div" },
      "./bandmate-quick-start": { BandmateQuickStart: "div", BandmateHome: "bandmate-home" }
    }
  });
  const tree = elements(await DashboardPage());
  assert.ok(tree.some(({ type, props }) => type === "h2" && props.children === "Approval results to check"));
  const link = tree.find(({ type, props }) => type === "a" && props.href === "/approvals#needs-reconciliation");
  assert.equal(text(link), "Check in Approvals");
  const guidance = tree.find((node) => node.type === "p" && text(node).includes("will not retry"));
  assertRecovery(text(guidance), /Open Approvals to check what happened before preparing a new request/);
});

test("campaign recipients show follow-up history and only managers can pause or resume", async () => {
  const calls = [];
  const dueAt = "2030-05-14T16:00:00.000Z";
  const prepared = { kind: "prepared", step: 1, at: dueAt };
  const paused = { kind: "paused", dueAt, at: dueAt };
  function row(followUpDueAt, followUpHistory, accessState = "manage") {
    const render = campaignClient(async (path, init) => calls.push([path, init.method, init.json.followUpDueAt]));
    const recipient = { id: "r", status: "sent", prospect: { id: "p", name: "River Hall" }, followUpDueAt, followUpHistory };
    const campaign = { id: "c", status: "active", name: "Spring", recipients: [recipient] };
    const card = elements(render({ initialCampaigns: [campaign], accessState })).find(node => node.type?.name === "CampaignCard");
    const item = elements(card.type(card.props)).find(node => node.type?.name === "RecipientRow");
    return elements(item.type(item.props));
  }
  const button = (nodes, label) => nodes.find(node => node.type === "button" && text(node).includes(label));
  const active = row(dueAt, [prepared]);
  assert.ok(button(active, "Pause follow-ups"));
  button(active, "Pause follow-ups").props.onClick();
  const held = row(null, [prepared, paused]);
  assert.match(held.map(text).join(" "), /Follow-up history/);
  assert.match(held.map(text).join(" "), /Draft prepared/);
  button(held, "Resume follow-ups").props.onClick();
  assert.deepEqual(calls, [null, dueAt].map(value => ["/booking-campaigns/c/recipients/r", "PATCH", value]));
  const viewer = row(null, [prepared, paused], "read_only");
  assert.match(viewer.map(text).join(" "), /Follow-up history/);
  assert.equal(button(viewer, "Resume follow-ups"), undefined);
  const stopped = row(null, [prepared, { kind: "opted_out", cancelled: true, at: dueAt }]);
  assert.match(stopped.map(text).join(" "), /Opted out/);
  assert.match(stopped.map(text).join(" "), /Draft cancelled/);
  assert.equal(button(stopped, "Resume follow-ups"), undefined);
  assert.equal(stopped.find(node => node.type === "input" && node.props.type === "date"), undefined);
});
