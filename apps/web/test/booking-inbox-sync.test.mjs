import assert from "node:assert/strict";
import test from "node:test";
import {
  BOOKING_TERMS_APPLIED_COPY,
  bookingCopyLintViolations,
  bookingReplyNextAction,
  bookingReplySyncNotice
} from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const settings = {
  syncEnabled: true,
  aiAnalysisEnabled: false,
  deploymentEnabled: true,
  scopeReady: true,
  reconnectRequired: false,
  lastSyncedAt: null,
  lastSyncError: null
};

const text = (node) => {
  if (Array.isArray(node)) return node.map(text).join(" ");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return node?.props ? text(node.props.children) : "";
};
const button = (tree, label) =>
  elements(tree).find(({ type, props }) => type === "button" && text({ props }).includes(label));
const settle = () => new Promise(setImmediate);

function load({ onSync, onReplies, onOfferCheck = async () => [], initialReplies = [], initialOfferChecks }) {
  let active;
  const requests = [];
  const { BookingInboxClient } = loadWebModule(
    "../src/app/(app)/booking-inbox/booking-inbox-client.tsx",
    {
      imports: {
        "next/navigation": { useRouter: () => ({ refresh() {} }) },
        "@storyboard/shared": {
          BOOKING_TERMS_APPLIED_COPY,
          bookingReplyNextAction,
          bookingReplySyncNotice
        },
        "@storyboard/ui": {
          Badge: ({ children }) => children,
          EmptyState: ({ title }) => title,
          SurfaceCard: ({ children }) => children
        },
        "lucide-react": {
          CalendarClock: () => null,
          CheckCircle2: () => null,
          MailSearch: () => null,
          RefreshCw: () => null,
          Sparkles: () => null
        },
        "@/lib/api": {
          scopedApiFetch: () => async (path, options) => {
            requests.push({ path, options });
            if (path === "/booking-replies/sync") return onSync();
            if (path === "/booking-replies") return onReplies ? onReplies() : initialReplies;
            if (path === "/booking-replies/settings") return settings;
            if (path === "/offer-check") return onOfferCheck();
            return {};
          }
        },
        "@/components/ask-grok-bot": { AskGrokBot: () => null, GROKBOT_LOW_CONFIDENCE: 0.6 },
        "./reply-read-facts": { ReplyReadFacts: () => null },
        "./offer-check-card": { OfferCheckCard: () => null },
        react: { useState: (initial) => active.useState(initial) }
      }
    }
  );
  const mount = (Component) => {
    const mounted = mountComponent(Component);
    return (props) => {
      active = mounted;
      return mounted.render(props);
    };
  };
  const renderInbox = mount(BookingInboxClient);
  const props = {
    artistId: "band-a",
    canManage: true,
    isOwner: true,
    initialReplies,
    initialSettings: settings,
    ...(initialOfferChecks === undefined ? {} : { initialOfferChecks })
  };
  return { requests, mount, render: () => renderInbox(props) };
}

const status = (tree) => elements(tree).find((node) => node.props?.role === "status");
const alert = (tree) => elements(tree).find((node) => node.props?.role === "alert");
const longReply = {
  id: "reply-1",
  subject: "Re: Booking",
  suggestedReplySubject: null,
  suggestedReplyBody: null,
  summary: null,
  confidence: null,
  fromName: null,
  fromEmail: "bookings.department.for.the.example.venue@example-venue-with-a-long-domain-name.test",
  receivedAt: "2027-03-01T15:00:00.000Z",
  processingStatus: "unread",
  intent: "offer",
  analyzedAt: null,
  termsAppliedAt: null,
  snippet: `See https://example.test/${"a".repeat(140)} for the hold calendar`,
  recipient: { prospect: { name: "Example Hall" }, opportunity: null, contact: null, campaign: { name: "Example spring run" } }
};

test("surfaces both the created and the failed counts after a partial sync", async () => {
  const { render, requests } = load({
    onSync: async () => ({ checkedThreads: 5, created: 2, failed: 3 })
  });
  button(render(), "Check for replies").props.onClick();
  await settle();
  await settle();
  const notice = text(status(render()));
  assert.match(notice, /2 new replies found\./);
  assert.match(notice, /3 tracked threads could not be checked\./);
  assert.match(notice, /Check for replies to try again\./);
  assert.deepEqual(bookingCopyLintViolations(notice), []);
  assert.ok(
    requests.some((entry) => entry.path === "/booking-replies/sync"),
    "sync endpoint was called"
  );
});

