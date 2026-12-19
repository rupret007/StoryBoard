import assert from "node:assert/strict";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

const { formatHoldsCopyText } = loadWebModule("../src/lib/holds-copy.ts");
const NOW = new Date("2026-12-12T18:00:00.000Z");

function assertPlain(text) {
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code === 0x0a) continue;
    assert.equal(code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f), false, `control ${code.toString(16)}`);
  }
  assert.equal(/[\u00AD\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/.test(text), false);
}

test("holds copy uses the band's day, keeps expired holds, and redacts contact details", () => {
  const text = formatHoldsCopyText([
    {
      id: "hold-secret",
      title: "Email bob@exa\u00ADmple.com",
      venueName: "Example Hall",
      date: "2026-12-12",
      expiresOn: "2026-12-12",
      priority: "Call 214\u200B555\u200B1234",
      notes: "See https://notes.example/a?token=secret and sk-abcdefghijklmnop. Call (214)555-1234"
    },
    {
      id: "hold-old",
      title: "Old date",
      venueName: "Gone Room",
      date: "2026-12-01",
      expiresOn: "2026-12-11"
    },
    {
      id: "hold-open",
      title: "Undated room",
      venueName: null,
      date: "2026-12-20",
      expiresOn: null,
      notes: "Door code 1234"
    }
  ], NOW, "America/Chicago");
  assertPlain(text);
  assert.match(text, /^Holds/);
  assert.match(text, /Email \[redacted\] at Example Hall/);
  assert.match(text, /Ends soon/);
  assert.match(text, /Dec 12/);
  assert.match(text, /\(today\)/);
  assert.match(text, /priority Call \[redacted\]/);
  assert.match(text, /notes See \[redacted\] and \[redacted\]. Call \[redacted\]/);
  assert.match(text, /Old date at Gone Room/);
  assert.match(text, /expired - ran out/);
  assert.match(text, /Dec 11/);
  assert.match(text, /Undated room - No last day/);
  assert.equal((text.match(/no last day/gi) ?? []).length, 1);
  assert.equal(text.includes("bob@"), false);
  assert.equal(text.includes("214"), false);
  assert.equal(text.includes("555-1234"), false);
  assert.equal(text.includes("token=secret"), false);
  assert.equal(text.includes("sk-"), false);
  assert.equal(text.includes("hold-secret"), false);
  assert.equal(text.includes("@"), false);

  assert.equal(formatHoldsCopyText([], NOW), "No active holds.");
  assert.equal(formatHoldsCopyText(null, NOW), "No active holds.");
  const past = formatHoldsCopyText([{ title: "Past", expiresOn: "2026-12-01", date: "2026-12-01" }], NOW, "America/Chicago");
  assert.match(past, /1 expired hold needs a decision/);
  assert.match(past, /Past/);
  assert.match(past, /expired - ran out/);

  const evening = new Date("2026-12-13T01:00:00.000Z");
  const stillHeld = formatHoldsCopyText([
    { title: "Trees", venueName: "Example Hall", date: "2026-12-12", expiresOn: "2026-12-12" }
  ], evening, "America/Chicago");
  assert.match(stillHeld, /Ends soon/);
  assert.match(stillHeld, /Dec 12/);
  assert.match(stillHeld, /\(today\)/);
  assert.equal(/no active holds/i.test(stillHeld), false);
  assert.equal(stillHeld.includes("expired"), false);
});
