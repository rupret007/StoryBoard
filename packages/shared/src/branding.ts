/** Public identity only. Runtime origins, callbacks and storage keys are independent. */
export const BRAND_NAME = "BandDuder";
export const AI_MANAGER_NAME = "Duder";
export const BRAND_DOMAIN = "bandduder.com";
export const BRAND_URL = `https://${BRAND_DOMAIN}`;
export const BRAND_TAGLINE = "Every band needs a Duder.";
export const BRAND_DESCRIPTION = "The AI band manager for working bands. Duder drafts, you decide.";

// Documentation research only. Never use these as allowed origins or redirects.
export const RESEARCH_DOMAINS = [
  "bandduder.app", "bandduder.ai", "bandduder.band", "banduder.com", "askduder.com"
] as const;

export const DUDER_LABELS = {
  ask: `Ask ${AI_MANAGER_NAME}`,
  dailyBriefing: `${AI_MANAGER_NAME}'s Daily Briefing`,
  recommendations: `${AI_MANAGER_NAME}'s Recommendations`,
  insights: `${AI_MANAGER_NAME}'s Insights`,
  tasks: `${AI_MANAGER_NAME}'s Tasks`,
  activity: `${AI_MANAGER_NAME}'s Activity`
} as const;

export const ONBOARDING_GREETING =
  `Hey, I'm ${AI_MANAGER_NAME}, your AI band manager. Let's get your band organized, promoted and moving forward.`;

export const LANDING_COPY = {
  headline: BRAND_TAGLINE,
  description: BRAND_DESCRIPTION,
  signIn: `Sign in to ${BRAND_NAME}`,
  invitation: "Sign in with the email on your invitation. You will return here to join the band.",
  inviteOnly: `New here? ${BRAND_NAME} is invite-only. Use the invitation link your band owner shared.`
} as const;
