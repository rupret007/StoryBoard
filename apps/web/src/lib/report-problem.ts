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

const MAX_VERSION_LENGTH = 80;

// Only return known routes. Even a short, URL-safe segment can be a band name
// or a record ID. The route coverage test checks this list against app pages.
const STATIC_PAGES = new Set([
  "/activity", "/admin/bands", "/admin/jobs", "/admin/waitlist", "/advisor", "/approvals",
  "/approvals/quick", "/assets", "/band", "/band/epk", "/booking", "/booking-agent",
  "/booking-campaigns", "/booking-inbox", "/booking-loop", "/calendar", "/contacts",
  "/dashboard", "/digest", "/duder", "/duder/routines", "/fans", "/grok-bot", "/help/glossary",
  "/market-sprints", "/money", "/network", "/onboarding", "/operations", "/prospects",
  "/rehearsals", "/setlists", "/settings", "/setup", "/show-day", "/social", "/summary",
  "/tasks", "/team", "/venues"
]);

export function reportProblemPath(pathname: string | null | undefined): string {
  if (typeof pathname !== "string") return "/";
  const path = (pathname.split(/[?#]/, 1)[0] ?? "").replace(/^\/?/, "/").replace(/\/$/, "");
  if (STATIC_PAGES.has(path)) return path;
  if (/^\/social\/review\/[^/]+$/.test(path)) return "/social/review/[draftId]";
  if (/^\/setlists\/[^/]+\/stage$/.test(path)) return "/setlists/[id]/stage";
  if (/^\/operations\/projects\/[^/]+$/.test(path)) return "/operations/projects/[id]";
  const event = /^\/operations\/events\/[^/]+(\/invoice|\/promotion)?$/.exec(path);
  return event ? `/operations/events/[id]${event[1] ?? ""}` : "/";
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
