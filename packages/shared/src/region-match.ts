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
 * is still that state. A state counts only as the whole region, a full state
 * name, or a token after a comma or slash, before a ZIP, or before a US
 * country suffix. "Greater LA", "Seems ok" and "Republic of Georgia" are not
 * states. A ZIP that belongs to a different state makes the state unknown.
 * When an entry limits a city to a state and the venue's state still can't
 * be recognized, that city does not match. Kansas City covers both KS and
 * MO. Fail-closed: a venue with no region is unknown (callers keep it out),
 * and anything not clearly inside a band region is no_match. Pure and
 * deterministic.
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
  okc: ["oklahoma city"], nyc: ["new york"], dfw: ["dallas", "fort worth"],
  kc: ["kansas city", "overland park"], "kansas city": ["overland park"], "overland park": ["kansas city"],
  stl: ["st louis"], slc: ["salt lake city"], atx: ["austin"], philly: ["philadelphia"]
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
  kc: ["KS", "MO"], "kansas city": ["KS", "MO"], "overland park": ["KS", "MO"],
  nyc: ["NY"], "new york": ["NY"],
  stl: ["MO"], "st louis": ["MO"],
  slc: ["UT"], "salt lake city": ["UT"],
  philly: ["PA"], philadelphia: ["PA"]
};

const FILLER = /\b(?:metro(?:plex)?|area|greater|region|the)\b/g;

/** Cities this file already treats as metros. "Dallas TX" can name Texas. "Seems ok" cannot. */
const KNOWN_CITIES = new Set([
  "dallas", "fort worth", "austin", "norman", "edmond", "oklahoma city",
  "kansas city", "overland park", "tulsa", "new york", "st louis", "salt lake city", "philadelphia"
]);

