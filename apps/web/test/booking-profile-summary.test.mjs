import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

const { BookingProfileSummary } = loadWebModule("../src/components/booking-profile-summary.tsx", {
  imports: {
    "@storyboard/ui": { Badge: "span", SurfaceCard: "section" },
    "next/link": { default: "a" }
  }
});

function render(initialProfile) {
  const nodes = elements(BookingProfileSummary({ initialProfile }));
  const badge = nodes.find(({ type }) => type === "span");
  const link = nodes.find(({ type }) => type === "a");
  assert.equal(nodes[0].type, "section");
  assert.equal(nodes[0].props.id, "booking-profile");
  assert.equal(nodes.find(({ type }) => type === "h2").props.children, "Booking profile");
  assert.equal(link.props.href, "/band#booking-profile");
  assert.match(link.props.className, /\bsb-btn-primary\b/);
  assert.ok(!nodes.some(({ type }) => ["form", "input", "textarea", "button"].includes(type)));
  return {
    status: badge.props.children,
    variant: badge.props.variant,
    linkText: link.props.children,
    details: nodes.find(({ type }) => type === "p")?.props.children
  };
}

test("a ready booking profile summarizes the home market, genres, and capacity range", () => {
  assert.deepEqual(render({
    ready: true,
    missing: [],
    profile: {
      id: "test-profile", homeCity: "Example City", homeRegion: "Example Region",
      genres: ["Rock", "Pop"], targetCapacityMin: 100, targetCapacityMax: 200, bookingPitch: "Example pitch"
    }
  }), {
    status: "Ready to book",
    variant: "success",
    linkText: "Edit on Band profile",
    details: "Example City, Example Region · Rock, Pop · Capacity 100–200"
  });
});

test("missing and unavailable profiles use distinct badges and link to add details", () => {
  assert.deepEqual(render({ ready: false, missing: ["home market", "booking pitch"], profile: null }), {
    status: "Missing: home market, booking pitch",
    variant: "warning",
    linkText: "Add on Band profile",
    details: undefined
  });
  assert.deepEqual(render(null), {
    status: "Profile unavailable",
    variant: "warning",
    linkText: "Add on Band profile",
    details: undefined
  });
});

test("a partial profile shows only saved details, including a single capacity bound", () => {
  const missing = ["home market", "at least one genre", "target capacity range", "booking pitch"];
  assert.deepEqual(render({
    ready: false, missing,
    profile: { id: "test-profile", homeRegion: "Example Region", genres: [], targetCapacityMax: 200 }
  }), {
    status: `Missing: ${missing.join(", ")}`,
    variant: "warning",
    linkText: "Add on Band profile",
    details: "Example Region · Capacity maximum 200"
  });
  assert.equal(render({
    ready: false, missing,
    profile: { id: "test-profile", genres: [], targetCapacityMin: 100 }
  }).details, "Capacity minimum 100");
});
