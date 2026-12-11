import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

test("the card reveals a new link once and confirms replacement and revocation", async () => {
  let harness, approved = false, copied, issued = 0;
  const active = { active: true, createdAt: "2040-01-01T10:00:00Z", lastUsedAt: "2040-01-01T12:00:00Z" };
  const methods = [];
  const { CalendarFeedCard } = loadWebModule("../src/app/(app)/calendar/calendar-feed-card.tsx", {
    imports: {
      react: { useState: (...args) => harness.useState(...args) },
      "@/lib/api": { apiFetch: async (path, { method = "GET", artistId }) => {
        assert.equal(path, "/calendar-feed");
        assert.equal(artistId, "test-band");
        methods.push(method);
        return method === "POST" ? { url: `https://example.com/calendar-feed/example-${++issued}.ics` } : active;
      } }
    },
    globals: { window: { confirm: () => approved }, navigator: { clipboard: { writeText: async (text) => { copied = text; } } } }
  });
  const props = { artistId: "test-band", initialStatus: { active: false, createdAt: null, lastUsedAt: null } };
  harness = mountComponent(CalendarFeedCard);
  const button = (label) => elements(harness.render(props)).find((element) => element.type === "button" && element.props.children === label);
  const html = () => renderToStaticMarkup(harness.render(props));
  assert.match(html(), /Subscribe to Calendar \(\.ics\)/);
  assert.match(html(), /Holds show as tentative/);
  assert.doesNotMatch(html(), /example.com|Turn off/);
  await button("Create private link").props.onClick();
  assert.match(html(), /readonly.*example-1\.ics/i);
  assert.match(html(), /Created.*Last used/);
  assert.match(html(), /Anyone with this link/);
  await button("Copy").props.onClick();
  assert.match(copied, /example-1\.ics$/);
  await button("Replace link").props.onClick();
  assert.deepEqual(methods, ["POST", "GET"]);
  approved = true;
  await button("Replace link").props.onClick();
  assert.match(html(), /example-2\.ics/);
  assert.doesNotMatch(html(), /example-1\.ics/);
  await button("Turn off").props.onClick();
  assert.doesNotMatch(html(), /example.com/);
  assert.ok(button("Create private link"));
  harness = mountComponent(CalendarFeedCard);
  const reopened = renderToStaticMarkup(harness.render({ ...props, initialStatus: active }));
  assert.match(reopened, /Replace link/);
  assert.doesNotMatch(reopened, /example.com|Create private link/);
});

test("the shows list offers the subscribe control and the day-of page does not", () => {
  const shows = readFileSync(new URL("../src/app/(app)/operations/page.tsx", import.meta.url), "utf8");
  const dayOf = readFileSync(new URL("../src/app/(app)/operations/events/[id]/page.tsx", import.meta.url), "utf8");
  const dayOfClient = readFileSync(new URL("../src/app/(app)/operations/events/[id]/day-of-client.tsx", import.meta.url), "utf8");
  assert.match(shows, /CalendarFeedCard/);
  assert.match(shows, /tab === "events"/);
  assert.doesNotMatch(dayOf, /CalendarFeedCard|calendar-feed/);
  assert.doesNotMatch(dayOfClient, /CalendarFeedCard|calendar-feed/);
});
