/**
 * Band regions against a venue's city and region. "OK", "Okla." and "Oklahoma"
 * are one state, and a metro entry such as "Oklahoma City metro (OKC, Norman,
 * Edmond)" matches venues in those cities. Fail-closed: a venue with no region
 * is unknown (callers keep it out), and anything not clearly inside a band
 * region is no_match. Pure and deterministic.
 */
export const US_STATES: Readonly<Record<string, string>> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming"
};

/** Common postal-era abbreviations (AP style), beyond the two-letter codes. */
const STATE_ABBREVIATIONS: Readonly<Record<string, string>> = {
  ala: "AL", ariz: "AZ", ark: "AR", calif: "CA", cal: "CA", colo: "CO", conn: "CT", del: "DE", fla: "FL",
  ill: "IL", ind: "IN", kan: "KS", kans: "KS", ky: "KY", md: "MD", mass: "MA", mich: "MI", minn: "MN",
  miss: "MS", mo: "MO", mont: "MT", neb: "NE", nebr: "NE", nev: "NV", okla: "OK", ore: "OR", oreg: "OR",
  pa: "PA", penn: "PA", tenn: "TN", tex: "TX", vt: "VT", va: "VA", wash: "WA", wis: "WI", wisc: "WI", wyo: "WY",
  "n mex": "NM", "n dak": "ND", "s dak": "SD", "w va": "WV", "d c": "DC", "washington dc": "DC", "washington d c": "DC"
};

const STATE_BY_NAME = new Map<string, string>([
  ...Object.entries(US_STATES).map(([code, name]) => [name.toLowerCase(), code] as const),
  ...Object.keys(US_STATES).map((code) => [code.toLowerCase(), code] as const),
  ...Object.entries(STATE_ABBREVIATIONS)
]);

/** Metro shorthand, as place aliases only ("LA" stays Louisiana). */
const PLACE_ALIASES: Readonly<Record<string, readonly string[]>> = {
  okc: ["oklahoma city"], nyc: ["new york"], dfw: ["dallas", "fort worth"], kc: ["kansas city"], stl: ["st louis"],
  slc: ["salt lake city"], atx: ["austin"], philly: ["philadelphia"]
};

const FILLER = /\b(?:metro(?:plex)?|area|greater|region|the)\b/g;

function clean(text: string | null | undefined) {
  return (text ?? "").normalize("NFKC").toLowerCase().replace(/[.'’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

/** Two-letter code for a US state code, name or common abbreviation; null otherwise. */
export function normalizeUsState(text: string | null | undefined): string | null {
  const key = clean(text);
  return key ? STATE_BY_NAME.get(key) ?? null : null;
}

/** A place name for comparison: lowercase, no punctuation, "Saint"/"Ft." spelled one way, filler words dropped. */
export function normalizePlace(text: string | null | undefined): string {
  const key = clean(text).replace(/\bsaint\b/g, "st").replace(/\bft\b/g, "fort");
  const stripped = key.replace(FILLER, " ").replace(/\s+/g, " ").trim();
  return stripped || key;
}

export type BandRegion = { states: Set<string>; places: Set<string>; entries: Set<string> };

/** Parse band region entries into states, place names (with metro aliases), and whole entries. */
export function parseBandRegions(entries: readonly string[]): BandRegion {
  const parsed: BandRegion = { states: new Set(), places: new Set(), entries: new Set() };
  for (const entry of entries) {
    const whole = normalizePlace(entry);
    if (!whole) continue;
    parsed.entries.add(whole);
    const wholeState = normalizeUsState(entry);
    if (wholeState) { parsed.states.add(wholeState); continue; }
    for (const piece of entry.split(/[(),;/&|]|\band\b/i)) {
      const state = normalizeUsState(piece);
      if (state) { parsed.states.add(state); continue; }
      const place = normalizePlace(piece);
      if (!place) continue;
      parsed.places.add(place);
      for (const alias of PLACE_ALIASES[place] ?? []) parsed.places.add(alias);
    }
  }
  return parsed;
}

export type RegionMatch =
  | { status: "no_rules" }
  | { status: "unknown" }
  | { status: "match"; via: "state" | "city" | "region" }
  | { status: "no_match" };

export function regionMatch(bandRegions: readonly string[], venue: { city: string | null; region: string | null }): RegionMatch {
  const band = parseBandRegions(bandRegions);
  if (!band.entries.size) return { status: "no_rules" };
  // An empty region is never rescued by the city: the band asked for regions, and this venue has none recorded.
  if (!venue.region?.trim()) return { status: "unknown" };
  const state = normalizeUsState(venue.region);
  if (state && band.states.has(state)) return { status: "match", via: "state" };
  const city = normalizePlace(venue.city);
  if (city && band.places.has(city)) return { status: "match", via: "city" };
  const region = normalizePlace(venue.region);
  if (band.places.has(region) || band.entries.has(region)) return { status: "match", via: "region" };
  return { status: "no_match" };
}

/** Two regions name the same place: one state ("OK" and "Oklahoma"), or the same text (both blank counts as the same). */
export function sameRegion(a: string | null | undefined, b: string | null | undefined) {
  const left = normalizeUsState(a);
  const right = normalizeUsState(b);
  if (left || right) return left === right;
  return normalizePlace(a) === normalizePlace(b);
}