test("a zero-created, failed-only sync does not claim 0 new replies and asks for a retry", async () => {
  const { render } = load({ onSync: async () => ({ checkedThreads: 4, created: 0, failed: 1 }) });
  button(render(), "Check for replies").props.onClick();
  await settle();
  await settle();
  const notice = text(status(render()));
  assert.doesNotMatch(notice, /0 new/);
  assert.match(notice, /1 tracked thread could not be checked\./);
  assert.match(notice, /Check for replies to try again\./);
  assert.deepEqual(bookingCopyLintViolations(notice), []);
});

test("a failed offer check refresh keeps the last checks on their replies and says so", async () => {
  const initialOfferChecks = [{ id: longReply.id, source: "campaign", version: "first" }];
  let offline = true;
  const { render } = load({
    onSync: async () => ({ checkedThreads: 1, created: 0, failed: 0 }),
    onOfferCheck: async () => {
      if (offline) throw new Error("Network request failed");
      return [{ id: longReply.id, source: "campaign", version: "second" }, { id: "agent-1", source: "agent", version: "first" }];
    },
    initialReplies: [longReply],
    initialOfferChecks
  });
  const shownCheck = (tree) => elements(tree).find((node) => node.props?.reply === longReply)?.props.offerCheck;
  const refresh = async () => {
    button(render(), "Check for replies").props.onClick();
    for (let step = 0; step < 4; step++) await settle();
  };
  assert.equal(shownCheck(render())?.version, "first");
  assert.equal(alert(render()), undefined);

  await refresh();
  assert.equal(shownCheck(render())?.version, "first", "the check does not vanish when its refresh fails");
  const warning = text(alert(render()));
  assert.match(warning, /Offer checks could not be refreshed/);
  assert.deepEqual(bookingCopyLintViolations(warning), []);

  offline = false;
  await refresh();
  assert.equal(shownCheck(render())?.version, "second");
  assert.equal(alert(render()), undefined);
});

test("a failed refresh warns even before any offer has a check, but never repeats the page's own load error", async () => {
  for (const [initialOfferChecks, warns] of [[[], true], [null, false]]) {
    const { render } = load({
      onSync: async () => ({ checkedThreads: 1, created: 1, failed: 0 }),
      onOfferCheck: async () => { throw new Error("Network request failed"); },
      initialReplies: [longReply],
      initialOfferChecks
    });
    button(render(), "Check for replies").props.onClick();
    for (let step = 0; step < 4; step++) await settle();
    assert.equal(Boolean(alert(render())), warns, `initial checks ${JSON.stringify(initialOfferChecks)}`);
  }
});

test("the reply card remounts once a reply is analyzed, so the AI draft is not left stale behind an empty box", () => {
  const unanalyzed = { ...longReply, analyzedAt: null, suggestedReplySubject: null, suggestedReplyBody: null };
  const analyzed = { ...longReply, analyzedAt: "2027-03-02T09:00:00.000Z", suggestedReplySubject: "Re: Booking", suggestedReplyBody: "We can hold that date." };

  const { render: renderBefore, mount } = load({ onSync: async () => ({}), initialReplies: [unanalyzed] });
  const before = elements(renderBefore()).find((node) => node.props?.reply === unanalyzed);
  const after = elements(load({ onSync: async () => ({}), initialReplies: [analyzed] }).render()).find((node) => node.props?.reply === analyzed);
  assert.notEqual(before.key, after.key, "the reply card's key must change once the reply is analyzed, forcing a remount");

  const analyzedTree = mount(after.type)(after.props);
  const body = elements(analyzedTree).find((node) => node.type === "textarea" && node.props["aria-label"] === "Reply body");
  assert.equal(body.props.value, "We can hold that date.", "a fresh mount must seed the draft from the newly analyzed suggestion");
});

test("long reply text and sender addresses wrap inside the card at phone width", () => {
  const { render, mount } = load({ onSync: async () => ({}), initialReplies: [longReply] });
  const card = elements(render()).find((node) => node.props?.reply === longReply);
  const tree = mount(card.type)(card.props);
  const snippet = elements(tree).find((node) => node.type === "p" && text(node) === longReply.snippet);
  assert.match(snippet.props.className, /\bwrap-anywhere\b/);
  const sender = elements(tree).find((node) => node.type === "p" && text(node).includes(longReply.fromEmail));
  assert.match(sender.props.className, /\bwrap-anywhere\b/);
});

