/**
 * Logged and Gmail must agree on nurture and on a links ask.
 * Unit tests and manager evals both call failingReplyIntentFixtures().
 */
import { classifyBookingAgentReply } from "./booking-agent-replies";
import { readCampaignReply } from "./campaign-reply-read";
import { readLoggedReply } from "./logged-reply";

export type ReplyIntentFixture = {
  id: string;
  text: string;
  /** nurture: a decline with a re-pitch day. links: needs_info on the logged reader, asks_links on Gmail. */
  expect: "nurture" | "links";
};

export const replyIntentFixtures: readonly ReplyIntentFixture[] = [
  { id: "wed-love-spring", text: "We'd love to hear from you in the spring.", expect: "nurture" },
  { id: "love-spring", text: "love to hear from you in the spring!", expect: "nurture" },
  { id: "hear-demo", text: "I'd really love to hear your demo", expect: "links" },
  { id: "hear-demo-further", text: "I'd really love to hear your demo before we go further.", expect: "links" },
  { id: "hear-samples", text: "I'd really love to hear your samples", expect: "links" },
  { id: "hear-recordings", text: "I'd really love to hear your recordings", expect: "links" }
];

/** Ids that disagree. Empty means the table passed. */
export function failingReplyIntentFixtures(today: string): string[] {
  const failures: string[] = [];
  for (const fixture of replyIntentFixtures) {
    const logged = readLoggedReply(fixture.text, today);
    const gmail = readCampaignReply({
      fromEmail: "booker@example-hall.test",
      subject: "Re: Booking",
      body: fixture.text,
      receivedAt: `${today}T18:00:00.000Z`
    });
    const classified = classifyBookingAgentReply("", fixture.text, today, { checkAutomated: false });
    if (fixture.expect === "nurture") {
      if (logged.intent !== "decline" || logged.optOut || logged.repitch?.repitchOn !== "2027-03-01") failures.push(`${fixture.id}:logged`);
      if (gmail.kind !== "not_booking" || gmail.repitch?.repitchOn !== "2027-03-01" || gmail.suggestedReply !== null) failures.push(`${fixture.id}:gmail`);
    } else {
      if (logged.intent !== "needs_info" || logged.optOut || logged.repitch) failures.push(`${fixture.id}:logged`);
      if (gmail.kind !== "asks_links") failures.push(`${fixture.id}:gmail:${gmail.kind}`);
      if (classified.kind !== "needs_info") failures.push(`${fixture.id}:classify:${classified.kind}`);
    }
  }
  return failures;
}
