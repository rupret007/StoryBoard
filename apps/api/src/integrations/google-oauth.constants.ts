import { createHash, randomBytes } from "node:crypto";

/** Single OAuth connection per artist; used for Gmail + Calendar + Drive readiness. */
export const GOOGLE_CONNECTION_PROVIDER = "google" as const;

/** Scopes requested during StoryBoard Google connect (phase 2B). */
export const GOOGLE_OAUTH_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/drive.file"
].join(" ");

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.compose";
export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const CALENDAR_EVENTS_SCOPE =
  "https://www.googleapis.com/auth/calendar.events";
export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";

/**
 * Scopes for one Google connect.
 * The default connect asks for compose, calendar and drive.
 * Connect inbox reading asks only for gmail.readonly, plus openid and email so
 * the callback can still record which Google account this is. It does not ask
 * for compose, calendar or drive again. `include_granted_scopes` keeps whatever
 * the owner already allowed.
 */
export function googleConnectScopes(access: { inboxRead: boolean }) {
  if (access.inboxRead) return ["openid", "email", GMAIL_READONLY_SCOPE].join(" ");
  return GOOGLE_OAUTH_SCOPES;
}

/** PKCE S256 pair. The verifier stays in Redis; only the challenge goes to Google. */
export function createPkcePair() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge, method: "S256" as const };
}

export function googleAuthorizeQuery(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  inboxRead: boolean;
  personal?: boolean;
  codeChallenge: string;
}) {
  const params = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: input.personal ? ["openid", "email", GMAIL_SCOPE].join(" ") : googleConnectScopes({ inboxRead: input.inboxRead }),
    access_type: "offline",
    prompt: "consent",
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256"
  });
  if (input.inboxRead) params.set("include_granted_scopes", "true");
  return params;
}

/** `granted === null` means env fallback: assume token has required scopes. */
export function scopeAllows(
  granted: string[] | null | undefined,
  required: string
): boolean {
  if (granted == null) {
    return true;
  }
  return granted.includes(required);
}
