import type { BookingCampaignRecipient } from "./types";

/** Old or incomplete responses still require a check in the original mailbox. */
export function bookingSendLabel(evidence: BookingCampaignRecipient["sendEvidence"]) {
  if (evidence === "verified") return "Sent";
  if (evidence === "simulation") return "Test only";
  return "Check Sent";
}
