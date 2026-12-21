export const APP_NAV_POLICY_VERSION = "app_nav_v4" as const;

export type ApprovalCountBadgeSource = {
  attentionTotal?: number;
} | null | undefined;

/**
 * Compact approval-count text for the shell badge and Approvals row.
 * Missing or non-finite totals are the word "Approvals", never "?".
 * Known totals are the number so a 390px badge stays a word or digit.
 */
export function approvalCountBadgeText(counts: ApprovalCountBadgeSource): string {
  const total = counts?.attentionTotal;
  if (typeof total !== "number" || !Number.isFinite(total)) return "Approvals";
  return String(total);
}

/** Plain-English labels shared by navigation, page titles, and headings. */
export const APP_NAV_LABELS = {
  "/dashboard": "Home",
  "/operations": "Shows",
  "/show-day": "Show day",
  "/calendar": "Calendar",
  "/rehearsals": "Rehearsals",
  "/operations?tab=music": "Setlists",
  "/booking": "Booking",
  "/booking-loop": "Weekly loop",
  "/booking-campaigns": "Pitch campaigns",
  "/prospects": "Find venues & shows",
  "/market-sprints": "Local booking pushes",
  "/booking-inbox": "Booking replies",
  "/approvals": "Approvals",
  "/summary": "Weekly summary",
  "/help/glossary": "Glossary"
} as const;

export const PRIMARY_NAV = [
  { href: "/dashboard", label: APP_NAV_LABELS["/dashboard"] },
  { href: "/booking", label: APP_NAV_LABELS["/booking"] },
  { href: "/operations", label: APP_NAV_LABELS["/operations"] },
  { href: "/social", label: "Social" },
  { href: "/duder", label: "Duder" }
] as const;

export const MENU_GROUPS = [
  { label: "Workspace", links: [
    { href: "/settings", label: "Settings" },
    { href: "/band", label: "Band profile" },
    { href: "/team", label: "Team" },
    { href: "/setup", label: "Get started" },
    { href: "/tasks", label: "Tasks" },
    { href: "/money", label: "Money" },
    { href: "/assets", label: "Files" },
    { href: "/fans", label: "Fans" },
    { href: "/duder/routines", label: "Routines" }
  ] },
  { label: "Booking", links: [
    { href: "/venues", label: "Venues" },
    { href: "/contacts", label: "Contacts" },
    { href: "/network", label: "Network" },
    { href: "/booking-inbox", label: APP_NAV_LABELS["/booking-inbox"] },
    { href: "/booking-campaigns", label: APP_NAV_LABELS["/booking-campaigns"] },
    { href: "/booking-loop", label: APP_NAV_LABELS["/booking-loop"] },
    { href: "/prospects", label: APP_NAV_LABELS["/prospects"] },
    { href: "/market-sprints", label: APP_NAV_LABELS["/market-sprints"] },
    { href: "/booking-agent", label: "Booking agent" }
  ] },
  { label: "Shows", links: [
    { href: "/show-day", label: APP_NAV_LABELS["/show-day"] },
    { href: "/calendar", label: APP_NAV_LABELS["/calendar"] },
    { href: "/rehearsals", label: APP_NAV_LABELS["/rehearsals"] },
    { href: "/operations?tab=music", label: APP_NAV_LABELS["/operations?tab=music"] }
  ] },
  { label: "Reports and help", links: [
    { href: "/summary", label: APP_NAV_LABELS["/summary"] },
    { href: "/activity", label: "Activity" },
    { href: "/grok-bot", label: "Grok Bot" },
    { href: "/help/glossary", label: APP_NAV_LABELS["/help/glossary"] }
  ] }
] as const;

export function menuGroups(showTeamLink = false) {
  return MENU_GROUPS.map(({ label, links }) => ({
    label,
    links: links.filter(({ href }) => href !== "/team" || showTeamLink)
  }));
}

export function primaryNavActive(href: string, pathname: string | null) {
  if (navPathActive(href, pathname)) return true;
  const section = PRIMARY_NAV.find((link) => link.href === href)?.label;
  return MENU_GROUPS.find((group) => group.label === section)?.links.some(
    (link) => navPathActive(link.href, pathname)
  ) ?? false;
}

export function navPathActive(href: string, pathname: string | null, search?: string | null): boolean {
  if (!pathname) return false;
  const queryIndex = href.indexOf("?");
  const params = new URLSearchParams((search ?? "").replace(/^\?/, ""));
  if (queryIndex >= 0) {
    const path = href.slice(0, queryIndex);
    if (pathname !== path) return false;
    const wanted = new URLSearchParams(href.slice(queryIndex + 1));
    for (const [key, value] of wanted) {
      if (params.get(key) !== value) return false;
    }
    return true;
  }
  if (href === "/dashboard") return pathname === "/dashboard" || pathname === "/";
  if (href === "/operations" && pathname === "/operations" && params.get("tab") === "music") return false;
  return pathname === href || pathname.startsWith(`${href}/`);
}
