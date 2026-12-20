/** Quick-jump targets for the phone command palette. Pure data — no fetches or writes. */

export const OPEN_COMMAND_PALETTE_EVENT = "storyboard:open-command-palette";
export const OPEN_ASK_MANAGER_EVENT = "storyboard:open-ask-manager";
export const OPEN_APPROVAL_PREVIEW_EVENT = "storyboard:open-approval-preview";
export const PALETTE_RECORD_LIMIT = 40;

export type PaletteGroup = "Pages" | "Venues" | "Shows" | "Bands";
export type PaletteAction = "navigate" | "preview" | "switch-band";

export type PaletteItem = {
  id: string;
  group: PaletteGroup;
  label: string;
  keywords: string[];
  href: string;
  action: PaletteAction;
  hint?: string;
  artistId?: string;
};

export type JumpBand = { artistId: string; artistName: string };
export type JumpVenue = { id: string; name: string; city?: string | null };
export type JumpShow = { id: string; title: string; type: string; venueName?: string | null };

type ShortcutEvent = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
};

export function isPaletteShortcut(event: ShortcutEvent) {
  if (event.altKey || event.shiftKey || event.repeat) return false;
  if (!event.metaKey && !event.ctrlKey) return false;
  return event.key.toLowerCase() === "k";
}

/** Stage Mode owns the keyboard. `/setlists/:id/stage` is the route. */
export function isStageRoute(pathname: string | null | undefined) {
  return typeof pathname === "string" && /^\/setlists\/[^/]+\/stage(?:\/|$)/.test(pathname);
}

/** cmdk filter: 1 keeps the row, 0 hides it. Matching is case-insensitive. */
export function scorePaletteEntry(value: string, search: string, keywords: string[] = []) {
  if (value === "ask-duder") return 0.1;
  const query = search.trim().toLocaleLowerCase();
  if (!query) return 1;
  const haystack = [value, ...keywords].join(" ").toLocaleLowerCase();
  return haystack.includes(query) ? 1 : 0;
}

export function findPaletteItem(items: readonly PaletteItem[], value: string) {
  const key = value.trim().toLowerCase();
  return items.find((item) => item.id.toLowerCase() === key) ?? null;
}

function page(item: Omit<PaletteItem, "group" | "action"> & { action?: PaletteAction }): PaletteItem {
  return { group: "Pages", action: item.action ?? "navigate", ...item };
}

export function buildPaletteItems(input: {
  showTeamLink: boolean;
  bands: readonly JumpBand[];
  currentArtistId: string | null;
  venues: readonly JumpVenue[];
  shows: readonly JumpShow[];
}): PaletteItem[] {
  const pages: PaletteItem[] = [
    page({ id: "page-today", label: "Home", href: "/dashboard", keywords: ["today", "dashboard", "home"] }),
    page({ id: "page-inbox", label: "Approvals", href: "/approvals", keywords: ["inbox", "approvals", "decisions"] }),
    page({ id: "page-shows", label: "Shows", href: "/operations", keywords: ["shows", "gigs", "events", "band admin"] }),
    page({ id: "page-show-day", label: "Show Day", href: "/show-day", keywords: ["show day", "day of", "advance"] }),
    page({ id: "page-setlists", label: "Setlists", href: "/operations?tab=music", keywords: ["setlists", "setlist", "music", "songs"] }),
    page({ id: "page-grok-bot", label: "Grok Bot", href: "/grok-bot", keywords: ["grok", "grok bot", "handoff", "research"] }),
    page({ id: "page-social", label: "Social", href: "/social", keywords: ["social", "posts"] }),
    page({ id: "page-manager", label: "Duder", href: "/duder", keywords: ["manager", "duder"] }),
    page({ id: "page-venues", label: "Venues", href: "/venues", keywords: ["venues", "rooms"] }),
    page({ id: "page-bands", label: "Bands", href: "/band", keywords: ["bands", "band profile"] }),
    page({
      id: "page-settings",
      label: "Settings",
      href: "/settings",
      hint: "Notifications",
      keywords: ["settings", "notifications", "preferences"]
    }),
    page({ id: "page-calendar", label: "Calendar", href: "/calendar", keywords: ["calendar"] }),
    page({ id: "page-tasks", label: "Tasks", href: "/tasks", keywords: ["tasks"] }),
    page({ id: "page-booking", label: "Booking", href: "/booking", keywords: ["booking", "pipeline"] }),
    page({ id: "page-replies", label: "Booking replies", href: "/booking-inbox", keywords: ["inbox", "replies"] }),
    page({
      id: "page-approval-preview",
      label: "Approval preview",
      href: "/approvals",
      action: "preview",
      keywords: ["quick actions", "drafts", "defer", "archive", "approval preview"]
    })
  ];
  if (input.showTeamLink) {
    pages.push(page({ id: "page-team", label: "Team", href: "/team", keywords: ["team", "members"] }));
  }

  const bands = input.bands.flatMap((band): PaletteItem[] => {
    const artistId = band.artistId.trim();
    const label = band.artistName.trim();
    if (!artistId || !label) return [];
    const current = artistId === input.currentArtistId;
    return [{
      id: `band-${artistId}`,
      group: "Bands",
      label,
      href: "/band",
      action: current ? "navigate" : "switch-band",
      artistId,
      hint: current ? "Current band" : "Switch to this band",
      keywords: ["band", label]
    }];
  });

  const venues = input.venues
    .flatMap((venue): PaletteItem[] => {
      const id = venue.id.trim();
      const label = venue.name.trim();
      if (!id || !label) return [];
      const city = venue.city?.trim() || "";
      return [{
        id: `venue-${id}`,
        group: "Venues",
        label,
        href: `/venues?venue=${encodeURIComponent(id)}`,
        action: "navigate",
        keywords: ["venue", label, city].filter(Boolean),
        ...(city ? { hint: city } : {})
      }];
    })
    .sort((a, b) => a.label.localeCompare(b.label))
    .slice(0, PALETTE_RECORD_LIMIT);

  const shows = input.shows
    .flatMap((show): PaletteItem[] => {
      if (show.type !== "gig") return [];
      const id = show.id.trim();
      const label = show.title.trim();
      if (!id || !label) return [];
      const venueName = show.venueName?.trim() || "";
      return [{
        id: `show-${id}`,
        group: "Shows",
        label,
        href: `/operations/events/${encodeURIComponent(id)}`,
        action: "navigate",
        keywords: ["show", "gig", label, venueName].filter(Boolean),
        ...(venueName ? { hint: venueName } : {})
      }];
    })
    .sort((a, b) => a.label.localeCompare(b.label))
    .slice(0, PALETTE_RECORD_LIMIT);

  return [...pages, ...bands, ...venues, ...shows];
}
