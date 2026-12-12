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

test("holds copy keeps UTC days and redacts notes, priority, and contact details", () => {
  const text = formatHoldsCopyText([
    {
      id: "hold-secret",
      title: "Email bob@exa\u00ADmple.com",
      venueName: "Example Hall",
      date: "2026-12-12",
      expiresOn: "2026-12-12",
      priority: "Call 214\u200B555\u200B1234",
      notes: "See https://notes.example/a?token=secret and sk-abcdefghijklmnop"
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
  ], NOW);
  assertPlain(text);
  assert.match(text, /^Holds/);
  assert.match(text, /Email \[redacted\] at Example Hall/);
  assert.match(text, /Ends soon/);
  assert.match(text, /Dec 12/);
  assert.match(text, /\(today\)/);
  assert.match(text, /priority Call \[redacted\]/);
  assert.match(text, /notes See \[redacted\] and \[redacted\]/);
  assert.match(text, /Undated room — No last day/);
  assert.equal(text.includes("Old date"), false);
  assert.equal(text.includes("Gone Room"), false);
  assert.equal(text.includes("Dec 11"), false);
  assert.equal(text.includes("bob@"), false);
  assert.equal(text.includes("214"), false);
  assert.equal(text.includes("token=secret"), false);
  assert.equal(text.includes("sk-"), false);
  assert.equal(text.includes("hold-secret"), false);
  assert.equal(text.includes("@"), false);

  assert.equal(formatHoldsCopyText([], NOW), "No active holds.");
  assert.equal(formatHoldsCopyText(null, NOW), "No active holds.");
  assert.equal(formatHoldsCopyText([{ title: "Past", expiresOn: "2026-12-01", date: "2026-12-01" }], NOW), "No active holds.");
});
