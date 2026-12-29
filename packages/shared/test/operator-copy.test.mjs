import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(dir, "../../..");
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

function source(relativePath) {
  return readFileSync(join(repoRoot, relativePath), "utf8");
}

function sentenceCount(value) {
  return value
    .replace(/[.!?]+["']?\s*$/g, "")
    .split(/[.!?](?:\s|$)/)
    .map((part) => part.trim())
    .filter(Boolean).length;
}

test("S05 command helper is one human sentence and keeps the silent-send fence", () => {
  assert.equal(sentenceCount(shared.COMMAND_HELPER_COPY), 1);
  assert.match(shared.COMMAND_HELPER_COPY, /nothing sends silently/);
  assert.doesNotMatch(shared.COMMAND_HELPER_COPY, /POST \/commands\/execute/);
  const commandBar = source("apps/web/src/components/command-bar.tsx");
  assert.match(commandBar, /COMMAND_HELPER_COPY/);
  assert.doesNotMatch(commandBar, /POST \/commands\/execute/);
  assert.match(commandBar, /disabled=\{loading \|\| !text\.trim\(\)\}/);
  const shell = source("apps/web/src/components/app-shell.tsx");
  assert.match(shell, /<main id="main"[^>]*pb-\[calc\(5rem\+env\(safe-area-inset-bottom\)\)\]/);
  assert.match(shell, /<CommandPalette/);
  assert.doesNotMatch(shell, /CommandDock|workspace-command-panel/);
  assert.match(shell, /id="main"/);
});

test("S06 welcome accepts an invite URL or token and Team roles carry six-word hints", () => {
  const token = "a".repeat(43);
  assert.equal(shared.parseInviteInput(token), token);
  assert.equal(
    shared.parseInviteInput(`https://storyboard.test/onboarding?invite=${token}`),
    token
  );
  assert.equal(
    shared.parseInviteInput(`/onboarding?invite=${token}&authError=1`),
    token
  );
  assert.equal(shared.parseInviteInput("  "), "");
  assert.equal(shared.TEAM_INVITE_HEADING, "Invite a bandmate");
  for (const role of ["owner", "member", "viewer"]) {
    assert.equal(shared.countHintWords(shared.TEAM_ROLE_HINTS[role].hint), 6);
  }
  assert.equal(shared.TEAM_ROLE_HINTS.owner.label, "Owner");
  assert.equal(shared.TEAM_ROLE_HINTS.member.label, "Member");
  assert.equal(shared.TEAM_ROLE_HINTS.viewer.label, "Viewer");

  const welcome = source("apps/web/src/components/onboarding-gate.tsx");
  assert.match(welcome, /Create workspace/);
  assert.match(welcome, /parseInviteInput/);
  assert.match(welcome, /Paste an invite link or token/);

  const invite = source("apps/web/src/app/(standalone)/onboarding/invite-client.tsx");
  assert.match(invite, /hasInviteInUrl/);
  assert.match(invite, /searchParams\.has\("invite"\)/);
  assert.match(invite, /parseInviteInput/);
  assert.match(invite, /Join band/);

  const team = source("apps/web/src/app/(app)/team/team-client.tsx");
  assert.match(team, /TEAM_INVITE_HEADING/);
  assert.match(team, /No email has been sent/);
  assert.match(team, /TEAM_ROLE_HINTS/);
});

test("S07 no-auto-pitch copy, Add an event path, and Create opportunity stay pinned", () => {
  assert.equal(
    shared.NO_AUTO_PITCH_COPY,
    "BandDuder will not send a pitch; a person still books"
  );
  assert.equal(sentenceCount(shared.NO_AUTO_PITCH_COPY), 1);
  assert.equal(shared.showControlActionLabel("record_gig"), "Add an event");

  const opsPage = source("apps/web/src/app/(app)/operations/page.tsx");
  // Every tab shares the Shows booking card. Only the stage review can imply a send.
  assert.doesNotMatch(opsPage, /NO_AUTO_PITCH_COPY|will not send a pitch|a person still books/i);
  assert.ok(shared.bookingStageReviewCopy("outreach").includes(shared.NO_AUTO_PITCH_COPY));
  assert.doesNotMatch(opsPage, /Travis still books|Travis books/);

  const showControl = source("apps/web/src/app/(app)/operations/operations-show-control.tsx");
  // Browsing a booking cannot send a pitch. Keep the safety copy in the stage review.
  assert.doesNotMatch(showControl, /NO_AUTO_PITCH_COPY/);
  assert.doesNotMatch(showControl, /Travis books/);
  assert.match(showControl, /Add an event/);

  const bookingPage = source("apps/web/src/app/(app)/booking/page.tsx");
  assert.doesNotMatch(bookingPage, /NO_AUTO_PITCH_COPY|will not send a pitch/i);
  assert.doesNotMatch(bookingPage, /Travis books/);

  const bookingClient = source("apps/web/src/app/(app)/booking/booking-client.tsx");
  assert.doesNotMatch(bookingClient, /NO_AUTO_PITCH_COPY|will not send a pitch/i);
  assert.match(bookingClient, /Add booking/);
  assert.doesNotMatch(bookingClient, /Travis books/);

  const events = source("apps/web/src/app/(app)/operations/operations-client.tsx");
  assert.match(events, /id="ops-add-event"/);
});

test("S08 booking next-action and stage review name no individual", () => {
  const nextAction = source("packages/shared/src/ops-next-action.ts");
  // The safety line stays in the stage review below, where a stage is saved.
  assert.doesNotMatch(nextAction, /NO_AUTO_PITCH_COPY/);
  assert.match(nextAction, /When you are ready/);
  assert.doesNotMatch(nextAction, /When Travis is ready|Travis books|Travis still books|when he is ready/);

  const review = source("packages/shared/src/booking-stage-review.ts");
  assert.match(review, /export function bookingStageReviewCopy/);
  assert.match(review, /NO_AUTO_PITCH_COPY/);
  assert.match(review, /after the booker has confirmed/);
  assert.match(review, /When you are ready, closing ends this opportunity's pipeline history/);
  assert.match(review, /When you are ready, this records the stage only/);
  assert.doesNotMatch(review, /Travis/);

  assert.ok(shared.BOOKING_TERMS_APPLIED_COPY.includes(shared.NO_AUTO_PITCH_COPY));
  assert.match(shared.BOOKING_TERMS_APPLIED_COPY, /when you are ready/i);
  assert.doesNotMatch(shared.BOOKING_TERMS_APPLIED_COPY, /Travis/);

  const editor = source("apps/web/src/app/(app)/booking/booking-stage-editor.tsx");
  assert.match(editor, /bookingStageReviewCopy/);
  assert.doesNotMatch(editor, /Travis/);
  assert.doesNotMatch(editor, /NO_AUTO_PITCH_COPY/);

  const inbox = source("apps/web/src/app/(app)/booking-inbox/booking-inbox-client.tsx");
  assert.match(inbox, /BOOKING_TERMS_APPLIED_COPY/);
  assert.doesNotMatch(inbox, /Travis/);

  const showControl = source("apps/web/src/app/(app)/operations/operations-show-control.tsx");
  assert.match(showControl, /Nothing needs attention\./);
  assert.doesNotMatch(showControl, /Current records|No recorded action right now|Review what's recorded below|invent work to fill an empty queue/i);
  assert.match(showControl, /"Open day-of view"/);
  assert.match(showControl, /"Check the schedule and lineup for this show\."/);
  assert.match(showControl, /Add an event/);
});