test("a successful draft request survives a failed inbox refresh without repeating the POST", async () => {
  const { render, mount, requests } = load({
    initialReplies: [{ ...longReply, suggestedReplyBody: "Can we confirm load-in?" }],
    onReplies: async () => { throw new Error("offline"); }
  });
  const card = elements(render()).find((node) => node.props.reply);
  button(mount(card.type)(card.props), "Preview & request approval").props.onClick();
  await settle();
  assert.match(text(status(render())), /Reply draft is waiting in Approvals.*Reload the page/);
  assert.equal(requests.filter(({ options }) => options?.method === "POST").length, 1);
  assert.equal(requests[0].path, "/booking-replies/reply-1/prepare-approval");
});

test("a decline or a possible schedule change keeps its review action, never Apply or Confirm", () => {
  for (const intent of ["decline", "unknown", "out_of_office", "needs_info", null, "offer", "interested"]) {
    for (const applied of [false, true]) {
      const reply = {
        ...longReply, intent, analyzedAt: longReply.receivedAt,
        termsAppliedAt: applied ? longReply.receivedAt : null, recommendedNextAction: "Check with the room.",
        recipient: { ...longReply.recipient, opportunity: { id: "opp-a" } }
      };
      const { render, mount } = load({ initialReplies: [reply] });
      const card = elements(render()).find((node) => node.props?.reply === reply);
      const tree = mount(card.type)(card.props);
      const actionable = ["offer", "interested"].includes(intent);
      assert.equal(Boolean(button(tree, "Apply reviewed terms")), actionable && !applied, intent);
      assert.equal(Boolean(button(tree, "Confirm booking from this reply")), actionable && applied, intent);
      if (!actionable) assert.match(text(tree), /Check with the room/);
    }
  }
});

test("logged notes retain their source without an automatic AI suggestion, tracked mail keeps its link and threshold", () => {
  const thread = "abcdef1234567890";
  const cases = [
    ["logged", "unknown", null, false],
    ["rules", "unknown", 0.9, true],
    ["rules", "interested", 0.5, true],
    ["rules", "interested", 0.6, false]
  ];
  for (const [analysisMode, intent, confidence, suggested] of cases) {
    const logged = analysisMode === "logged";
    const reply = {
      ...longReply, intent, analysisMode, confidence, analyzedAt: longReply.receivedAt,
      providerThreadId: logged ? null : thread, evidence: { channel: logged ? "phone" : "email" }
    };
    const { render, mount, requests } = load({ initialReplies: [reply] });
    const card = elements(render()).find(node => node.props?.reply === reply);
    const nodes = elements(mount(card.type)(card.props));
    const advice = nodes.find(node => node.props?.replyId === reply.id && node.props?.defaultKind === "negotiate");
    assert.equal(advice.props.suggested, suggested, analysisMode + " " + intent);
    const { provenance } = nodes.find(node => node.props?.provenance).props;
    if (logged) {
      assert.match(provenance.sourceLabel, /phone/i);
      assert.equal(provenance.actionHref, null);
      assert.equal(provenance.noLinkExplanation, "No original link saved");
    } else {
      assert.equal(provenance.actionHref, "https://mail.google.com/mail/u/0/#all/" + thread);
    }
    assert.deepEqual(requests, []);
  }
});

test("the message shows the draft warning and uses the displayed version for a manual answer, even if queue data is missing", async () => {
  const reply = { ...longReply, answer: { version: "v1", state: "test", next: "Test draft. Nothing was sent.", report: "answer" } };
  const { render, mount, requests } = load({ initialReplies: [reply] });
  const card = elements(render()).find(node => node.props?.reply === reply);
  const show = mount(card.type);
  const tree = show(card.props);
  assert.match(text(tree), /Test draft. Nothing was sent/);
  assert.equal(button(tree, "Preview & request approval"), undefined);
  assert.equal(button(show({ ...card.props, canManage: false }), "Phone"), undefined);
  button(tree, "Phone").props.onClick();
  await settle();
  assert.equal(requests[0].path, "/booking-replies/reply-1/answer-report");
  assert.equal(JSON.stringify(requests[0].options.json), JSON.stringify({ action: "answer", channel: "phone", version: "v1" }));
  assert.equal(requests.filter(row => row.options?.method === "POST").length, 1);
});
