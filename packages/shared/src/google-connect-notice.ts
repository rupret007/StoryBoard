/**
 * Plain-English result of a Google (Gmail) connect, read from the query the
 * OAuth callback redirects to (`?googleConnected=1` or `?googleError=<code>`).
 * Pure and deterministic; unknown codes get a safe generic message and the
 * raw code is never shown.
 */
export type GoogleConnectNotice = { tone: "success" | "error"; title: string; detail: string };

const TRY_AGAIN = "Choose Connect Gmail or Reconnect Gmail to try again.";
const SETUP_NEEDED = {
  title: "Gmail connection is unavailable",
  detail: "Ask the person who runs StoryBoard to finish setting up Gmail, then try again."
};

const ERRORS: Record<string, { title: string; detail: string }> = {
  access_denied: { title: "Gmail connection cancelled", detail: TRY_AGAIN },
  not_authorized: { title: "Only an owner can connect Gmail", detail: "Ask an owner of this band to connect Gmail." },
  session_mismatch: { title: "Sign in to connect Gmail", detail: "Sign in again with the StoryBoard account that owns this band, then connect Gmail." },
  band_unavailable: { title: "Band unavailable", detail: "Open the band you want to use in StoryBoard, then connect Gmail." },
  invalid_state: { title: "That Gmail sign-in link expired", detail: TRY_AGAIN },
  missing_code_or_state: { title: "Google couldn’t finish signing in", detail: TRY_AGAIN },
  token_exchange_failed: { title: "Google couldn’t finish signing in", detail: TRY_AGAIN },
  no_refresh_token_retry_with_consent: {
    title: "Google did not give lasting access",
    detail: "Remove StoryBoard from your Google account’s third-party access page, then connect Gmail again and allow the Gmail permissions you need."
  },
  oauth_not_configured: SETUP_NEEDED,
  encryption_not_configured: SETUP_NEEDED,
  dev_login_blocked: {
    title: "Preview sign-in can’t connect Gmail",
    detail: "Dev login is a shared preview, so it never connects a Google account. Sign in with Google, then connect Gmail."
  }
};

export function googleConnectNotice(params: { connected?: string | null; error?: string | null; inboxReading?: string | null }): GoogleConnectNotice | null {
  const error = params.error?.trim();
  if (error) {
    const known = Object.prototype.hasOwnProperty.call(ERRORS, error) ? ERRORS[error]! : null;
    return { tone: "error", ...(known ?? { title: "Gmail was not connected", detail: TRY_AGAIN }) };
  }
  if (params.connected === "1" && params.inboxReading === "on") {
    return {
      tone: "success",
      title: "Inbox reading is on",
      detail: "StoryBoard reads recent booking mail for this band. It never sends, marks mail read or changes labels. Turn it off any time in the booking inbox."
    };
  }
  if (params.connected === "1" && params.inboxReading === "not_granted") {
    return {
      tone: "error",
      title: "Gmail read access was not allowed",
      detail: "Gmail is connected for drafts only. To see booking mail here, choose Connect inbox reading and allow StoryBoard to read your email."
    };
  }
  if (params.connected === "1") {
    return {
      tone: "success",
      title: "Gmail connected",
      detail: "Nothing was sent. Select the band you connected before opening Approvals. Review the email, then choose Approve and send."
    };
  }
  return null;
}
