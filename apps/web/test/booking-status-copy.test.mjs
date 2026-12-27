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

test("a manager can pause a pitch, choose a resume date and review cancelled drafts", async () => {
  const requests = [];
  function row(patch = {}, accessState = "manage", followUpTimeZone = null) {
    const render = campaignClient(async (path, init) => { requests.push([path, init.method, init.json.followUpDueAt]); });
    const recipient = { id: "hall", status: "sent", sendEvidence: "verified", prospect: { id: "venue", name: "Riverside Hall" },
      followUpDueAt: "2027-02-08T16:00:00Z", ...patch };
    const tree = render({ accessState, initialCampaigns: [{ id: "run", name: "Spring", status: "active", followUpTimeZone, recipients: [recipient] }] });
    const card = elements(tree).find(({ type }) => type.name === "CampaignCard");
    const item = elements(card.type(card.props)).find(({ type }) => type.name === "RecipientRow");
    return elements(item.type(item.props));
  }
  const pause = nodes => nodes.find(node => node.type === "button" && text(node) === "Pause follow-ups");
  assert.equal(pause(row({}, "read_only")), undefined);
  pause(row()).props.onClick();
  const paused = row({ followUpDueAt: null });
  assert.ok(paused.some(node => text(node).includes("Follow-ups paused")));
  assert.equal(pause(paused), undefined);
  const input = paused.find(node => node.type === "input" && node.props.type === "date");
  input.props.onChange({ target: { value: "2027-02-12" } });
  input.props.onBlur({ currentTarget: { value: "2027-02-12" } });
  await new Promise(setImmediate);
  assert.deepEqual(requests, [
    ["/booking-campaigns/run/recipients/hall", "PATCH", null],
    ["/booking-campaigns/run/recipients/hall", "PATCH", "2027-02-12T12:00:00.000Z"]
  ]);
  const optedOut = row({ followUpDueAt: null, followUpOptedOut: true });
  assert.equal(optedOut.some(node => node.type === "input" && node.props.type === "date"), false);
  assert.ok(optedOut.some(node => text(node).includes("opted out")));
  // One instant, two local preparation dates. Due dates remain calendar days.
  const evening = { followUpHistory: [{ step: 1, status: "pending", preparedAt: "2027-02-09T06:30:00Z" }] };
  for (const [zone, day] of [["America/Los_Angeles", "Feb 8, 2027"], ["America/Chicago", "Feb 9, 2027"]]) {
    const nodes = row(evening, "manage", zone);
    assert.ok(nodes.some(node => text(node).includes("Waiting for review") && text(node).includes(day)));
    assert.equal(nodes.find(node => node.type === "input" && node.props.type === "date").props.value, "2027-02-08");
  }
  const stopped = row({ status: "declined", followUpHistory: [{ step: 1, status: "expired", preparedAt: "2027-02-08T16:00:00Z" }] });
  assert.equal(pause(stopped), undefined);
  assert.ok(stopped.some(node => text(node).includes("Follow-up history")));
  assert.ok(stopped.some(node => text(node).includes("Cancelled") && text(node).includes("Feb 8, 2027")));
});
