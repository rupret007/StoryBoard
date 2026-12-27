import { BadRequestException } from "@nestjs/common";

export const CALENDAR_NOT_CONNECTED_MESSAGE =
  "No Google Calendar is connected for this band, so nothing was added. Use the private calendar link on Shows to add this show to your calendar.";

export type CalendarReadiness = {
  /** The adapter this band would write through. */
  mode: string;
  /** The band has its own active Google connection that decrypts. */
  connected: boolean;
};

/**
 * Fail closed before the one-shot claim: with no Google Calendar of the band's
 * own, carrying out would only simulate the event while recording the show as
 * linked and the request as confirmed. A refused request stays approved and
 * executable once Google Calendar is connected.
 */
export function assertCalendarProviderReady(
  actionType: string,
  readiness: CalendarReadiness
): void {
  if (actionType !== "calendar_hold_batch") return;
  if (readiness.connected && readiness.mode === "real") return;
  throw new BadRequestException(CALENDAR_NOT_CONNECTED_MESSAGE);
}
