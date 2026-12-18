import { SOCIAL_PLATFORMS, type SocialPlatform } from "./voice";

export const DEMO_BAND_SLUG = "demo-band";
export const SOCIAL_ADAPTER_MODES = ["mock", "real"] as const;
export type SocialAdapterMode = (typeof SOCIAL_ADAPTER_MODES)[number];

/** Composer, demo accounts, and analytics paste. TikTok stays in the database enum only. */
export const DEFAULT_ENABLED_SOCIAL_PLATFORMS = ["facebook", "instagram", "youtube"] as const;
export type EnabledSocialPlatform = (typeof DEFAULT_ENABLED_SOCIAL_PLATFORMS)[number];

const ENABLED = new Set<string>(DEFAULT_ENABLED_SOCIAL_PLATFORMS);

export function storedAdapterMode(value: unknown): SocialAdapterMode | undefined {
  return value === "mock" || value === "real" ? value : undefined;
}

export function isDemoBand(input: { slug?: string | null; name?: string | null }): boolean {
  if ((input.slug ?? "").trim().toLowerCase() === DEMO_BAND_SLUG) return true;
  return (input.name ?? "").trim().toLowerCase() === "demo band";
}

/**
 * Live publishing needs the server flag and this band's opt-in.
 * Demo Band stays simulated. An account left on mock stays simulated.
 * A missing band mode is not an opt-in; callers that did not load the column
 * pass `undefined` and keep the server flag so older fixtures stay comparable.
 */
export function effectiveSocialPublishMode(input: {
  globalMode: SocialAdapterMode;
  bandMode?: SocialAdapterMode | undefined;
  accountMode?: SocialAdapterMode | undefined;
  slug?: string | null;
  name?: string | null;
}): SocialAdapterMode {
  if (isDemoBand(input)) return "mock";
  if (input.globalMode !== "real") return "mock";
  if (input.bandMode === "mock" || input.accountMode === "mock") return "mock";
  if (input.bandMode === "real") return "real";
  return input.globalMode;
}

export function parseEnabledSocialPlatforms(raw?: string | null): EnabledSocialPlatform[] {
  const source = (raw ?? DEFAULT_ENABLED_SOCIAL_PLATFORMS.join(",")).split(",");
  const picked: EnabledSocialPlatform[] = [];
  for (const part of source) {
    const value = part.trim().toLowerCase();
    if (!ENABLED.has(value) || picked.includes(value as EnabledSocialPlatform)) continue;
    picked.push(value as EnabledSocialPlatform);
  }
  return picked.length > 0 ? picked : [...DEFAULT_ENABLED_SOCIAL_PLATFORMS];
}

export function socialPlatformIsStored(platform: string): platform is SocialPlatform {
  return (SOCIAL_PLATFORMS as readonly string[]).includes(platform);
}

/** Real publishing needs a public https API origin. Mock keeps the local default. */
export function requireSocialApiUrl(input: { apiUrl?: string | null | undefined; adapterMode: SocialAdapterMode }): string {
  const trimmed = (input.apiUrl ?? "").trim().replace(/\/+$/, "");
  if (input.adapterMode === "real") {
    if (!trimmed.startsWith("https://")) {
      throw new Error("API_URL must use https:// when SOCIAL_ADAPTER=real");
    }
    return trimmed;
  }
  return trimmed || "http://localhost:4000";
}
