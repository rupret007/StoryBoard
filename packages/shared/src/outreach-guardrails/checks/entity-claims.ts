import { mentions, mentionsName } from "../city-aliases";
import { finding } from "../copy";
import type { Check } from "../types";

export const entityClaims: Check = ({ body, subject, intent }, ctx) => {
  const text = [subject, body].join("\n");
  const issues = [];
  const chosen = new Set(intent?.namedEntityIds);
  const history = body.split(/\b(?:we(?:’ve|'ve| have)? played|performed at)\s+/i).slice(1);
  for (const entity of ctx.entities) {
    const selected = chosen.delete(entity.id);
    if (!selected && !mentionsName(text, entity.name)) continue;
    const played = entity.venue && history.some(part => mentionsName(part.split(/[.!?\n]/)[0]!, entity.name));
    if (played && !entity.played)
      issues.push(finding("venue_history_unbacked", "Check your show history", "There’s no completed show here on your calendar."));
    if (!entity.confirmed && !entity.recipient && !(played && entity.played))
      issues.push(finding("unconfirmed_entity_named", entity.name.includes("@") ? "Remove an unconfirmed name" :
        entity.name.slice(0, 41) + " isn’t confirmed", "Remove this name until they’ve agreed to this show.",
        ctx.networking || !intent ? "warn" : "block"));
  }
  for (const _id of chosen) issues.push(finding("unconfirmed_entity_named", "Check the lineup", "A selected name couldn’t be verified for this show."));
  for (const match of text.matchAll(/\b(?:draw|bring|pull)\s+([\d,]+)/gi)) {
    if (ctx.typicalDraw === null || Number(match[1]!.replaceAll(",", "")) > ctx.typicalDraw)
      issues.push(finding("draw_overstated", "Check the crowd estimate", "Use a number supported by your usual turnout."));
  }
  // Replies negotiate an offer already on the table (offer coach counters), so guarantee wording there is not a cold promise.
  for (const match of ctx.reply ? [] : text.matchAll(/\$([\d,]+(?:\.\d+)?)\s+guarantee|(?:we guarantee|cover the room)(?:\s+\$([\d,]+(?:\.\d+)?))?/gi)) {
    const amount = match[1] || match[2];
    if (intent?.askKind !== "hold_date_build_bill" || !ctx.fees.length ||
        (amount && !ctx.fees.includes(Math.round(Number(amount.replaceAll(",", "")) * 100))))
      issues.push(finding("guarantee_unbacked", "Remove the guarantee", "The promise doesn’t match this show’s saved terms."));
  }
  return issues;
};
