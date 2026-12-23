import { BadRequestException } from "@nestjs/common";
import { bandDayLabel } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { campaignDateLists } from "./open-dates";

type Campaign = { id: string; dateWindowStart: Date | null; dateWindowEnd: Date | null };
type Message = { subject: string; body: string };
export type ReminderDates = { start: string | null; end: string | null; nights: string[] };
type ReminderCheck = ReminderDates & { issue?: string };

export function hasWindow(campaign: Campaign) {
  return Boolean(campaign.dateWindowStart || campaign.dateWindowEnd);
}

// Read the band's calendar once per list. Only a rendered draft or a saved
// date claim needs the profile dates of a campaign without a window.
export async function reminderDates(db: Prisma.TransactionClient, artistId: string, now: Date,
  rows: { campaign: Campaign }[], includeOpen = false) {
  const windows = new Map(rows.filter(({ campaign }) => includeOpen || hasWindow(campaign))
    .map(({ campaign }) => [campaign.id, campaign]));
  const results = new Map<string, ReminderCheck>();
  if (!windows.size) return results;
  const profile = await db.artistBookingProfile.findUnique({ where: { artistId }, select: { preferredShowDays: true } });
  const campaigns = [...windows.values()];
  const lists = await campaignDateLists(db, artistId, profile?.preferredShowDays ?? [], now, campaigns);
  campaigns.forEach((campaign, i) => results.set(campaign.id, lists[i]!));
  return results;
}

export function noReminderDates(campaign: Campaign, dates: Map<string, ReminderDates>) {
  return hasWindow(campaign) && !dates.get(campaign.id)?.nights.length;
}

export function reminderLine(nights: string[]) {
  return nights.length
    ? `${nights.length === 1 ? "A date" : "Dates"} to discuss: ${nights.map(bandDayLabel).join("; ")}.`
    : "";
}

// The generated line may be in a custom subject or body. Edits to the
// surrounding words are fine. Never silently replace a reviewed date.
export function currentReminder(saved: ReminderDates | undefined, current: ReminderDates | undefined, messages: Message[]) {
  const line = reminderLine(saved?.nights ?? []);
  for (const message of messages) {
    for (const field of [message.subject, message.body]) {
      // A heading directly before the reviewed line is harmless. Check the
      // surrounding parts separately so a signature cannot become its value.
      const parts = line ? field.split(line) : [field];
      for (const [index, part] of parts.entries()) {
        // A market heading before the exact line may contain a place name,
        // never an additional numeric date or another line of text.
        const rest = index < parts.length - 1
          ? part.replace(/(?:^|\n)[ \t]*open dates we can offer in [^\p{N}\r\n]+(?:\r?\n[ \t]*)*$/iu, "")
          : part;
        if (/(?:open dates we can offer|(?:a date|dates) to discuss:)[\s\p{P}]*[^\s\p{P}]/iu.test(rest)) return false;
      }
    }
  }
  if (!saved) return !current?.start && !current?.end;
  if (!current || current.start !== saved.start || current.end !== saved.end) return false;
  if ((current.start || current.end) && !current.nights.length) return false;
  // Additional options do not change the offer. Every named night must
  // still appear in the checked list. Undated notes need only the window.
  return saved.nights.every(date => current.nights.includes(date));
}

export async function assertReminderCurrent(db: Prisma.TransactionClient, artistId: string, now: Date,
  campaign: Campaign, saved: ReminderDates | undefined, messages: Message[]) {
  const current = (await reminderDates(db, artistId, now, [{ campaign }], !!saved)).get(campaign.id);
  if (!currentReminder(saved, current, messages)) {
    throw new BadRequestException("Campaign dates need a fresh review. Check the calendar before preparing another follow-up. Nothing was sent.");
  }
}
