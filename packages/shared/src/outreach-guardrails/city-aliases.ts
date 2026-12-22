const aliases = new Map([
  ["oklahoma city", ["okc"]], ["dallas", ["dfw", "big d"]], ["fort worth", ["dfw"]], ["denton", []]
]);

function normalize(text: string) {
  return " " + text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
}

export function mentions(text: string, name: string) {
  return Boolean(name.trim()) && normalize(text).includes(normalize(name));
}

/** Case sensitive whole phrase match, so a saved name like "Will" never matches the word "will". */
export function mentionsName(text: string, name: string) {
  const clean = name.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!clean) return false;
  const special = new Set([".", "*", "+", "?", "^", '$', "{", "}", "(", ")", "|", "[", "]", "\\"]);
  const escaped = [...clean].map(ch => special.has(ch) ? "\\" + ch : ch).join("").replace(/ /g, "\\s+");
  return new RegExp("(?<![\\p{L}\\p{N}])" + escaped + "(?![\\p{L}\\p{N}])", "u").test(text.normalize("NFKC"));
}

function cityNames(city: string) {
  const target = normalize(city).trim();
  if (!target) return [];
  const matches = [...aliases].filter(([name, short]) => name === target || short.includes(target));
  // An ambiguous market name (DFW) must not resolve to the first listed city.
  return matches.length === 1 ? [matches[0]![0], ...matches[0]![1]] : [target];
}

export function namesCity(text: string, city: string) {
  return cityNames(city).some(name => mentions(text, name));
}

/** A destination must follow the travel or performance verb, not just occur somewhere in a paragraph. */
export function startsWithCity(text: string, city: string) {
  const value = normalize(text);
  return cityNames(city).some(name => value.startsWith(normalize(name)));
}

/** Expand a known shorthand only when it maps to one city. Keep the user's spelling for other cities. */
export function pitchCity(value: string) {
  const key = value.toLowerCase();
  const matches = [...aliases].filter(([, short]) => short.includes(key));
  if (!matches.length) return value;
  return matches.length === 1 ? matches[0]![0].replace(/\b[a-z]/g, c => c.toUpperCase()) : "";
}
