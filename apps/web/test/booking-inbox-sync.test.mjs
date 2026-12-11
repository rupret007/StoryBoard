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

function load({ onSync }) {
  let component;
  const requests = [];
  const { BookingInboxClient } = loadWebModule(
    "../src/app/(app)/booking-inbox/booking-inbox-client.tsx",
    {
      imports: {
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
            if (path === "/booking-replies") return [];
            if (path === "/booking-replies/settings") return settings;
            return {};
          }
        },
        "@/components/ask-grok-bot": { AskGrokBot: () => null, GROKBOT_LOW_CONFIDENCE: 0 },
        "./reply-read-facts": { ReplyReadFacts: () => null },
        "./offer-check-card": { OfferCheckCard: () => null },
        react: { useState: (initial) => component.useState(initial) }
      }
    }
  );
  component = mountComponent(BookingInboxClient);
  return {
    requests,
    render: () =>
      component.render({
        artistId: "band-a",
        canManage: true,
        isOwner: true,
        initialReplies: [],
        initialSettings: settings
      })
  };
}

const status = (tree) => elements(tree).find((node) => node.props?.role === "status");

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
