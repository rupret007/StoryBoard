import shared from "../../../dist/index.js";
import fixed from "./pet-shop-fixed.json" with { type: "json" };

export const intent = fixed.intent;
export function evaluate(draft = {}, context = {}) {
  const body = draft.body ?? fixed.body;
  return shared.evaluateOutreachGuardrails({
    channel: "email", subject: fixed.subject, body, links: body.match(/https?:\/\/\S+/g) ?? [],
    to: ["buyer@example.test"], threadId: null, intent, ...draft
  }, {
    contentHash: "a".repeat(64), recipientKind: "venue", fanConsent: false,
    homeCity: "Denton", targetCity: "Oklahoma City", venueName: "The Pet Shop",
    entities: ["Belle Riots", "Veranda Bandits"].map(name => ({ name, id: name, confirmed: false, recipient: false, venue: false, played: false })),
    typicalDraw: 35, fees: [], noDashes: true, signerName: null, signOff: null, reply: null, ...context
  });
}
export const codes = (...args) => evaluate(...args).findings.map(f => f.code);
