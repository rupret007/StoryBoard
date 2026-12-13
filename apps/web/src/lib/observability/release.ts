/**
 * A non-secret Sentry release name. Blank, spaced, control-character, and
 * URL-shaped values are omitted so a missing or mistaken env var never blocks
 * startup and never publishes a credential-looking string.
 */
export function sentryReleaseName(value: string | undefined | null): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || /\s/.test(trimmed) || trimmed.includes("://")) return undefined;
  for (let index = 0; index < trimmed.length; index += 1) {
    const code = trimmed.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return undefined;
  }
  return trimmed;
}
