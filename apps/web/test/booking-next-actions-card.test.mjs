import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const sample = {
  generatedAt: "2026-12-04T18:00:00.000Z",
  items: [
    {
      id: "b1",
      title: "Example Hall show",
      venueName: "Example Hall",
      href: "/booking",
      action: "follow_up",
      label: "Follow up",
      reason: "A follow-up is due. Preparing one only creates an approval; nothing is sent.",
      inputs: { followUpDue: true, pendingApproval: false }
    },
    {
      id: "b2",
      title: "Example Room hold",
      venueName: null,
      href: "/booking",
      action: "wait",
      label: "Wait",
      reason: "You reached them recently. Wait for a reply.",
      inputs: { pendingApproval: false }
    }
  ],
  needsPerson: [
    {
      id: "b1",
      title: "Example Hall show",
      venueName: "Example Hall",
      href: "/booking",
      action: "follow_up",
      label: "Follow up",
      reason: "A follow-up is due. Preparing one only creates an approval; nothing is sent.",
      inputs: { followUpDue: true, pendingApproval: false }
    }
  ]
};

function load() {
  const { BookingNextActionsCard } = loadWebModule("../src/app/(app)/booking-inbox/booking-next-actions-card.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section" },
      "next/link": { default: "a" }
    }
  });
  return mountComponent(BookingNextActionsCard);
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");

test("the card lists each booking's next step and says nothing is sent or called", () => {
  const tree = load().render({ view: sample, loadError: false });
  assert.match(text(tree), /1 booking needs a person/);
  assert.match(text(tree), /will not send, call, or change a booking/);
  assert.match(text(tree), /Follow up/);
  assert.match(text(tree), /Example Hall show/);
  assert.match(text(tree), /follow-up is due/i);
  assert.match(text(tree), /Wait/);
  const links = elements(tree).filter(({ type }) => type === "a");
  assert.deepEqual(links.map(({ props }) => props.href), ["/booking", "/booking"]);
});

test("a failed load never looks like an empty list", () => {
  const failed = load().render({ view: null, loadError: true });
  const alert = elements(failed).find(({ props }) => props?.role === "alert");
  assert.match(text(alert), /could not be loaded/);
  const empty = load().render({ view: { items: [], needsPerson: [], generatedAt: "2026-12-04T18:00:00.000Z" }, loadError: false });
  assert.match(text(empty), /No open bookings to advise on/);
  assert.match(text(empty), /will not send, call, or change a booking/);
  assert.equal(elements(empty).find(({ props }) => props?.role === "alert"), undefined);
});

test("inbox copy stays neutral, and the inbox page loads the list", () => {
  const source = text(load().render({ view: sample, loadError: false }));
  assert.deepEqual(bookingCopyLintViolations(source), []);
  const page = readFileSync(new URL("../src/app/(app)/booking-inbox/page.tsx", import.meta.url), "utf8");
  assert.match(page, /serverApiFetch<BookingNextActionsView>\("\/booking-next-actions"/);
  assert.match(page, /<BookingNextActionsCard/);
});
