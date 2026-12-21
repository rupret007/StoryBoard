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

export function namesCity(text: string, city: string) {
  return [city, ...aliases.get(city.toLowerCase()) ?? []].some(name => mentions(text, name));
}
