import { finding } from "../copy";
import type { Check, RecipientKind } from "../types";

const asks: Record<RecipientKind, string[]> = {
  venue: ["open_existing_bill", "hold_date_build_bill"], promoter: ["open_existing_bill", "hold_date_build_bill"],
  local_band: ["show_swap", "co_bill_with_local"], festival: ["festival_submission"],
  press_radio: ["press_feature", "radio_play"], fan: ["fan_announcement"]
};

export const recipientKind: Check = ({ intent, body, links }, ctx) => {
  const kind = ctx.recipientKind;
  const issues = [];
  if ((kind === "fan" || intent?.recipientKind === "fan") && !ctx.fanConsent)
    issues.push(finding("fan_without_consent", "Check permission first", "There’s no current permission to email this fan."));
  if (!kind) {
    if (intent) issues.push(finding("recipient_kind_unknown", "Check who this is for", "We couldn’t match the recipient to a saved contact type."));
    return issues;
  }
  if ((intent && (intent.recipientKind !== kind || !(ctx.reply ? intent.askKind === "reply_in_thread" : asks[kind].includes(intent.askKind)))) ||
      (kind !== "venue" && /could we open for a similar act/i.test(body)))
    issues.push(finding("template_kind_mismatch", "Check who this is for", "The request doesn’t match the kind of contact receiving it."));
  if (!intent || ctx.reply) return issues;
  function requireField(key: string, present: boolean, label: string) {
    if (!present) issues.push(finding(`required_field_missing:${key}`, "Add " + label, "Include this in the message before approving."));
  }
  if (kind === "venue" || kind === "promoter")
    requireField("window", intent.dates.length > 0 || /\b(?:flexible|any date|this (?:summer|fall|winter|spring))\b/i.test(body), "a date or time window");
  if (kind === "venue") requireField("set_length", /\d+\s*(?:min|hour)/i.test(body), "the set length");
  if (kind === "local_band") requireField("home", body.toLowerCase().includes((ctx.homeCity || intent.home.city).toLowerCase()), "your home city");
  if (kind === "festival") {
    requireField("festival", Boolean(intent.target.venueName && body.includes(intent.target.venueName)), "the festival name");
    requireField("year", /\b20\d\d\b/.test(body), "the festival year");
    requireField("submission", !!links.length || /deadline/i.test(body), "the submission link or deadline");
  }
  if (kind === "press_radio") {
    requireField("outlet", Boolean(intent.target.venueName && body.includes(intent.target.venueName)), "the outlet");
    requireField("angle", /feature|interview|airplay|spin|review/i.test(body), "a story or radio idea");
    requireField("release", /(?:single|album|release|track|song)\s+\S+/i.test(body), "the release title");
  }
  if (kind === "fan") requireField("event", /show|event|concert|gig/i.test(body), "the event");
  if (["venue", "press_radio", "fan"].includes(kind)) requireField("link", links.length > 0, kind === "fan" ? "a ticket link" : "a link");
  return issues;
};
