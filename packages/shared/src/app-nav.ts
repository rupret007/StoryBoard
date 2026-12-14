export const APP_NAV_POLICY_VERSION = "app_nav_v2" as const;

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

export const APP_NAV_LABELS = {
  "/operations": "Band admin",
  "/booking": "Booking pipeline",
  "/booking-loop": "Weekly loop",
  "/prospects": "Find venues & shows",
  "/market-sprints": "Local booking pushes",
  "/booking-inbox": "Booking replies",
  "/help/glossary": "Glossary"
} as const;

const navLinks = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/setup", label: "Get started" },
  { href: "/band", label: "Band profile" },
  { href: "/manager", label: "Manager" },
  { href: "/show-day", label: "Show Day" },
  { href: "/operations?tab=music", label: "Setlists" },
  { href: "/grok-bot", label: "Grok Bot" },
  { href: "/operations", label: APP_NAV_LABELS["/operations"] },
  { href: "/calendar", label: "Calendar" },
  { href: "/rehearsals", label: "Rehearsals" },
  { href: "/venues", label: "Venues" },
  { href: "/contacts", label: "Contacts" },
  { href: "/network", label: "Network" },
  { href: "/fans", label: "Fans" },
  { href: "/assets", label: "Files" },
  { href: "/money", label: "Money" },
  { href: "/booking", label: APP_NAV_LABELS["/booking"] },
  { href: "/booking-loop", label: APP_NAV_LABELS["/booking-loop"] },
  { href: "/prospects", label: APP_NAV_LABELS["/prospects"] },
  { href: "/market-sprints", label: APP_NAV_LABELS["/market-sprints"] },
  { href: "/booking-campaigns", label: "Pitch campaigns" },
  { href: "/booking-agent", label: "Booking agent" },
  { href: "/booking-inbox", label: APP_NAV_LABELS["/booking-inbox"] },
  { href: "/tasks", label: "Tasks" },
  { href: "/social", label: "Social" },
  { href: "/approvals", label: "Approvals" },
  { href: "/summary", label: "Weekly summary" },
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

const coreHrefs = new Set<AppNavHref>([
  "/dashboard", "/setup", "/band", "/manager", "/show-day", "/operations?tab=music", "/grok-bot",
  "/venues", "/contacts", "/fans",
  "/booking", "/booking-loop", "/booking-campaigns", "/approvals", "/summary"
]);

export const APP_NAV_LINKS: readonly AppNavLink[] = navLinks.map((link) => ({
  ...link,
  tier: coreHrefs.has(link.href) ? "core" : "advanced"
}));

export function appNavRows(showTeamLink = false): AppNavLink[] {
  return APP_NAV_LINKS.filter(({ href }) => href !== "/team" || showTeamLink);
}

export type MobileNavScreen = "root" | "booking" | "more";

export type MobileNavRootItem =
  | ({ kind: "link" } & AppNavLink)
  | { kind: "cluster"; id: Exclude<MobileNavScreen, "root">; label: string };

const mobileRoot = [
  "/dashboard",
  "/manager",
  "/venues",
  "/contacts",
  { kind: "cluster", id: "booking", label: "Booking" },
  "/approvals",
  "/summary",
  { kind: "cluster", id: "more", label: "More" }
] as const satisfies readonly (AppNavHref | Extract<MobileNavRootItem, { kind: "cluster" }>)[];

export const APP_NAV_MOBILE_ROOT: readonly MobileNavRootItem[] = mobileRoot.map((item) =>
  typeof item === "string"
    ? { kind: "link", ...APP_NAV_LINKS.find(({ href }) => href === item)! }
    : item
);

export const APP_NAV_MOBILE_ROOT_MAX_ROWS = 8;

const bookingHrefs = new Set<AppNavHref>(["/booking", "/booking-loop", "/booking-campaigns"]);
const primaryMobileHrefs = new Set<AppNavHref>(mobileRoot.filter((item) => typeof item === "string"));

export function mobileNavRootRows(): readonly MobileNavRootItem[] {
  return APP_NAV_MOBILE_ROOT;
}

export function mobileNavClusterRows(
  screen: Exclude<MobileNavScreen, "root">,
  showTeamLink = false
): AppNavLink[] {
  return appNavRows(showTeamLink).filter(({ href }) =>
    screen === "booking" ? bookingHrefs.has(href) : !bookingHrefs.has(href) && !primaryMobileHrefs.has(href)
  );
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
