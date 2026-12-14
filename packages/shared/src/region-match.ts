/**
 * Band regions against a venue's city and region. "OK", "Okla." and "Oklahoma"
 * are one state, and a metro entry such as "Oklahoma City metro (OKC, Norman,
 * Edmond)" matches venues in those cities. A recognized venue state must equal
 * the entry's state or that metro's state, so Dallas, GA is not inside
 * "Dallas, TX" or DFW. The state on a "City, ST" entry only limits that city
 * (and its metro alias). Only an entry that is just a state ("TX", "Texas")
 * covers every venue in the state, so "Dallas, TX" is not El Paso. A bare city
 * ("Denton") is limited to states named anywhere else in the list; with no
 * state named at all it still matches that city in any state. Kansas City
 * covers both KS and MO. Fail-closed: a venue with no region is unknown
 * (callers keep it out), and anything not clearly inside a band region is
 * no_match. Pure and deterministic.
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

/**
 * States a named metro actually covers. A city match may use these only when
 * the band entry did not name a different state. Kansas City is the one metro
 * here that sits in two states.
 */
const METRO_STATES: Readonly<Record<string, readonly string[]>> = {
  okc: ["OK"], "oklahoma city": ["OK"], norman: ["OK"], edmond: ["OK"],
  dfw: ["TX"], dallas: ["TX"], "fort worth": ["TX"],
  atx: ["TX"], austin: ["TX"],
  kc: ["KS", "MO"], "kansas city": ["KS", "MO"],
  nyc: ["NY"], "new york": ["NY"],
  stl: ["MO"], "st louis": ["MO"],
  slc: ["UT"], "salt lake city": ["UT"],
  philly: ["PA"], philadelphia: ["PA"]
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

/**
 * `null` means the entry named a city and no state, and the city is not a known
 * metro. After the list is parsed, a null rule is limited to states named
 * elsewhere when the list names any.
 */
type PlaceRule = Set<string> | null;

export type BandRegion = {
  states: Set<string>;
  places: Set<string>;
  /** One rule per time a place was named. A venue matches if any rule accepts its state. */
  placeRules: Map<string, PlaceRule[]>;
  entries: Set<string>;
};

/**
 * States a place match will accept. A known metro with no state on the entry
 * uses the metro's states. An explicit state wins, except Kansas City, where
 * naming either side still covers KS and MO. A plain city with no state and
 * no metro stays unconstrained (`null`).
 */
function statesForPlace(entryStates: ReadonlySet<string>, place: string): PlaceRule {
  const metro = METRO_STATES[place];
  if (entryStates.size === 0) return metro ? new Set(metro) : null;
  const border = metro && metro.length > 1 && metro.some((state) => entryStates.has(state));
  return new Set(border ? [...entryStates, ...metro] : entryStates);
}

function addPlace(parsed: BandRegion, place: string, entryStates: ReadonlySet<string>) {
  if (!place) return;
  parsed.places.add(place);
  const rules = parsed.placeRules.get(place) ?? [];
  rules.push(statesForPlace(entryStates, place));
  parsed.placeRules.set(place, rules);
}

/**
 * Parse band region entries into whole-state matches, place names (with metro
 * aliases), and whole entries. A state token on a city entry limits that city.
 * It is not a whole-state match.
 */
export function parseBandRegions(entries: readonly string[]): BandRegion {
  const parsed: BandRegion = { states: new Set(), places: new Set(), placeRules: new Map(), entries: new Set() };
  const namedStates = new Set<string>();
  for (const entry of entries) {
    const whole = normalizePlace(entry);
    if (!whole) continue;
    parsed.entries.add(whole);
    const wholeState = normalizeUsState(entry);
    if (wholeState) { parsed.states.add(wholeState); namedStates.add(wholeState); continue; }
    const pieces = entry.split(/[(),;/&|]|\band\b/i);
    const entryStates = new Set<string>();
    const names: string[] = [];
    for (const piece of pieces) {
      const state = normalizeUsState(piece);
      if (state) { entryStates.add(state); namedStates.add(state); continue; }
      const place = normalizePlace(piece);
      if (place) names.push(place);
    }
    for (const place of names) {
      addPlace(parsed, place, entryStates);
      for (const alias of PLACE_ALIASES[place] ?? []) addPlace(parsed, alias, entryStates);
    }
  }
  // A bare city ("Denton" next to "TX") stays inside states the list already named.
  // A list that names no state leaves the city unconstrained.
  if (namedStates.size) {
    for (const [place, rules] of parsed.placeRules) {
      parsed.placeRules.set(place, rules.map((rule) => rule ?? new Set(namedStates)));
    }
  }
  return parsed;
}

/** A state code at the end of "Dallas, GA", or the whole region when it is itself a state. */
function recognizedVenueState(region: string | null | undefined): string | null {
  const direct = normalizeUsState(region);
  if (direct) return direct;
  const pieces = (region ?? "").split(/[,/]/).map((piece) => piece.trim()).filter(Boolean);
  return pieces.length >= 2 ? normalizeUsState(pieces[pieces.length - 1]) : null;
}

/**
 * A named place matches when the venue's state is not a recognized US state,
 * or it equals a state the entry named or the metro covers. A recognized
 * state that matches none of those is a miss: Dallas, GA is not Dallas, TX.
 */
function placeFits(band: BandRegion, place: string, venueState: string | null) {
  const rules = band.placeRules.get(place);
  if (!rules?.length) return false;
  if (!venueState) return true;
  return rules.some((states) => states === null || states.has(venueState));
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
  const state = recognizedVenueState(venue.region);
  if (state && band.states.has(state)) return { status: "match", via: "state" };
  const city = normalizePlace(venue.city);
  if (city && placeFits(band, city, state)) return { status: "match", via: "city" };
  const region = normalizePlace(venue.region);
  if (placeFits(band, region, state) || band.entries.has(region)) return { status: "match", via: "region" };
  return { status: "no_match" };
}

/** Two regions name the same place: one state ("OK" and "Oklahoma"), or the same text (both blank counts as the same). */
export function sameRegion(a: string | null | undefined, b: string | null | undefined) {
  const left = normalizeUsState(a);
  const right = normalizeUsState(b);
  if (left || right) return left === right;
  return normalizePlace(a) === normalizePlace(b);
}
