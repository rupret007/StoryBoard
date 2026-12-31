import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

test("Duder leads with the venue and next step before any disclaimer, once", () =>
  checkPitchAnswer({ artistName: "River Crossing" }));

test("Home leads with the venue and next step before any disclaimer, once", () =>
  checkPitchAnswer({ variant: "home" }));

async function checkPitchAnswer(props) {
  const venue = {
    venueName: "The Lantern Room", recordId: "room", href: "/prospects#prospect-room",
    bucket: "ready_for_review", evidenceKind: "gmail_draft", evidenceDate: "2026-12-24",
    action: "Open the Gmail draft and decide whether a person should send it.",
    reason: "A Gmail draft exists from 2026-12-24. Creating the draft did not send it."
  };
  const stateDetail = "Tulsa. This read did not call a model, send mail, write a calendar event, or contact a venue.";
  const result = {
    bandName: "River Crossing", mode: "deterministic", proposal: null,
    answer: stateDetail + "\n• " + venue.venueName + " - " + venue.action + " Evidence: gmail_draft",
    marketPitch: { city: "Tulsa", state: "ready", incomplete: false, stateDetail, venues: [venue] },
    citations: [{ id: venue.recordId, label: venue.venueName, href: venue.href }]
  };
  const html = await renderAnswer(props, "Who should we pitch in Tulsa?", result);
  const text = html.replace(/<[^>]*>/g, " ");
  const answer = text.indexOf(venue.venueName);
  assert.ok(answer >= 0);
  const next = text.search(/decide whether to send/i);
  assert.doesNotMatch(next < 0 ? text : text.slice(0, next), /did not call|nothing (?:was|has been)|does not send|no AI key|recorded facts only|no model|I (?:didn’t|haven’t) (?:send|sent)/i);
  assert.ok(next > answer);
  assert.doesNotMatch(text, /gmail_draft|Evidence:|Ready for human review/);
  assert.equal(html.split('href="' + venue.href + '"').length - 1, 1);
}

