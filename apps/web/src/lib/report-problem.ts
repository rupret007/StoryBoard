/**
 * Ready text for the "Report a problem" control.
 *
 * The text is built from the page path and the app version only. Nothing from
 * the page, the band, the signed-in person, or the URL query is read, so the
 * text cannot carry a band name, a contact, or message content.
 */

/**
 * The support address this project publishes. Empty until one is published:
 * with no address the control offers copy only and opens no email draft.
 */
export const SUPPORT_EMAIL = "";

const MAX_PATH_LENGTH = 200;
const MAX_VERSION_LENGTH = 80;

/** URL path characters only; anything else (spaces, quotes, control characters) is dropped. */
const UNSAFE_PATH_CHARS = /[^A-Za-z0-9/._~%!$&'()*+,;=:@-]/g;

/**
 * The page path with the query string and hash removed, because those can hold
 * what someone typed or searched for.
 */
export function reportProblemPath(pathname: string | null | undefined): string {
  if (typeof pathname !== "string") return "/";
  const path = pathname.split(/[?#]/)[0] ?? "";
  const safe = path.replace(UNSAFE_PATH_CHARS, "").slice(0, MAX_PATH_LENGTH);
  return safe.startsWith("/") ? safe : `/${safe}`;
}

export function reportProblemVersion(version: string | null | undefined): string {
  if (typeof version !== "string") return "unknown";
  // One printable line, so a version can never push extra lines into the text.
  const safe = version.replace(/[^\x20-\x7E]/g, "").trim().slice(0, MAX_VERSION_LENGTH);
  return safe || "unknown";
}

export function buildReportProblemText({ pathname, version }: { pathname: string | null | undefined; version: string | null | undefined }): string {
  return [
    "Problem report",
    `Page: ${reportProblemPath(pathname)}`,
    `Version: ${reportProblemVersion(version)}`,
    "",
    "What went wrong?"
  ].join("\n");
}

/**
 * An email draft the person's own mail app opens. Null when no support address
 * is published. The app never sends: it only hands a `mailto:` link to the browser.
 */
export function reportProblemMailto(text: string, email: string = SUPPORT_EMAIL): string | null {
  if (typeof email !== "string" || !email.trim()) return null;
  return `mailto:${email.trim()}?subject=${encodeURIComponent("Problem report")}&body=${encodeURIComponent(text)}`;
}
