import { sanitizeOperatorHref } from "./operator-href";

type EpkProfile = {
  homeCity: string | null;
  homeRegion: string | null;
  homeCountry: string | null;
  genres: string[];
  targetCapacityMin: number | null;
  targetCapacityMax: number | null;
  bookingPitch: string | null;
  pressKitUrl: string | null;
  liveVideoUrl: string | null;
};

export type Epk = {
  bandName: string;
  bookingPitch: string | null;
  genres: string[];
  homeMarket: string | null;
  capacityRange: { min: number; max: number } | null;
  members: { name: string; roles: string[] }[];
  links: { pressKitUrl: string | null; liveVideoUrl: string | null };
  completeness: { section: string; hint: string; href: "/band" }[];
};

export function buildEpk(artist: {
  name: string;
  bookingProfile: EpkProfile | null;
  bandMembers: { name: string; roles: string[]; active: boolean }[];
}): Epk {
  const { bookingProfile: profile } = artist;
  const bookingPitch = profile?.bookingPitch?.trim() || null;
  const genres = (profile?.genres ?? []).map((genre) => genre.trim()).filter(Boolean);
  const homeMarket = [profile?.homeCity, profile?.homeRegion, profile?.homeCountry]
    .map((part) => part?.trim()).filter(Boolean).join(", ") || null;
  const min = profile?.targetCapacityMin;
  const max = profile?.targetCapacityMax;
  const capacityRange = min != null && max != null && min > 0 && min <= max ? { min, max } : null;
  const members = artist.bandMembers
    .filter((member) => member.active && member.name.trim())
    .map(({ name, roles }) => ({ name: name.trim(), roles: roles.map((role) => role.trim()).filter(Boolean) }));
  const links = {
    pressKitUrl: sanitizeOperatorHref(profile?.pressKitUrl),
    liveVideoUrl: sanitizeOperatorHref(profile?.liveVideoUrl)
  };
  const sections = [
    { section: "booking_pitch", present: bookingPitch, hint: "Add a short booking pitch" },
    { section: "genres", present: genres.length, hint: "Add at least one genre" },
    { section: "home_market", present: profile?.homeCity?.trim(), hint: "Add your home city" },
    { section: "capacity_range", present: capacityRange, hint: "Set your target venue capacity range" },
    { section: "lineup", present: members.length, hint: "Add an active band member" },
    { section: "links", present: links.pressKitUrl || links.liveVideoUrl, hint: "Add a press kit or live video link" }
  ];

  return {
    bandName: artist.name.trim(), bookingPitch, genres, homeMarket, capacityRange, members, links,
    completeness: sections.filter(({ present }) => !present).map(({ section, hint }) => ({ section, hint, href: "/band" }))
  };
}

export function formatEpkText({ bandName, bookingPitch, genres, homeMarket, capacityRange, members, links }: Epk): string {
  const lines = [bandName];
  if (bookingPitch) lines.push("", bookingPitch);
  const details = [
    homeMarket && `Home market: ${homeMarket}`,
    genres.length ? `Genres: ${genres.join(", ")}` : null,
    capacityRange && `Target venue capacity: ${capacityRange.min}–${capacityRange.max}`
  ].filter((detail) => detail !== null);
  if (details.length) lines.push("", ...details);
  if (members.length) {
    lines.push("", "Lineup", ...members.map(({ name, roles }) => roles.length ? `${name} — ${roles.join(", ")}` : name));
  }
  if (links.pressKitUrl || links.liveVideoUrl) {
    lines.push("");
    if (links.pressKitUrl) lines.push(`Press kit: ${links.pressKitUrl}`);
    if (links.liveVideoUrl) lines.push(`Live video: ${links.liveVideoUrl}`);
  }
  return lines.join("\n");
}