const draftDisclaimer = /private draft|nothing (?:booked|sent|has|was|is)|did not (?:book|send)|haven[’']t (?:booked|sent)|this draft stays/i;
const plan = {
  today: "2027-03-25", signOff: "",
  request: { city: "Tulsa", month: "March", year: "2027", days: [5], slot: "opening" }
};

test("Duder shows the hold and the band’s decision before any draft disclaimer", async () => {
  const calendar = {
    city: "Tulsa", today: plan.today, zone: "America/Chicago",
    nights: [{ date: "2027-03-26", sources: [{ kind: "hold", href: "/booking#hold" }] }]
  };
  const html = await renderAnswer({}, "Find us a Friday opening slot in Tulsa in March 2027", {
    bandName: "River Crossing", bookingPlan: { ...plan, calendar }
  }, { Date: class extends Date { constructor() { super("2027-03-25T15:00:00Z"); } } });
  const text = html.replace(/<[^>]*>/g, " ");
  const hold = text.indexOf("Fri, Mar 26, 2027");
  assert.ok(hold >= 0);
  assert.doesNotMatch(text.slice(0, hold), draftDisclaimer);
  assert.match(text, /review the hold with the band, then decide which dates to offer/i);
  const note = text.indexOf("This draft stays on this page");
  assert.ok(note > hold && note > text.indexOf("decide which dates to offer"));
  assert.equal(html.split('href="/booking#hold"').length - 1, 1);
});

test("Duder asks for the missing year before the fields or a disclaimer", async () => {
  const html = await renderAnswer({}, "Find us a Friday opening slot in Tulsa in March", {
    bandName: "River Crossing", bookingPlan: { ...plan, request: { ...plan.request, year: "" } }
  });
  const question = html.indexOf("Which year");
  assert.ok(question >= 0 && question < html.indexOf("Destination city"));
  assert.doesNotMatch(html.slice(0, question), draftDisclaimer);
});

async function renderAnswer(props, question, result, globals = {}) {
  let panel;
  const { AskStoryBoardPanel } = loadWebModule("../src/app/(app)/manager/ask-storyboard-panel.tsx", {
    globals: { AbortSignal, ...globals },
    imports: {
      react: {
        useState: value => panel.useState(value), useRef: value => panel.useRef(value), useEffect() {}
      },
      "@/components/visible-band": { useVisibleBand: () => "band" },
      "@/lib/api": { scopedApiFetch: () => async () => result },
      "@/components/approval-card/inline-approval-card": { InlineApprovalCard: "div" }
    }
  });
  panel = mountComponent(AskStoryBoardPanel);
  const render = () => panel.render({ artistId: "band", ...props });
  elements(render()).find(node => node.type === "input").props.onChange({ target: { value: question } });
  elements(render()).find(node => node.type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  return renderToStaticMarkup(render());
}

const { ManagerClient } = loadWebModule("../src/app/(app)/manager/manager-client.tsx", {
  imports: {
    "next/navigation": { useRouter: () => ({}) },
    "@storyboard/ui": { SurfaceCard: ({ children }) => children, Badge: ({ children }) => children },
    "@/lib/observability/analytics": {},
    "./manager-cadence-card": {},
    "./ask-storyboard-panel": loadWebModule("../src/app/(app)/manager/ask-storyboard-panel.tsx", {
      imports: {
        "@/components/visible-band": { useVisibleBand: () => "band" },
        "@/lib/api": { scopedApiFetch: () => {} },
        "@/components/approval-card/inline-approval-card": {},
        "./market-pitch-desk-card": { MarketPitchDeskCard: () => null }
      }
    })
  }
});

function renderOpening(items) {
  return renderToStaticMarkup(ManagerClient({
    activeArtistId: "band", canManage: true, initialFollowThrough: { items }
  }));
}

test("Duder names the uncertain request and the check to make before any warning", () => {
  const request = "Add The Lantern Room to Google Calendar";
  const html = renderOpening([{
    recommendationId: "show", title: "Prepare The Lantern Room logistics", outcome: "accepted",
    state: "blocked", stage: "execution_unknown", target: { kind: "approval", id: "calendar", title: request },
    detail: `BandDuder recorded an execution attempt for “${request}” but no final result. It is not safe to call this executable or retry it automatically.`,
    nextAction: "Open Approvals and reconcile the provider result before taking another action.",
    destination: { href: "/approvals", label: "Reconcile approval" }
  }]);
  const text = html.replace(/<[^>]*>/g, " ");
  const next = text.search(/record what you find/i);
  assert.doesNotMatch(next < 0 ? text : text.slice(0, next), /not safe|nothing (?:was|has)|did not|don[’']t (?:run|retry)|will not retry/i);
  assert.ok(text.includes(request) && text.indexOf(request) < next);
  assert.match(text.slice(next), /don[’']t run .* again/i);
  assert.doesNotMatch(text, /execution attempt|provider|reconcile/i);
  assert.match(html, /href="\/approvals#needs-reconciliation"/);
});

test("Duder counts a completed task once across updates and keeps distinct tasks with the same name", () => {
  const task = (id, verb) => ({
    recommendationId: verb + id, title: verb + " task: Confirm soundcheck", outcome: "completed",
    state: "completed", stage: "internal_change_complete", target: { kind: "task", id, title: "Confirm soundcheck" },
    destination: { href: "/tasks", label: "View task" }
  });
  const html = renderOpening([task("a", "Update"), task("a", "Add"), task("b", "Add")]);
  assert.match(html, /Handled \(2\)/);
  assert.equal(html.match(/Confirm soundcheck/g)?.length, 2);
  assert.equal(html.match(/href="\/tasks"/g)?.length, 2);
});

test("Duder separates a request still running from work already handled", () => {
  const html = renderOpening([{
    recommendationId: "loft", title: "Prepare The Loft logistics", outcome: "accepted",
    state: "in_motion", stage: "execution_in_progress", target: { kind: "approval", title: "Add The Loft to Google Calendar" },
    detail: "Its bounded provider call may still be running.", nextAction: "Wait for the execution lease.",
    destination: { href: "/approvals#execution-in-progress", label: "View execution" }
  }, {
    recommendationId: "hall", title: "Prepare West End logistics", outcome: "completed",
    state: "completed", stage: "internal_change_complete", target: { kind: "approval", title: "Create Drive folder for West End", status: "executed" },
    detail: "All 1 linked approval has a recorded executed result.", nextAction: "No execution step remains."
  }]);
  const text = html.replace(/<[^>]*>/g, " ");
  assert.match(text, /In progress \(1\).*The Loft.*wait.*Handled \(1\).*West End/i);
  assert.doesNotMatch(text, /provider call|execution|executed result/i);
});

test("Duder distinguishes a failed request, a closed decision and a test run", () => {
  const opening = (stage, status, detail) => renderOpening([{
    recommendationId: "show", title: "Prepare The Lantern Room logistics", state: "blocked", stage,
    target: { kind: "approval", id: "calendar", title: "Add The Lantern Room to Google Calendar", status },
    detail, nextAction: "Check the provider action.", destination: { href: "/approvals", label: "Open approvals" }
  }]);
  const failed = opening("approval_failed", "failed", "This outside action is stopped.");
  const rejected = opening("approval_rejected", "rejected", "No provider action is authorized.");
  const simulated = opening("approval_simulated", "simulated", "The linked approval ran through a mock adapter.");
  assert.doesNotMatch(failed + rejected + simulated, /provider action|mock adapter|outside action/i);
  assert.match(failed, /didn’t finish.*record what you find.*href="\/approvals#needs-reconciliation"/i);
  assert.match(rejected, /was rejected.*new request/i);
  assert.match(simulated, /test.*not a real Calendar or Drive result/i);
});

test("Duder puts the checked result and next step before any warning about repeating the request", () => {
  const request = "Add The Lantern Room to Google Calendar";
  const opening = (status, href, remainingApprovalTitle) => renderOpening([{
    recommendationId: "show", title: "Prepare The Lantern Room logistics", state: "blocked", stage: "reconciled",
    target: { kind: "approval", id: "calendar", title: request, status, remainingApprovalTitle },
    detail: `A band member found an outside effect for “${request}”. This does not prove the full batch succeeded.`,
    nextAction: "Open the provider result and linked workflow. Record a task for any CRM correction.",
    destination: { href, label: "View reconciliation" }
  }]);
  const checked = opening("reconciled_external_effect", "/approvals#reconciled");
  const text = checked.replace(/<[^>]*>/g, " ");
  const next = text.search(/add a task/i);
  assert.doesNotMatch(next < 0 ? text : text.slice(0, next), /does not prove|nothing (?:was|has)|did not|don[’']t run|do not run/i);
  assert.ok(text.includes(request) && text.indexOf(request) < next);
  assert.match(text.slice(next), /don’t run .* again/i);
  assert.match(checked, /href="\/approvals#reconciled"/);
  const mixed = opening("reconciled_external_effect", "/approvals#needs-reconciliation", "Create Drive folder for The Lantern Room");
  assert.match(mixed, /Create Drive folder for The Lantern Room/);
  assert.match(mixed, /check the other requests.*add a task.*don’t run .* again.*href="\/approvals#needs-reconciliation"/i);
  const closed = opening("reconciled_no_external_effect", "/approvals#reconciled");
  assert.match(closed, /found no change.*new request.*closed/i);
  assert.doesNotMatch((checked + mixed + closed).replace(/<[^>]*>/g, " "), /outside effect|CRM|provider|reconciliation/i);
});

test("Duder counts each event once across availability updates, even when two shows have the same name", () => {
  const event = (id, title) => ({
    recommendationId: title + id, title, outcome: "completed", state: "in_motion", stage: "event_active",
    target: { kind: "event", id, title: "West End Hall", status: "confirmed" },
    detail: "West End Hall is the authoritative event created or advanced by this recommendation.",
    destination: { href: "/operations/events/" + id, label: "Open event" }
  });
  const html = renderOpening([event("a", "Sam: available for West End Hall"), event("a", "Add event: West End Hall"), event("b", "Add event: West End Hall")]);
  assert.match(html, /In progress \(2\)/);
  assert.doesNotMatch(html, /authoritative event|Add event:/);
  assert.equal(html.match(/href="\/operations\/events\/a"/g)?.length, 1);
  assert.equal(html.match(/href="\/operations\/events\/b"/g)?.length, 1);
});

test("Duder leads each venue with the pitch facts and the band's decision before disclaimers", async () => {
  const venues = [{
    venueName: "Broadway Hall", recordId: "sent", href: "/booking#sent", bucket: "follow_up_due",
    evidenceKind: "provider_send", evidenceDate: "2026-12-22",
    reason: "A provider-confirmed send is recorded. This list did not prepare or send it.",
    action: "Prepare a follow-up for human review."
  }, {
    venueName: "The Lantern Room", recordId: "new", href: "/prospects#new", bucket: "ready_for_review",
    evidenceKind: "qualified_prospect", reason: "Check the saved booking email before using it. Nothing has been sent.",
    action: "Prepare a pitch for human review."
  }, {
    venueName: "The Bluebird", recordId: "waiting", href: "/booking#waiting", bucket: "awaiting_reply",
    evidenceKind: "manual_report", evidenceDate: "2026-12-28", followUpDueOn: "2027-01-05",
    reason: "A person reported a send. That report is not provider delivery.", action: "Check the original mailbox."
  }];
  const html = await renderAnswer({}, "Who should we pitch in Tulsa?", {
    bandName: "River Crossing", answer: "This read did not call a model.", citations: [],
    marketPitch: { city: "Tulsa", state: "ready", venues }
  });
  const text = html.replace(/<[^>]*>/g, " ");
  const next = text.search(/decide whether to draft a pitch/i);
  assert.doesNotMatch(next < 0 ? text : text.slice(0, next), /did not|nothing has been|provider-confirmed|human review/i);
  assert.match(text, /Broadway Hall.*Dec 22, 2026.*check.*reply.*decide whether to follow up.*The Lantern Room.*booking email.*decide whether to draft/i);
  assert.match(text, /The Bluebird.*reported.*Dec 28, 2026.*Jan 5, 2027.*original mailbox/i);
});

test("Duder puts the agreed work and the check to make before any disclaimer or close action", () => {
  const title = "Confirm load-in at The Lantern Room";
  const request = {
    recommendationId: "load-in", title, outcome: "accepted", actionType: "create_task",
    state: "needs_action", stage: "needs_tracking", canMutate: true, canReconcile: true,
    target: { kind: "recommendation", id: "load-in", title, status: "accepted" },
    detail: "This legacy recommendation was accepted without a linked task, decision, project, event, or approval. Acceptance alone is not evidence that work happened.",
    nextAction: "Create or link the real work record, or mark the recommendation complete if the band already handled it.",
    destination: { href: "/manager", label: "Review recommendation" }
  };
  const html = renderOpening([request]);
  const text = html.replace(/<[^>]*>/g, " ");
  const next = text.search(/check with the band/i);
  assert.doesNotMatch(next < 0 ? text : text.slice(0, next), /not evidence|nothing (?:has|was|is)|does not prove|did not|no action|haven[’']t/i);
  assert.ok(text.indexOf(title) >= 0 && text.indexOf(title) < next);
  assert.match(text, /band agreed.*check with the band.*done.*note.*Close after review/i);
  assert.doesNotMatch(html, /legacy recommendation|real work record|href="\/manager"/);
  assert.match(html, /<button class="sb-btn-primary"[^>]*>Close after review/);
  assert.doesNotMatch(renderOpening([{ ...request, canReconcile: false }]), /Close after review|close it with a note/i);
});

test("Duder shows the current project once, with its status and the decision still up to the band", () => {
  const project = (id, status, verb) => ({
    recommendationId: verb + id, title: verb + " Winter EP release", outcome: "completed",
    outcomeAt: "2026-09-14T17:00:00Z", // When the band created the project or generated its plan.
    state: status === "completed" ? "completed" : status === "active" ? "in_motion" : "blocked",
    stage: status === "completed" ? "internal_change_complete" : "project_active",
    target: { kind: "project", id, title: "Winter EP release", status },
    detail: "“Winter EP release” is the authoritative project created or advanced by this recommendation.",
    destination: { href: "/operations/projects/" + id, label: "Open project" }
  });
  const updates = (id, status) => [project(id, status, "Create project:"), project(id, status, "Build the plan for")];
  const html = renderOpening([...updates("ep", "paused"), ...updates("previous", "completed")]);
  const text = html.replace(/<[^>]*>/g, " ");
  assert.match(text, /Winter EP release.*paused.*decide whether to resume.*Open project.*Handled \(1\)/i);
  assert.doesNotMatch(text, /authoritative project|Create project:|Build the plan|More to review/i);
  assert.equal(text.match(/Winter EP release/g)?.length, 2);
  assert.doesNotMatch(text, /Completed Sep/);
  for (const id of ["ep", "previous"]) assert.equal(html.split('href="/operations/projects/' + id + '"').length - 1, 1);
  assert.match(renderOpening(updates("ep", "active")), /In progress \(1\).*next milestone/i);
  assert.match(renderOpening(updates("ep", "cancelled")), /cancelled.*check who/i);
});

test("Handled distinguishes closing a task review from completing the task", () => {
  const title = "Confirm load-in at The Lantern Room";
  const html = renderOpening([{
    recommendationId: "load-in", title, outcome: "completed", actionType: "create_task",
    state: "completed", stage: "reconciled", outcomeAt: "2026-12-30T17:00:00Z",
    target: { kind: "recommendation", id: "load-in", title, status: "completed" },
    detail: "A band member reviewed and closed this receipt. This records reconciliation only; it is not evidence that a provider action ran or succeeded.",
    nextAction: "No automatic retry or execution will occur. Use the authoritative linked record if new work is needed."
  }]);
  const text = html.replace(/<[^>]*>/g, " ");
  assert.doesNotMatch(text, /receipt|reconciliation|provider|execution|authoritative|Close after review/i);
  assert.match(text, /Handled \(1\).*Confirm load-in.*closed the review.*doesn’t mark the task done.*Closed/i);
});

test("Handled explains a closed review without claiming the requested change happened", () => {
  for (const actionType of ["prepare_event_logistics_approvals", "generate_project_plan", "create_decision"]) {
    const title = "Set up Friday’s show";
    const html = renderOpening([{
      recommendationId: "show", title, outcome: "completed", outcomeReason: "reconciled", actionType,
      state: "completed", stage: "reconciled", outcomeAt: "2026-12-30T17:00:00Z",
      target: { kind: "recommendation", id: "show", title, status: "completed" },
      detail: "A band member reviewed and closed this receipt. This records reconciliation only; it is not evidence that a provider action ran or succeeded.",
      nextAction: "No automatic retry or execution will occur."
    }]);
    const text = html.replace(/<[^>]*>/g, " ");
    assert.match(text, /Handled \(1\).*Friday’s show.*closed the review.*doesn’t confirm.*change.*Closed Dec 30/i);
    assert.doesNotMatch(text, /receipt|reconciliation|provider|execution|task done|Close after review/i);
  }
});

test("Duder shows the driver choice inline before Mark handled, even before band setup", () => {
  const html = renderOpening([{
    recommendationId: "driver", title: "Pick a trailer driver", outcome: "accepted", actionType: null,
    state: "needs_action", stage: "needs_tracking", canMutate: true, target: { kind: "recommendation" },
    detail: "Remy can’t drive on Friday.", nextAction: "Ask Nova or Len to take the trailer.",
    destination: null
  }]);
  assert.match(html, /Pick a trailer driver.*Remy.*Friday.*Ask Nova or Len.*Mark handled/);
  assert.doesNotMatch(html, /Review recommendation|href="\/manager"|Add a task/);
});

test("a suggestion the band marked handled has a date and no further work", () => {
  const html = renderOpening([{
    recommendationId: "driver", title: "Pick a trailer driver", outcome: "completed", outcomeReason: "already_handled",
    state: "completed", stage: "internal_change_complete", outcomeAt: "2026-12-30T17:00:00Z",
    target: { kind: "recommendation", id: "driver", status: "completed" },
    detail: "The accepted internal change is recorded as complete and has no ongoing linked work.",
    nextAction: "Review the observed result when deciding what should happen next."
  }]);
  assert.match(html, /Handled \(1\).*Pick a trailer driver.*band marked this suggestion handled.*Dec 30, 2026/i);
  assert.doesNotMatch(html, /internal change|observed result|Mark handled|Review recommendation/i);
});

test("a different-city answer points to the booking controls without a second pitch list", async () => {
  const html = await renderAnswer({}, "Who should we pitch in Milwaukee?", {
    bandName: "River Crossing", answer: "The active booking push is in Madison. Start a Milwaukee sprint.",
    citations: [{ id: "markets", label: "Open Market sprints", href: "/booking?tab=venues#market-sprints" }]
  });
  assert.match(html, /Madison.*Milwaukee.*href="\/booking\?tab=venues#market-sprints"/);
  assert.doesNotMatch(html, /market-pitch-desk|Copy brief/);
});

test("saved Duder chat also replaces the closed review warning for members and viewers", () => {
  const item = {
    recommendationId: "show", title: "Prepare Friday’s show", outcome: "completed",
    state: "completed", stage: "reconciled", actionType: "prepare_event_logistics_approvals",
    target: { kind: "recommendation", status: "completed" },
    statusLabel: "Closed after human reconciliation", detail: "A band member reviewed and closed this receipt.",
    nextAction: "No automatic retry or execution will occur."
  };
  const message = { id: "chat", role: "assistant", content: "Friday’s plan", citations: [],
    proposedActions: [{ ...item, followThrough: item }] };
  for (const canManage of [true, false]) {
    const html = renderToStaticMarkup(ManagerClient({
      activeArtistId: "band", canManage, initialConversation: { id: "chat", messages: [message] }
    }));
    const text = html.replace(/<[^>]*>/g, " ");
    assert.match(text, /closed the review.*doesn’t confirm the change happened/i);
    assert.doesNotMatch(text, /receipt|reconcil|automatic retry|execution/i);
  }
});
