/**
 * Plain-English result of a Google (Gmail) connect, read from the query the
 * OAuth callback redirects to (`?googleConnected=1` or `?googleError=<code>`).
 * Pure and deterministic; unknown codes get a safe generic message and the
 * raw code is never shown.
 */
export type GoogleConnectNotice = { tone: "success" | "error"; title: string; detail: string };

const ERRORS: Record<string, { title: string; detail: string }> = {
  access_denied: { title: "Gmail was not connected", detail: "The Google sign-in was cancelled. Nothing changed." },
  not_authorized: { title: "Only an owner can connect Gmail", detail: "Ask an owner of this band to connect it. Nothing changed." },
  session_mismatch: { title: "Gmail was not connected", detail: "You were signed in as someone else when Google came back. Sign in again, then connect Gmail." },
  invalid_state: { title: "That sign-in link expired", detail: "Google sign-in links last a few minutes. Tap Connect Gmail again." },
  missing_code_or_state: { title: "Gmail was not connected", detail: "Google did not finish the sign-in. Tap Connect Gmail again." },
  token_exchange_failed: { title: "Gmail was not connected", detail: "Google did not finish the sign-in. Tap Connect Gmail again." },
  no_refresh_token_retry_with_consent: {
    title: "Google did not give lasting access",
    detail: "Remove StoryBoard from your Google account's third-party access page, then connect Gmail again and allow every box."
  },
  oauth_not_configured: { title: "Google sign-in is not set up here yet", detail: "This server is missing its Google sign-in settings. Nothing changed." },
  encryption_not_configured: { title: "Google sign-in is not set up here yet", detail: "This server cannot store a Google connection safely yet. Nothing changed." }
};

export function googleConnectNotice(params: { connected?: string | null; error?: string | null }): GoogleConnectNotice | null {
  const error = params.error?.trim();
  if (error) {
    const known = Object.prototype.hasOwnProperty.call(ERRORS, error) ? ERRORS[error]! : null;
    return { tone: "error", ...(known ?? { title: "Gmail was not connected", detail: "Something went wrong with the Google sign-in. Tap Connect Gmail again." }) };
  }
  if (params.connected === "1") {
    return {
      tone: "success",
      title: "Gmail connected",
      detail: "Nothing was sent. Pitches and replies still wait for you to approve each one."
    };
  }
  return null;
}
