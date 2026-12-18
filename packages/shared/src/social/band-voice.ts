import {
  resolveSocialVoice,
  SOCIAL_VOICE_KEYS,
  voiceProfileFor,
  type SocialVoiceKey
} from "./voice";

export type SavedBandSocialVoice = {
  voiceKey?: string | null;
  toneDescription?: string | null;
  toneRules?: readonly string[] | null;
  bannedPhrases?: readonly string[] | null;
  bannedTopics?: readonly string[] | null;
  emojiTolerance?: number | null;
  confirmedFacts?: unknown;
};

export type ResolvedBandSocialVoice = {
  voiceKey: SocialVoiceKey;
  /** Name-based key used to keep Stalemate and Rad Dad accounts from crossing. */
  accountVoiceKey: SocialVoiceKey;
  source: "saved" | "seed";
  toneDescription: string;
  toneRules: string[];
  bannedPhrases: string[];
  bannedTopics: string[];
  emojiTolerance: number;
  confirmedFacts: string[];
};

const NEUTRAL_TONE = "Neutral. Facts only. No borrowed band voice.";

function isVoiceKey(value: unknown): value is SocialVoiceKey {
  return typeof value === "string" && (SOCIAL_VOICE_KEYS as readonly string[]).includes(value);
}

function lines(value: readonly string[] | null | undefined, fallback: string[]): string[] {
  if (!value) return fallback;
  const cleaned = value.map((line) => line.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned : fallback;
}

function facts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((row): row is string => typeof row === "string" && row.trim().length > 0).map((row) => row.trim());
}

/**
 * One voice read for captions, show promotion, and the weekly plan.
 * A saved profile wins, including an explicit neutral voice.
 * With no profile, the band name seeds the built-in Stalemate or Rad Dad voice.
 */
export function resolveBandSocialVoice(input: {
  bandName: string;
  saved?: SavedBandSocialVoice | null;
}): ResolvedBandSocialVoice {
  const accountVoiceKey = resolveSocialVoice(input.bandName);
  const savedKey = isVoiceKey(input.saved?.voiceKey) ? input.saved.voiceKey : null;
  const voiceKey = savedKey ?? accountVoiceKey;
  const builtin = voiceProfileFor(voiceKey === "unknown" ? accountVoiceKey : voiceKey);
  const toneFallback = builtin?.toneDescription ?? NEUTRAL_TONE;
  const savedTone = input.saved?.toneDescription?.trim();
  return {
    voiceKey,
    accountVoiceKey,
    source: savedKey ? "saved" : "seed",
    toneDescription: savedKey && savedTone ? savedTone : toneFallback,
    toneRules: lines(savedKey ? input.saved?.toneRules : null, builtin?.toneRules ?? []),
    bannedPhrases: lines(savedKey ? input.saved?.bannedPhrases : null, builtin?.bannedPhrases ?? []),
    bannedTopics: lines(savedKey ? input.saved?.bannedTopics : null, builtin?.bannedTopics ?? []),
    emojiTolerance: savedKey && typeof input.saved?.emojiTolerance === "number"
      ? Math.max(0, Math.min(10, Math.trunc(input.saved.emojiTolerance)))
      : builtin?.emojiTolerance ?? 0,
    confirmedFacts: facts(input.saved?.confirmedFacts)
  };
}
