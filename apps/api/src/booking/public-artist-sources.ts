// Public artist references only. No workspace, contact, relationship or ranking data.
// A name and city match is a lead to check, never an identity assertion or a fact for a pitch.
type ArtistSource = {
  name: string; city: string; style: string; url: string; checked: string;
};

const sources: readonly ArtistSource[] = [
  { name: "Tar Creek", city: "Oklahoma City", style: "Metallic hardcore",
    url: "https://tarcreekok.bandcamp.com/", checked: "2026-12-21" },
  { name: "terrible thieves", city: "Oklahoma City", style: "Alternative emo rock",
    url: "https://terriblethieves.bandcamp.com/music", checked: "2026-12-21" },
  { name: "stepmom", city: "Oklahoma City", style: "Art punk",
    url: "https://stepmomband.com/about", checked: "2026-12-21" }
];

const key = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

export function possibleArtistSource(name: string, city: string | null, now: Date) {
  if (!city) return null;
  const matches = sources.filter(row => key(row.name) === key(name) && key(row.city) === key(city));
  const source = matches.length === 1 ? matches[0] : null;
  if (!source) return null;
  const age = now.getTime() - Date.parse(source.checked);
  if (!(age >= 0 && age < 90 * 86400000)) return null;
  return { url: source.url, checked: source.checked, style: source.style };
}
