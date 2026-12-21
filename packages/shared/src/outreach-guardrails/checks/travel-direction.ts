import { namesCity } from "../city-aliases";
import { finding } from "../copy";
import type { Check, OutreachIntent } from "../types";

const travel = /\b(coming (?:up |down |out )?to|heading to|travell?ing to|playing in|in town|making a trip to)\b/i;
const invite = /\b(come (?:to|play)|you (?:come|play|want to play)|get you a show|host you|set you up|return the favor|swap shows?)\b/i;

export function classifySentenceDirection(sentence: string, intent: OutreachIntent) {
  const home = namesCity(sentence, intent.home.city);
  const target = namesCity(sentence, intent.target.city);
  if (home && invite.test(sentence)) return "toward_home";
  if (target && travel.test(sentence)) return "toward_target";
  return home && target && !namesCity(intent.home.city, intent.target.city) ? "ambiguous" : "neutral";
}

export const travelDirection: Check = ({ body, intent }, ctx) => {
  if (!intent || ctx.reply) return [];
  const resolved = { ...intent, home: { ...intent.home, city: ctx.homeCity || intent.home.city },
    target: { ...intent.target, city: ctx.targetCity || intent.target.city } };
  const sentences = body.split(/[.!?\n]+/);
  const directions = sentences.map(s => classifySentenceDirection(s, resolved));
  const target = directions.indexOf("toward_target");
  const home = directions.indexOf("toward_home");
  const issues = [];
  const swap = ctx.recipientKind === "local_band" && ["show_swap", "co_bill_with_local"].includes(intent.askKind);
  if (intent.direction === "coming_to_target" && target < 0)
    issues.push(finding("travel_direction_missing", "Say who’s traveling", "Say you’re coming to their city, naming it in the same sentence."));
  if ((intent.swapOffer || home >= 0) && !swap)
    issues.push(finding("swap_offer_to_non_band", "Remove the show swap", "Only offer to trade shows with another band."));
  if ((intent.direction === "coming_to_target" && home >= 0 && (!swap || /\bcome play\b/i.test(body))) ||
      (intent.direction === "hosting_in_home" && target >= 0))
    issues.push(finding("contradictory_travel_claim", "Check who’s traveling", "The invitation points the wrong way."));
  if (directions.includes("ambiguous"))
    issues.push(finding("direction_ambiguous_sentence", "Separate the two cities", "Say who travels to each city."));
  if (home >= 0 && target >= 0 && home < target)
    issues.push(finding("swap_precedes_target", "Lead with your visit", "Offer the return show after your request.", "warn"));
  if (swap && home >= 0 && body.split(/\n\s*\n/).some(p => p.includes(sentences[home]!) && p.split(/[.!?\n]+/).filter(s => s.trim()).length > 1))
    issues.push(finding("swap_not_separated", "Give the swap its own paragraph", "Separate the return offer from the first request.", "warn"));
  const intro = body.split(/\n\s*\n/).find(p => /\b(we|our)\b/i.test(p)) ?? "";
  const ask = body.search(/\b(open|hold|opener|opening slot)\b/i);
  if (intent.direction === "coming_to_target" && ask >= 0 && namesCity(body, resolved.target.city) &&
      !namesCity(body.slice(0, ask), resolved.target.city) && (namesCity(intro, resolved.home.city) || /north texas|dfw/i.test(intro)))
    issues.push(finding("home_only_intro", "Introduce the destination first", "Name the city you’re visiting before asking for a show."));
  return issues;
};
