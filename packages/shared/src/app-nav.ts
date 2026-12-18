export const APP_NAV_POLICY_VERSION = "app_nav_v3" as const;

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

const navLinks = [
  { href: "/dashboard", label: APP_NAV_LABELS["/dashboard"] },
  { href: "/operations", label: APP_NAV_LABELS["/operations"] },
  { href: "/show-day", label: APP_NAV_LABELS["/show-day"] },
  { href: "/calendar", label: APP_NAV_LABELS["/calendar"] },
  { href: "/rehearsals", label: APP_NAV_LABELS["/rehearsals"] },
  { href: "/operations?tab=music", label: APP_NAV_LABELS["/operations?tab=music"] },
  { href: "/booking", label: APP_NAV_LABELS["/booking"] },
  { href: "/booking-loop", label: APP_NAV_LABELS["/booking-loop"] },
  { href: "/booking-campaigns", label: APP_NAV_LABELS["/booking-campaigns"] },
  { href: "/approvals", label: APP_NAV_LABELS["/approvals"] },
  { href: "/social", label: "Social" },
  { href: "/setup", label: "Get started" },
  { href: "/band", label: "Band profile" },
  { href: "/manager", label: "Manager" },
  { href: "/grok-bot", label: "Grok Bot" },
  { href: "/venues", label: "Venues" },
  { href: "/contacts", label: "Contacts" },
  { href: "/network", label: "Network" },
  { href: "/fans", label: "Fans" },
  { href: "/assets", label: "Files" },
  { href: "/money", label: "Money" },
  { href: "/prospects", label: APP_NAV_LABELS["/prospects"] },
  { href: "/market-sprints", label: APP_NAV_LABELS["/market-sprints"] },
  { href: "/booking-agent", label: "Booking agent" },
  { href: "/booking-inbox", label: APP_NAV_LABELS["/booking-inbox"] },
  { href: "/tasks", label: "Tasks" },
  { href: "/summary", label: APP_NAV_LABELS["/summary"] },
  { href: "/notifications", label: "Notifications" },
  { href: "/activity", label: "Activity" },
  { href: "/team", label: "Team" },
  { href: "/help/glossary", label: APP_NAV_LABELS["/help/glossary"] }
] as const;

type AppNavHref = (typeof navLinks)[number]["href"];

export type AppNavLink = {
  href: AppNavHref;
  label: string;
  tier: "core" | "advanced";
};

/** Links that sit in Home, Shows, Booking, or Approvals. Everything else is under More. */
const coreHrefs = new Set<AppNavHref>([
  "/dashboard",
  "/operations",
  "/show-day",
  "/calendar",
  "/rehearsals",
  "/operations?tab=music",
  "/booking",
  "/booking-loop",
  "/booking-campaigns",
  "/approvals"
]);

export const APP_NAV_LINKS: readonly AppNavLink[] = navLinks.map((link) => ({
  ...link,
  tier: coreHrefs.has(link.href) ? "core" : "advanced"
}));

export function appNavRows(showTeamLink = false): AppNavLink[] {
  return APP_NAV_LINKS.filter(({ href }) => href !== "/team" || showTeamLink);
}

export type MobileNavScreen = "root" | "shows" | "booking" | "more";

export type MobileNavRootItem =
  | ({ kind: "link" } & AppNavLink)
  | { kind: "cluster"; id: Exclude<MobileNavScreen, "root">; label: string };

const mobileRoot = [
  "/dashboard",
  { kind: "cluster", id: "shows", label: "Shows" },
  { kind: "cluster", id: "booking", label: "Booking" },
  "/approvals",
  { kind: "cluster", id: "more", label: "More" }
] as const satisfies readonly (AppNavHref | Extract<MobileNavRootItem, { kind: "cluster" }>)[];

export const APP_NAV_MOBILE_ROOT: readonly MobileNavRootItem[] = mobileRoot.map((item) =>
  typeof item === "string"
    ? { kind: "link", ...APP_NAV_LINKS.find(({ href }) => href === item)! }
    : item
);

/** Home, Shows, Booking, Approvals, More. */
export const APP_NAV_MOBILE_ROOT_MAX_ROWS = 5;

const showsHrefs = new Set<AppNavHref>([
  "/operations",
  "/show-day",
  "/calendar",
  "/rehearsals",
  "/operations?tab=music"
]);
const bookingHrefs = new Set<AppNavHref>(["/booking", "/booking-loop", "/booking-campaigns"]);
const primaryMobileHrefs = new Set<AppNavHref>(mobileRoot.filter((item) => typeof item === "string"));

export function mobileNavRootRows(): readonly MobileNavRootItem[] {
  return APP_NAV_MOBILE_ROOT;
}

export function mobileNavClusterRows(
  screen: Exclude<MobileNavScreen, "root">,
  showTeamLink = false
): AppNavLink[] {
  return appNavRows(showTeamLink).filter(({ href }) => {
    if (screen === "shows") return showsHrefs.has(href);
    if (screen === "booking") return bookingHrefs.has(href);
    return !showsHrefs.has(href) && !bookingHrefs.has(href) && !primaryMobileHrefs.has(href);
  });
}

export function mobileNavClusterActive(
  screen: Exclude<MobileNavScreen, "root">,
  pathname: string | null,
  showTeamLink = false
): boolean {
  return mobileNavClusterRows(screen, showTeamLink).some((item) => navPathActive(item.href, pathname));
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