function clean(text: string | null | undefined) {
  return (text ?? "").normalize("NFKC").toLowerCase().replace(/[.'’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

/** Only a positive hint. An unknown city may still be a real destination. */
export function isKnownMarketName(value: string) {
  const key = normalizePlace(value);
  return KNOWN_CITIES.has(key) || Object.hasOwn(METRO_STATES, key) || Object.hasOwn(PLACE_ALIASES, key);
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
const OTHER_COUNTRY = /^(?:canada|mexico|uk|u k|united kingdom|england|britain|great britain|australia|europe|eu|germany|france)$/;

/**
 * First three ZIP digits to a state. A prefix that is missing, or that
 * belongs to a different state than the one written beside it, makes the
 * venue state unknown. 752 is Texas. 301 and 303 are Georgia.
 */
const ZIP3: ReadonlyArray<readonly [number, number, string]> = [
  [5, 5, "NY"], [10, 27, "MA"], [28, 29, "RI"], [30, 38, "NH"], [39, 49, "ME"], [50, 59, "VT"],
  [60, 69, "CT"], [70, 89, "NJ"], [100, 149, "NY"], [150, 196, "PA"], [197, 199, "DE"],
  [200, 200, "DC"], [201, 201, "VA"], [202, 205, "DC"], [206, 219, "MD"], [220, 246, "VA"],
  [247, 268, "WV"], [270, 289, "NC"], [290, 299, "SC"], [300, 319, "GA"], [320, 339, "FL"],
  [341, 349, "FL"], [350, 369, "AL"], [370, 385, "TN"], [386, 397, "MS"], [398, 399, "GA"],
  [400, 427, "KY"], [430, 459, "OH"], [460, 479, "IN"], [480, 499, "MI"], [500, 528, "IA"],
  [530, 549, "WI"], [550, 567, "MN"], [570, 577, "SD"], [580, 588, "ND"], [590, 599, "MT"],
  [600, 629, "IL"], [630, 658, "MO"], [660, 679, "KS"], [680, 693, "NE"], [700, 714, "LA"],
  [716, 729, "AR"], [730, 749, "OK"], [750, 799, "TX"], [800, 816, "CO"], [820, 831, "WY"],
  [832, 838, "ID"], [840, 847, "UT"], [850, 865, "AZ"], [870, 884, "NM"], [885, 885, "TX"],
  [889, 898, "NV"], [900, 961, "CA"], [967, 968, "HI"], [970, 979, "OR"], [980, 994, "WA"],
  [995, 999, "AK"]
];

function isUsCountry(text: string) {
  return US_COUNTRY.test(clean(text));
}

function isOtherCountry(text: string) {
  return OTHER_COUNTRY.test(clean(text));
}

function zipState(zip: string): string | null {
  const prefix = Number(zip.slice(0, 3));
  if (!Number.isInteger(prefix)) return null;
  for (const [start, end, state] of ZIP3) {
    if (prefix >= start && prefix <= end) return state;
  }
  return null;
}

/** "(US)" and "(U.S.A.)" are country tags. "(TX)" stays, because that is a state. */
function stripCountryParens(value: string) {
  return value.replace(/\(([^)]*)\)/g, (full, inner: string) => (isUsCountry(inner) ? " " : full));
}

/** "GA30132" is Georgia plus a ZIP, not an unknown token. */
function unglueStateZip(value: string) {
  return value.replace(/\b([A-Za-z]{2})(?=\d{5}(?:-\d{4})?\b)/g, (code) => (normalizeUsState(code) ? `${code} ` : code));
}

function peelTrailingZip(segment: string): { rest: string; zip: string | null } {
  const only = segment.match(/^(\d{5})(?:\+\d{4})?$/);
  if (only) return { rest: "", zip: only[1]! };
  const match = segment.match(/^(.*\S)\s+(\d{5})(?:\+\d{4})?$/);
  if (!match) return { rest: segment, zip: null };
  return { rest: match[1]!.trim(), zip: match[2]! };
}

type Segment =
  | { kind: "us" }
  | { kind: "other" }
  | { kind: "zip"; zip: string }
  | { kind: "state"; state: string; zip?: string }
  | { kind: "junk" };

function classifySegment(segment: string): Segment {
  if (isUsCountry(segment)) return { kind: "us" };
  if (isOtherCountry(segment)) return { kind: "other" };
  const whole = normalizeUsState(segment);
  if (whole) return { kind: "state", state: whole };
  const peeled = peelTrailingZip(segment);
  if (peeled.zip) {
    const state = peeled.rest ? normalizeUsState(peeled.rest) : null;
    if (state) return { kind: "state", state, zip: peeled.zip };
    if (!peeled.rest) return { kind: "zip", zip: peeled.zip };
    return { kind: "junk" };
  }
  const words = segment.split(/\s+/).filter(Boolean);
  for (let size = Math.min(4, words.length - 1); size >= 1; size -= 1) {
    const tail = words.slice(-size).join(" ");
    const rest = words.slice(0, -size).join(" ");
    if (!rest) continue;
    if (isUsCountry(tail)) {
      const state = normalizeUsState(rest);
      return state ? { kind: "state", state } : { kind: "junk" };
    }
    if (isOtherCountry(tail)) return { kind: "other" };
  }
  return { kind: "junk" };
}

/**
 * A US state from the whole region ("TX", "Texas", "Tx."), a full state name,
 * or a token after a comma or slash ("Dallas, TX", "GA / USA"), before a ZIP
 * ("TX 75201"), or before a US country suffix ("TX, USA", "US-TX",
 * "Georgia (US)"). A trailing English word ("Greater LA", "Seems ok",
 * "Near me", "Republic of Georgia") is not a state. A ZIP from another state
 * ("TX 30132") drops the state. Anything else is null, and a state-limited
 * entry then misses.
 */
type RegionPiece = { text: string; afterSpacedDash: boolean; afterComma: boolean };

/** "US-TX" is a state. "co-op" and "Winston-Salem" are not. */
function peelDashState(piece: string): { head: string; state: string | null } {
  const match = piece.match(/^(.*\S)[–—-]([A-Za-z.]+)$/);
  if (!match?.[2]) return { head: piece, state: null };
  const state = normalizeUsState(match[2]);
  if (!state) return { head: piece, state: null };
  return { head: match[1]!.trim(), state };
}

function regionPieces(text: string): RegionPiece[] {
  const out: RegionPiece[] = [];
  let afterSpacedDash = false;
  let afterComma = false;
  for (const bit of text.split(/(\s+[–—-]\s+|[,/()])/)) {
    if (!bit.trim()) continue;
    if (/^\s*[–—-]\s*$/.test(bit)) { afterSpacedDash = true; afterComma = false; continue; }
    if (bit === ",") { afterComma = true; afterSpacedDash = false; continue; }
    if (/^[()/]$/.test(bit)) { afterSpacedDash = false; afterComma = false; continue; }
    const peeled = peelDashState(bit.trim());
    if (peeled.state) {
      if (peeled.head) out.push({ text: peeled.head, afterSpacedDash, afterComma });
      out.push({ text: peeled.state, afterSpacedDash: false, afterComma: false });
    } else {
      out.push({ text: bit.trim(), afterSpacedDash, afterComma });
    }
    afterSpacedDash = false;
    afterComma = false;
  }
  return out;
}

function sameWrittenCity(regionText: string, venueCity: string | null | undefined) {
  const left = clean(regionText);
  const right = clean(venueCity);
  return left !== "" && left === right;
}

function recognizedVenueState(region: string | null | undefined, venueCity?: string | null): string | null {
  const raw = (region ?? "").normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
  if (!raw) return null;
  const text = stripCountryParens(unglueStateZip(raw)).replace(/(\d{5})-(\d{4})\b/g, "$1+$2");
  const direct = normalizeUsState(text);
  if (direct) return direct;
  // A hyphen inside a word ("co-op", "in-state", "Winston-Salem") is not a
  // separator. " - " is. "US-TX" is peeled because the dash ends on a state.
  const pieces = regionPieces(text);
  let state: string | null = null;
  const zips: string[] = [];
  const stateCodes = new Set<string>();
  let otherCountry = false;
  for (let index = 0; index < pieces.length; index += 1) {
    const piece = pieces[index]!;
    // Every 2-letter code counts, including one the city rule will ignore.
    // Two different codes ("Bangor, me - ok", "Bangor, ME, or NH") is not a state.
    for (const match of [piece.text.match(/^([A-Za-z]{2})\.?$/), piece.text.match(/^([A-Za-z]{2})\.?\s+\d/)]) {
      const code = match?.[1] ? normalizeUsState(match[1]) : null;
      if (code) stateCodes.add(code);
    }
    // "ME or NH" is two codes. The lead counts as the state only when a
    // comma code would: uppercase, a known city, or the venue's own city.
    const orPair = piece.text.match(/^([A-Za-z]{2})\.?\s+or\s+([A-Za-z]{2})\b/i);
    if (orPair) {
      const lead = orPair[1] ? normalizeUsState(orPair[1]) : null;
      const extra = orPair[2] ? normalizeUsState(orPair[2]) : null;
      if (lead) stateCodes.add(lead);
      if (extra) stateCodes.add(extra);
      const prior = index > 0 ? pieces[index - 1] : undefined;
      const priorPlace = prior && !prior.afterSpacedDash ? normalizePlace(prior.text) : "";
      const known = Boolean(priorPlace && KNOWN_CITIES.has(priorPlace));
      const ownCity = Boolean(prior && sameWrittenCity(prior.text, venueCity));
      const upper = /^[A-Z]{2}\b/.test(piece.text);
      if (lead && (upper || known || ownCity) && (!state || state === lead)) state = lead;
    }
    // "Some bar - ok" is not Oklahoma. A 2-letter code after " - " counts
    // only when the words before it are a city this file already knows.
    // After a comma, a lowercase or mixed-case code ("Bangor, me") counts
    // when those words are a known city or the venue's own city. An
    // uppercase code ("Winston-Salem, NC") still counts on its own.
    if (/^[A-Za-z]{2}\.?$/.test(piece.text) && normalizeUsState(piece.text) && (piece.afterSpacedDash || piece.afterComma)) {
      const prior = index > 0 ? pieces[index - 1] : undefined;
      const priorPlace = prior && !prior.afterSpacedDash ? normalizePlace(prior.text) : "";
      const known = KNOWN_CITIES.has(priorPlace);
      const ownCity = Boolean(prior && sameWrittenCity(prior.text, venueCity));
      const upper = /^[A-Z]{2}\.?$/.test(piece.text);
      if (piece.afterSpacedDash && !known) continue;
      if (piece.afterComma && !known && !ownCity && !upper) continue;
    }
    const segment = classifySegment(piece.text);
    if (segment.kind === "other") otherCountry = true;
    if (segment.kind === "zip") zips.push(segment.zip);
    if (segment.kind === "state") {
      if (state && state !== segment.state) {
        const left = state;
        const right = segment.state;
        const capital = (left === "WA" && right === "DC") || (left === "DC" && right === "WA");
        if (!capital) return null;
        state = "DC";
      } else {
        state = segment.state;
      }
      if (segment.zip) zips.push(segment.zip);
    }
  }
  // ", or NH" and " or NH" are another code, even when "or" is its own word.
  for (const match of text.matchAll(/\bor\s+([A-Za-z]{2})\b/gi)) {
    const code = normalizeUsState(match[1]);
    if (code) stateCodes.add(code);
  }
  if (otherCountry || stateCodes.size > 1) return null;
  // "Dallas TX" is Texas. "Seems ok" and "Near me" are not, because the
  // word before the code is not a city this file already knows.
  if (!state && zips.length === 0 && pieces.length === 1) state = stateFromKnownCity(pieces[0]!.text);
  if (!state) return null;
  for (const zip of zips) {
    if (zipState(zip) !== state) return null;
  }
  return state;
}

/** The whole segment is a known city plus a state code or name, and nothing else. */
function stateFromKnownCity(segment: string): string | null {
  const words = clean(segment).split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;
  const state = STATE_BY_NAME.get(words[words.length - 1]!) ?? null;
  if (!state) return null;
  const city = words.slice(0, -1).join(" ");
  return KNOWN_CITIES.has(city) ? state : null;
}

function placesFor(text: string | null | undefined): string[] {
  const place = normalizePlace(text);
  if (!place) return [];
  return [place, ...(PLACE_ALIASES[place] ?? [])];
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
  const state = recognizedVenueState(venue.region, venue.city);
  if (state && band.states.has(state)) return { status: "match", via: "state" };
  if (placesFor(venue.city).some((place) => placeFits(band, place, state))) return { status: "match", via: "city" };
  const regionPlaces = placesFor(venue.region);
  if (regionPlaces.some((place) => placeFits(band, place, state))) return { status: "match", via: "region" };
  const region = regionPlaces[0] ?? "";
  // "Greater LA" and "LA area" collapse to "la" after filler words drop.
  // That leftover state code is not an entry match. A real "LA" already
  // matched above, because its state was recognized.
  if (band.entries.has(region) && !normalizeUsState(region)) return { status: "match", via: "region" };
  return { status: "no_match" };
}

/** Two regions name the same place: one state ("OK" and "Oklahoma"), or the same text (both blank counts as the same). */
export function sameRegion(a: string | null | undefined, b: string | null | undefined) {
  const left = normalizeUsState(a);
  const right = normalizeUsState(b);
  if (left || right) return left === right;
  return normalizePlace(a) === normalizePlace(b);
}

/** Two countries are the same: any way to write the United States, or the same text. */
export function sameCountry(a: string | null | undefined, b: string | null | undefined) {
  const key = (text: string | null | undefined) => {
    const country = clean(text) || (text ?? "").trim().toLowerCase();
    return US_COUNTRY.test(country) ? "us" : country;
  };
  return key(a) === key(b);
}
