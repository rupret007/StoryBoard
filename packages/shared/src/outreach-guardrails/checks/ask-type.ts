import { bookingSignals } from "./booking-destination";
import { finding } from "../copy";
import type { Check } from "../types";

export const askType: Check = ({ intent, body, subject }, ctx) => {
  if (ctx.reply) return [];
  const { open, build } = bookingSignals(body, subject);
  if (open && build) return [finding("ask_kind_ambiguous", "Pick one ask", "Ask to open an existing show or to hold a date and build your own lineup.")];
  const issues = [];
  if (intent?.askKind === "open_existing_bill" && (!open || !/a show you already have booked/i.test(body)))
    issues.push(finding("ask_kind_unstated", "Say which show you want to open", "Ask to open a show they already have booked."));
  if (intent?.askKind === "hold_date_build_bill") {
    if (!/hold a date/i.test(body) || !/build the bill/i.test(body))
      issues.push(finding("ask_kind_unstated", "Explain who will build the bill", "Ask to hold a date and say you will build the bill."));
    if (!/room costs?|minimums?/i.test(body))
      issues.push(finding("room_cost_unacknowledged", "Check room costs", "Mention that you’re open to discussing room costs or minimums.", "warn"));
  }
  return issues;
};
