import { mentions, namesCity } from "../city-aliases";
import { finding } from "../copy";
import type { Check } from "../types";

export const pitchClarity: Check = ({ intent, body }, ctx) => {
  if (!intent || ctx.reply || !["venue", "promoter", "festival", "local_band"].includes(intent.recipientKind)) return [];
  const city = ctx.targetCity || intent.target.city;
  const venue = ctx.venueName || intent.target.venueName;
  const issues = [];
  if (!namesCity(body, city)) issues.push(finding("target_city_missing", "Say where you want to play", "Name the city in the message."));
  if (intent.recipientKind === "venue" && (!venue || !mentions(body, venue)))
    issues.push(finding("target_venue_missing", "Name the venue", "Say which room you want to play."));
  return issues;
};
