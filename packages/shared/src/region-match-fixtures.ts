/**
 * Every region repro from rounds 1–4, plus hostile trailing-word variants.
 * Unit tests and manager evals both call failingRegionFixtures().
 */
import { regionMatch, type RegionMatch } from "./region-match";

export type RegionFixture = {
  id: string;
  band: readonly string[];
  city: string;
  region: string | null;
  expect: RegionMatch["status"];
};

const dallas = ["Dallas, TX"] as const;
const row = (
  id: string,
  band: readonly string[],
  city: string,
  region: string | null,
  expect: RegionMatch["status"]
): RegionFixture => ({ id, band, city, region, expect });

export const regionMatchFixtures: readonly RegionFixture[] = [
  // Round 1–2. A city-and-state entry does not cover the state. A bare city
  // is limited to states named elsewhere. A lone city still matches anywhere.
  row("el-paso-under-dallas", dallas, "El Paso", "TX", "no_match"),
  row("dallas-under-dallas", dallas, "Dallas", "TX", "match"),
  row("lone-tx-covers-el-paso", ["TX"], "El Paso", "TX", "match"),
  row("lone-texas-covers-el-paso", ["Texas"], "El Paso", "TX", "match"),
  row("guymon-under-okc", ["Oklahoma City, OK"], "Guymon", "OK", "no_match"),
  row("okc-under-okc", ["Oklahoma City, OK"], "Oklahoma City", "OK", "match"),
  row("denton-md-beside-tx", ["TX", "Denton"], "Denton", "MD", "no_match"),
  row("denton-tx-beside-tx", ["TX", "Denton"], "Denton", "TX", "match"),
  row("lone-denton-any-state", ["Denton"], "Denton", "MD", "match"),
  row("kansas-city-both-states", ["Kansas City, KS"], "Kansas City", "MO", "match"),
  row("kansas-state-is-not-missouri", ["Kansas"], "Kansas City", "MO", "no_match"),
  row("dfw-rejects-georgia", ["DFW"], "Dallas", "GA", "no_match"),
  row("dfw-accepts-fort-worth", ["DFW"], "Fort Worth", "TX", "match"),
  row("atx-rejects-minnesota", ["ATX"], "Austin", "MN", "no_match"),
  row("norman-arkansas", ["Oklahoma City metro (OKC, Norman, Edmond)"], "Norman", "Arkansas", "no_match"),
  row("norman-oklahoma", ["Oklahoma City metro (OKC, Norman, Edmond)"], "Norman", "OK", "match"),

  // Round 3. Country suffixes, ZIPs and punctuation still name a state.
  // An unreadable state misses a state-limited entry.
  row("ga-usa", dallas, "Dallas", "GA, USA", "no_match"),
  row("georgia-usa", dallas, "Dallas", "Georgia, USA", "no_match"),
  row("dallas-ga-zip", dallas, "Dallas", "Dallas, GA 30132", "no_match"),
  row("georgia-paren-us", dallas, "Dallas", "Georgia (US)", "no_match"),
  row("ga-slash-usa", dallas, "Dallas", "GA / USA", "no_match"),
  row("georgia-canada", ["GA"], "Atlanta", "Georgia, Canada", "no_match"),
  row("narnia", dallas, "Dallas", "Narnia", "no_match"),
  row("usa-alone", dallas, "Dallas", "USA", "no_match"),
  row("eu-alone", dallas, "Dallas", "EU", "no_match"),
  row("zip-only", dallas, "Dallas", "75201", "no_match"),
  row("city-only-region", dallas, "Dallas", "Dallas", "no_match"),
  row("us-ga", dallas, "Dallas", "US-GA", "no_match"),
  row("fullwidth-ga", dallas, "Dallas", "ＧＡ，ＵＳＡ", "no_match"),
  row("zero-width-ga-misses-dallas", dallas, "Dallas", "G\u200BA", "no_match"),
  row("homoglyph-ga-misses-dallas", dallas, "Dallas", "G\u0410", "no_match"),
  row("homoglyph-ga-is-not-georgia", ["GA"], "Atlanta", "G\u0410", "no_match"),
  row("tx-usa", dallas, "Dallas", "TX, USA", "match"),
  row("texas-united-states", dallas, "Dallas", "Texas, United States", "match"),
  row("texas-paren-us", dallas, "Dallas", "Texas (US)", "match"),
  row("dallas-tx-zip", dallas, "Dallas", "Dallas, TX 75201", "match"),
  row("tx-zip-plus-4", dallas, "Dallas", "tx 75201-1234", "match"),
  row("mixed-case-tx", dallas, "Dallas", "dAlLaS, Tx (US)", "match"),
  row("tx-slash-usa", dallas, "Dallas", "TX / USA", "match"),
  row("tex-usa", dallas, "Dallas", "Tex., U.S.A.", "match"),
  row("el-paso-zip-under-dallas", dallas, "El Paso", "TX 79901", "no_match"),
  row("austin-mn-zip", ["ATX"], "Austin", "Austin, MN 55912", "no_match"),
  row("new-york-zip", ["NY"], "Buffalo", "New York, NY 10001", "match"),
  row("north-carolina-usa", ["NC"], "Durham", "North Carolina, USA", "match"),
  row("missouri-usa-kansas-city", ["Kansas City, KS"], "Kansas City", "Missouri, USA", "match"),
  row("empty-region", dallas, "Dallas", null, "unknown"),
  row("blank-region", dallas, "Dallas", "   ", "unknown"),
  row("no-rules", [], "Dallas", "TX", "no_rules"),
  row("lone-denton-narnia", ["Denton"], "Denton", "Narnia", "match"),
  row("okc-city-only-region", ["Oklahoma City, OK"], "Oklahoma City", "Oklahoma City", "no_match"),

  // Round 4. A trailing English word is not a state. A ZIP from another
  // state drops the state. A real "LA" still matches Louisiana.
  row("greater-la", ["LA"], "Los Angeles", "Greater LA", "no_match"),
  row("east-la", ["LA"], "Los Angeles", "East LA", "no_match"),
  row("live-in-la", ["LA"], "Los Angeles", "Live in LA", "no_match"),
  row("la-area", ["LA"], "Los Angeles", "LA area", "no_match"),
  row("la-metro", ["LA"], "Los Angeles", "LA metro", "no_match"),
  row("east-of-la", ["LA"], "Los Angeles", "East of LA", "no_match"),
  row("republic-of-georgia", ["GA"], "Atlanta", "Republic of Georgia", "no_match"),
  row("seems-ok", ["OK"], "Oklahoma City", "Seems ok", "no_match"),
  row("just-ok", ["OK"], "Norman", "Just ok", "no_match"),
  row("feeling-ok", ["OK"], "Tulsa", "Feeling ok", "no_match"),
  row("near-me", ["ME"], "Portland", "Near me", "no_match"),
  row("meet-me", ["ME"], "Bangor", "Meet me", "no_match"),
  row("call-me", ["ME"], "Augusta", "Call me", "no_match"),
  row("based-in-oh", ["OH"], "Columbus", "Based in OH", "no_match"),
  row("sounds-oh", ["OH"], "Cleveland", "Sounds oh", "no_match"),
  row("from-pa", ["PA"], "Pittsburgh", "From PA", "no_match"),
  row("my-pa", ["PA"], "Philadelphia", "My pa", "no_match"),
  row("sounds-hi", ["HI"], "Honolulu", "Sounds hi", "no_match"),
  row("say-hi", ["HI"], "Hilo", "Say hi", "no_match"),
  row("either-or", ["OR"], "Portland", "Either or", "no_match"),
  row("this-or", ["OR"], "Eugene", "This or", "no_match"),
  row("the-id", ["ID"], "Boise", "The ID", "no_match"),
  row("photo-id", ["ID"], "Boise", "Photo id", "no_match"),
  row("go-al", ["AL"], "Birmingham", "Go AL", "no_match"),
  row("et-al", ["AL"], "Mobile", "et al", "no_match"),
  row("south-de", ["DE"], "Wilmington", "South DE", "no_match"),
  row("cafe-de", ["DE"], "Dover", "Cafe de", "no_match"),
  row("west-co", ["CO"], "Denver", "West CO", "no_match"),
  row("company-co", ["CO"], "Boulder", "Company co", "no_match"),
  row("north-in", ["IN"], "Indianapolis", "North IN", "no_match"),
  row("live-in", ["IN"], "Austin", "Live in", "no_match"),
  row("east-la-zip", ["LA"], "Los Angeles", "East LA 90012", "no_match"),
  row("seems-ok-zip", ["OK"], "Oklahoma City", "Seems ok 73001", "no_match"),
  row("zip-disagrees-dallas", dallas, "Dallas", "Dallas, TX 30132", "no_match"),
  row("zip-disagrees-whole-state", ["TX"], "Dallas", "Dallas, TX 30132", "no_match"),
  row("los-angeles-california", ["LA"], "Los Angeles", "CA", "no_match"),
  row("shreveport-la", ["LA"], "Shreveport", "LA", "match"),
  row("new-orleans-louisiana", ["LA"], "New Orleans", "Louisiana", "match"),
  row("zero-width-is-georgia", ["GA"], "Atlanta", "G\u200BA", "match"),
  row("us-tx", dallas, "Dallas", "US-TX", "match"),
  row("tx-dot", dallas, "Dallas", "Tx.", "match"),
  row("tx-lower", dallas, "Dallas", "tx", "match"),
  row("winston-salem", ["NC"], "Winston-Salem", "Winston-Salem, NC", "match"),
  row("wilkes-barre", ["PA"], "Wilkes-Barre", "Wilkes-Barre, PA", "match"),
  row("washington-dc", ["DC"], "Washington", "Washington, DC", "match"),
  row("ga-zip-agrees", ["GA"], "Atlanta", "GA 30303", "match"),
  row("ga-zip-plus-4", ["GA"], "Atlanta", "GA 30303-1234", "match"),

  // Red team. A ZIP from another state drops the state, even for a whole-state entry.
  // A city nickname matches that city. Junk before a state code does not.
  row("tx-zip-new-york", ["TX"], "Dallas", "TX 10001", "no_match"),
  row("tx-zip-california", ["TX"], "Dallas", "TX 90210", "no_match"),
  row("ga-zip-texas", ["GA"], "Atlanta", "GA 75201", "no_match"),
  row("okc-alias", ["Oklahoma City, OK"], "OKC", "OK", "match"),
  row("okc-alias-wrong-state", ["Oklahoma City, OK"], "OKC", "TX", "no_match"),
  row("kc-alias-mo", ["Kansas City, MO"], "KC", "MO", "match"),
  row("kc-alias-ks", ["Kansas City, MO"], "KC", "KS", "match"),
  row("tulsa-seems-ok", ["Tulsa, OK"], "Tulsa", "Seems ok", "no_match"),
  row("bangor-near-me", ["Bangor, ME"], "Bangor", "Near me", "no_match"),
  row("from-ma", ["MA"], "Boston", "From MA", "no_match"),
  row("seems-ms", ["MS"], "Jackson", "Seems ms", "no_match"),
  row("west-co-again", ["CO"], "Denver", "Out co", "no_match"),
  row("photo-id-again", ["ID"], "Boise", "Valid id", "no_match"),
  row("south-de-again", ["DE"], "Dover", "Made de", "no_match"),
  row("live-in-again", ["IN"], "Gary", "Come in", "no_match"),
  row("this-or-again", ["OR"], "Salem", "One or", "no_match"),
  row("dallas-tx-no-comma", dallas, "Dallas", "Dallas TX", "match"),
  row("dallas-tx-no-comma-whole-state", ["TX"], "El Paso", "Dallas TX", "match"),
  row("austin-mn-no-comma", ["ATX"], "Austin", "Austin MN", "no_match"),
  row("bare-dallas-stays-texas", ["Dallas"], "Dallas", "TX", "match"),
  row("bare-dallas-rejects-georgia", ["Dallas"], "Dallas", "GA", "no_match"),
  row("co-op-is-not-colorado", ["CO"], "Denver", "co-op", "no_match"),
  row("in-state-is-not-indiana", ["IN"], "Gary", "in-state", "no_match"),
  row("some-bar-dash-ok", ["OK"], "Tulsa", "Some bar - ok", "no_match"),
  row("dallas-spaced-dash-tx", dallas, "Dallas", "Dallas - TX", "match"),
  row("overland-park", ["Kansas City, MO"], "Overland Park", "KS", "match"),
  row("overland-park-kc", ["KC"], "Overland Park", "KS", "match"),
  row("seems-comma-ok", ["OK"], "Tulsa", "Seems, ok", "no_match"),
  row("seems-comma-ok-lower", ["OK"], "Tulsa", "seems, ok", "no_match"),
  row("bar-comma-ok", ["OK"], "Tulsa", "Bar, ok", "no_match"),
  row("seems-comma-me", ["ME"], "Portland", "Seems, me", "no_match"),
  row("bar-comma-in", ["IN"], "Gary", "Bar, in", "no_match"),
  row("stuff-comma-or", ["OR"], "Portland", "Stuff, or", "no_match"),
  row("hi-comma-la", ["LA"], "New Orleans", "Hi, la", "no_match"),
  row("tulsa-comma-ok", ["OK"], "Tulsa", "Tulsa, OK", "match"),
  row("tulsa-comma-ok-lower", ["OK"], "Tulsa", "Tulsa, ok", "match"),
  row("bangor-comma-me", ["ME"], "Bangor", "Bangor, me", "match"),
  row("bangor-comma-me-mixed", ["ME"], "Bangor", "Bangor, Me", "match"),
  row("bangor-comma-me-lower", ["ME"], "Bangor", "bangor, me", "match"),
  row("bangor-comma-me-other-city", ["ME"], "Portland", "Bangor, me", "no_match"),
  row("bangor-me-or-nh", ["ME"], "Bangor", "Bangor, ME, or NH", "no_match"),
  row("bangor-me-or-nh-space", ["ME"], "Bangor", "Bangor, ME or NH", "no_match"),
  row("bangor-me-dash-ok", ["ME"], "Bangor", "Bangor, me - ok", "no_match"),
  row("bangor-me-dash-ok-upper", ["ME"], "Bangor", "Bangor, ME - OK", "no_match"),
  row("tulsa-ok-dash-me", ["OK"], "Tulsa", "Tulsa, ok - me", "no_match"),
  row("winston-salem-comma-nc-lower", ["NC"], "Winston-Salem", "Winston-Salem, nc", "match"),
  row("kansas-city-comma-mo", ["MO"], "Kansas City", "Kansas City, MO", "match"),
  row("dallas-comma-tx", ["TX"], "El Paso", "Dallas, TX", "match")
];

/** Ids whose parsed status is not the locked expectation. Empty means the table passed. */
export function failingRegionFixtures(): string[] {
  const failures: string[] = [];
  for (const fixture of regionMatchFixtures) {
    const actual = regionMatch(fixture.band, { city: fixture.city, region: fixture.region }).status;
    if (actual !== fixture.expect) failures.push(`${fixture.id}:${actual}`);
  }
  return failures;
}
