import { randomBytes, timingSafeEqual } from "crypto";

export const OPERATOR_OAUTH_STATE_COOKIE = "sb_operator_oauth_state";
export const OPERATOR_OAUTH_STATE_TTL_SECONDS = 10 * 60;
export const OPERATOR_OAUTH_CALLBACK_PATH = "/auth/operator/google/callback";

/**
 * The state cookie must be scoped to the callback path the browser actually requests.
 * Behind a reverse proxy that serves the API under a prefix (for example /api), that path is
 * the redirect URI's path, not the route path inside Nest, so derive it from the redirect URI.
 */
export function operatorOAuthStateCookiePath(redirectUri: string | undefined | null): string {
  if (!redirectUri) return OPERATOR_OAUTH_CALLBACK_PATH;
  try {
    const { pathname } = new URL(redirectUri);
    return pathname.startsWith("/") && pathname.length > 1 ? pathname : OPERATOR_OAUTH_CALLBACK_PATH;
  } catch {
    return OPERATOR_OAUTH_CALLBACK_PATH;
  }
}

/** Create an opaque callback nonce; its value is only stored in an HttpOnly cookie. */
export function createOperatorOAuthState(): string {
  return randomBytes(32).toString("base64url");
}

/** Compare callback state without leaking partial-match timing information. */
export function operatorOAuthStateMatches(
  expected: string | undefined | null,
  provided: string | undefined | null
): boolean {
  if (!expected || !provided || expected.length !== provided.length) {
    return false;
  }
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
  } catch {
    return false;
  }
}

/** Only our opaque invitation tokens may accompany sign-in, never a redirect URL. */
export function operatorInviteToken(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

export function readOperatorOAuthContext(value: string): { state: string; invite: string | null } {
  try {
    const context: unknown = JSON.parse(value);
    if (context && typeof context === "object" && "state" in context && typeof context.state === "string") {
      return { state: context.state, invite: operatorInviteToken("invite" in context ? context.invite : null) };
    }
  } catch { /* Existing sign-ins store only the nonce. */ }
  return { state: value, invite: null };
}
