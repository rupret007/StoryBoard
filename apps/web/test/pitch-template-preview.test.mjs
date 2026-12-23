import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { bookingCopyLintViolations, bookingTemplateVariables } from "@storyboard/shared";
import { loadWebModule } from "./component-harness.mjs";

const { PitchTemplates } = loadWebModule("../src/app/(app)/booking-campaigns/pitch-templates.tsx", {
  imports: {
    "@storyboard/ui": { SurfaceCard: "section" },
    "@/lib/api": { scopedApiFetch: () => assert.fail("preview called the API") },
    "next/navigation": { useRouter: () => ({}) }
  }
});

test("first-pitch preview uses the saved press kit once and leaves no label when absent", () => {
  const url = "https://example.test/press";
  const templates = [
    { id: "first", kind: "pitch_first", name: "First pitch", version: 1, bodyTemplate: "Hi {{contactName}}. Would you be open to a show?" },
    { id: "second", kind: "pitch_followup", name: "Check in", version: 1, bodyTemplate: "Hi {{contactName}}. Checking in." }
  ];
  const preview = (pressKitUrl) => renderToStaticMarkup(createElement(PitchTemplates, {
    artistId: "example-band", isOwner: false, templates,
    previewValues: {
      ...Object.fromEntries(bookingTemplateVariables.map((variable) => [variable, ""])),
      artistName: "Stalemate", contactName: "Example Booker", pressKitUrl
    }
  }));
  const withLink = preview(url);
  assert.equal(withLink.split(url).length - 1, 1);
  assert.ok(withLink.includes(`Would you be open to a show?\n\nPress kit: ${url}`));
  assert.deepEqual(bookingCopyLintViolations(withLink), []);
  const withoutLink = preview("");
  assert.ok(withoutLink.includes("Would you be open to a show?"));
  assert.doesNotMatch(withoutLink, /Press kit:|{{pressKitUrl}}/);
});

test("follow-up templates preview tentative dates with years and preserve first-pitch copy", () => {
  const firstDates = "Open dates we can offer: Fri, Mar 12; Sat, Mar 13.";
  const html = renderToStaticMarkup(createElement(PitchTemplates, {
    artistId: "example-band", isOwner: true, templates: [],
    previewValues: {
      ...Object.fromEntries(bookingTemplateVariables.map((variable) => [variable, ""])),
      artistName: "Example Quartet", contactName: "Example Booker", openDates: firstDates
    }
  }));
  assert.equal(html.split("Draft preview · Sample details").length - 1, 2);
  assert.equal(html.split(firstDates).length - 1, 1);
  assert.ok(html.includes("Dates to discuss: Fri, Mar 12, 2027; Sat, Mar 13, 2027."));
});
