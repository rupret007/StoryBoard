/**
 * Band regions against a venue's city and region. "OK", "Okla." and "Oklahoma"
 * are one state, and a metro entry such as "Oklahoma City metro (OKC, Norman,
 * Edmond)" matches venues in those cities. A recognized venue state must equal
 * the entry's state or that metro's state, so Dallas, GA is not inside
 * "Dallas, TX" or DFW. The state on a "City, ST" entry only limits that city
 * (and its metro alias). Only an entry that is just a state ("TX", "Texas")
 * covers every venue in the state, so "Dallas, TX" is not El Paso. A bare city
 * ("Denton") is limited to states named anywhere else in the list; with no
 * state named at all it still matches that city in any state. A venue state
 * written as "GA, USA", "Georgia, USA", "Dallas, GA 30132" or "Georgia (US)"
 * is still that state. When an entry limits a city to a state and the venue's
 * state still can't be recognized, that city does not match. Kansas City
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

/** US country words only. "Georgia, Canada" is not Georgia. */
const US_COUNTRY = /^(?:us|usa|u s|u s a|united states|united states of america)$/;
const TRAILING_COUNTRY_OR_ZIP = /(?:[,/|]|\s+[–—-]\s+|\s)\s*(?:u\.?\s*s\.?(?:\s*a\.?)?|usa|united states(?:\s+of\s+america)?|\d{5}(?:-\d{4})?)\s*$/i;

function isUsCountry(text: string) {
  return US_COUNTRY.test(clean(text));
}

function isZip(key: string) {
  return /^\d{5}(?: \d{4})?$/.test(key);
}

/** "(US)" and "(U.S.A.)" are country tags. "(TX)" stays, because that is a state. */
function stripCountryParens(value: string) {
  return value.replace(/\(([^)]*)\)/g, (full, inner: string) => (isUsCountry(inner) ? " " : full));
}

/** "GA30132" is Georgia plus a ZIP, not an unknown token. */
function unglueStateZip(value: string) {
  return value.replace(/\b([A-Za-z]{2})(?=\d{5}(?:-\d{4})?\b)/g, (code) => (normalizeUsState(code) ? `${code} ` : code));
}

/**
 * The state at the end of a piece. "North Carolina" and "New York" win.
 * "Oklahoma City" does not become Oklahoma, and a trailing non-state
 * ("Canada") does not reveal a state written earlier in the piece.
 */
function stateFromTail(piece: string): string | null {
  const words = clean(piece).split(/\s+/).filter(Boolean);
  for (let size = Math.min(3, words.length); size >= 1; size -= 1) {
    const state = STATE_BY_NAME.get(words.slice(-size).join(" "));
    if (state) return state;
  }
  return null;
}

/**
 * A US state from "TX", "Dallas, GA", "GA, USA", "Georgia, USA", "GA 30303",
 * "Dallas, GA 30132", "Georgia (US)" and the same shapes with mixed case,
 * a ZIP+4, or "United States". A country that is not the US hides the state.
 * Anything still unrecognized is null, and a state-limited entry then misses.
 */
function recognizedVenueState(region: string | null | undefined): string | null {
  const raw = (region ?? "").normalize("NFKC").trim();
  if (!raw) return null;
  const direct = normalizeUsState(raw);
  if (direct) return direct;
  let text = stripCountryParens(unglueStateZip(raw));
  for (let i = 0; i < 6; i += 1) {
    const next = text.replace(TRAILING_COUNTRY_OR_ZIP, "").replace(/[\s,;:|/–—.-]+$/g, "").trim();
    if (next === text) break;
    text = next;
  }
  const whole = normalizeUsState(text);
  if (whole) return whole;
  const pieces = text.split(/[,/]|[\s]*[–—-][\s]*/).map((piece) => piece.trim()).filter(Boolean);
  while (pieces.length) {
    const last = pieces[pieces.length - 1]!;
    if (isUsCountry(last) || isZip(clean(last))) { pieces.pop(); continue; }
    break;
  }
  const last = pieces[pieces.length - 1];
  if (!last) return null;
  const trimmed = last.replace(/\s+(?:u\.?\s*s\.?(?:\s*a\.?)?|usa|united states(?:\s+of\s+america)?|\d{5}(?:-\d{4})?)\s*$/i, "").trim();
  return stateFromTail(trimmed || last);
}

/**
 * A place with no state limit matches in any state. A place limited to a
 * state matches only that state. An unrecognized venue state does not satisfy
 * a limit: "GA, USA" is not Dallas, TX, and neither is a region we can't read.
 */
function placeFits(band: BandRegion, place: string, venueState: string | null) {
  const rules = band.placeRules.get(place);
  if (!rules?.length) return false;
  return rules.some((states) => states === null || (venueState !== null && states.has(venueState)));
}

/**
 * City names the band typed with no state, and that are not a known metro.
 * "Denton" is one. "Dallas" and "Denton, TX" are not. Used to warn in the
 * regions field that a bare city matches that city in every state.
 */
export function unconstrainedRegionCities(entries: readonly string[]): string[] {
  const band = parseBandRegions(entries);
  const found: string[] = [];
  for (const entry of entries) {
    const shown = entry.trim();
    if (!shown || normalizeUsState(shown)) continue;
    const pieces = shown.split(/[(),;/&|]|\band\b/i).map((piece) => piece.trim()).filter(Boolean);
    if (pieces.some((piece) => normalizeUsState(piece))) continue;
    for (const name of pieces) {
      const place = normalizePlace(name);
      const rules = place ? band.placeRules.get(place) : undefined;
      if (rules?.some((rule) => rule === null) && !found.includes(name)) found.push(name);
    }
  }
  return found;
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
