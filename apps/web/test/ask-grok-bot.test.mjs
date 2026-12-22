import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(root, "src", file), "utf8");

test("Ask Grok Bot posts one escalation and promises approval, never a send", () => {
  const src = read("components/ask-grok-bot.tsx");
  assert.match(src, /apiFetch<EscalationResult>\("\/grokbot\/escalations"/);
  assert.match(src, /It never sends anything on its own\./);
  assert.match(src, /GROKBOT_LOW_CONFIDENCE = 0\.6/);
  for (const kind of ["call", "negotiate", "research", "other"]) assert.match(src, new RegExp(`${kind}: "`));
  assert.match(src, /min-h-11/);
});

test("Ask Grok Bot appears on a reply thread (with low-confidence suggestion), a booking and a venue", () => {
  const inbox = read("app/(app)/booking-inbox/booking-inbox-client.tsx");
  assert.match(inbox, /<AskGrokBot[\s\S]*replyId=\{reply\.id\}[\s\S]*suggested=\{reply\.analysisMode !== "logged" && \(reply\.intent === "unknown" \|\| \(reply\.analyzedAt != null && \(reply\.confidence \?\? 0\) < GROKBOT_LOW_CONFIDENCE\)\)\}/);
  assert.match(inbox, /<SurfaceCard id=\{`reply-\$\{reply\.id\}`\}>/);
  assert.match(read("app/(app)/booking/booking-client.tsx"), /<AskGrokBot[\s\S]*opportunityId=\{o\.id\}/);
  assert.match(read("app/(app)/venues/venues-client.tsx"), /<AskGrokBot[\s\S]*defaultKind="call"[\s\S]*venueId=\{venue\.id\}/);
});
