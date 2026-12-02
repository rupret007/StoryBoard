import assert from "node:assert/strict";
import test from "node:test";
import {
  artistBookingProfileSchema,
  bookingAgentSettingsSchema,
  buildEpk,
  defaultBookingAgentSettings,
  templateVariableErrors
} from "@storyboard/shared";
import { buildDemoWorkspace } from "../../../scripts/demo-data.mjs";

const now = new Date("2030-12-31T23:59:59Z");

function fixtureStrings(value) {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object") return Object.values(value).flatMap(fixtureStrings);
  return [];
}

test("demo contacts and links use reserved example domains and omit phone numbers", () => {
  const demo = buildDemoWorkspace(now);
  const emails = demo.venues.map(({ contact }) => contact.email);
  assert.equal(emails.length, 12);
  assert.equal(new Set(emails).size, emails.length);
  for (const email of emails) assert.match(email, /^[^\s@]+@example\.(?:com|org)$/);

  for (const value of fixtureStrings(demo)) {
    for (const [email] of value.matchAll(/[^\s<>]+@[^\s<>]+/g)) {
      assert.match(email, /^[^\s@]+@example\.(?:com|org)$/);
    }
    for (const [url] of value.matchAll(/(?:[a-z][a-z\d+.-]*:)?\/\/[^\s<>]+/gi)) {
      assert.match(new URL(url, "https://example.com").hostname, /^example\.(?:com|org)$/);
    }
    for (const [domain] of value.matchAll(/\b(?:[a-z\d-]+\.)+[a-z]{2,}\b/gi)) {
      assert.match(domain, /^example\.(?:com|org)$/);
    }
    assert.doesNotMatch(value.replaceAll(/\b\d{4}-\d{2}-\d{2}\b/g, ""), /\d[\d.() -]{6,}\d/);
  }
});

test("demo agent settings keep safety defaults and sample dates follow the supplied clock", () => {
  for (const clock of [now, new Date("2040-02-28T00:00:00Z")]) {
    const demo = buildDemoWorkspace(clock);
    assert.deepEqual(demo, buildDemoWorkspace(clock));
    const { enabled, killSwitchEngaged, autonomyLevel, minFeeMinor, blackoutDates } = demo.bookingAgentSettings;
    assert.deepEqual({ enabled, killSwitchEngaged, autonomyLevel }, {
      enabled: false, killSwitchEngaged: true, autonomyLevel: "draft_only"
    });
    assert.ok(minFeeMinor > 0);
    assert.ok(blackoutDates.length > 0);
    bookingAgentSettingsSchema.parse({ ...defaultBookingAgentSettings, ...demo.bookingAgentSettings });
    for (const date of blackoutDates) assert.ok(new Date(`${date}T00:00:00Z`) > clock);
    for (const { targetDate, task } of demo.opportunities) {
      assert.ok(targetDate > clock);
      assert.ok(task.dueAt > clock && task.dueAt < targetDate);
    }
  }
});

test("demo pipeline, pitch templates and EPK preview can use the sample records", () => {
  const demo = buildDemoWorkspace(now);
  assert.deepEqual(demo.artist, { slug: "demo-band", name: "Demo Band" });
  assert.deepEqual(demo.opportunities.map(({ stage }) => stage), ["target", "outreach", "conversation", "offer"]);
  assert.deepEqual(demo.venues.filter(({ prospect }) => prospect.status === "converted").map(({ ref }) => ref),
    demo.opportunities.map(({ venueRef }) => venueRef));
  assert.deepEqual(demo.templates.map(({ kind }) => kind), ["pitch_first", "pitch_followup"]);
  for (const { bodyTemplate } of demo.templates) assert.deepEqual(templateVariableErrors(bodyTemplate), []);

  const bookingProfile = artistBookingProfileSchema.parse(demo.bookingProfile);
  const epk = buildEpk({
    name: demo.artist.name,
    bookingProfile,
    bandMembers: demo.lineup.map((member) => ({ ...member, active: true }))
  });
  assert.deepEqual(epk.completeness, []);
  assert.match(epk.bookingPitch, /Fictional press-kit draft/);
});
