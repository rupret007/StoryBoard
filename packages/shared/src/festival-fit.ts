import { normalizePlace, normalizeUsState } from "./region-match";
import { safeExternalUrl } from "./provenance";
import { straightLineMiles } from "./trip-routing";

export type FestivalPoint = { lat: number; lng: number };
export type FestivalSource = {
  name: string; city: string; region?: string | null; source: string;
  point: FestivalPoint | null; url: string | null; checked: string | null;
  originalsOnly?: boolean; submitted?: boolean; closed?: boolean;
  year?: number; formYear?: number; deadline?: string;
};

export function festivalPoint(lat: unknown, lng: unknown): FestivalPoint | null {
  return typeof lat === "number" && Math.abs(lat) <= 90 &&
    typeof lng === "number" && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

// Display links only. Parsing a hostname never authorizes an outbound request.
export function festivalLink(raw?: string | null) {
  const href = safeExternalUrl(raw);
  if (!href) return null;
  const url = new URL(href);
  if (url.protocol !== "https:" || url.port || !/\.[a-z]{2,}$/i.test(url.hostname)
    || /\.(local|internal|lan|home|arpa|onion)$/i.test(url.hostname)) return null;
  return href;
}

const normalize = (text: string) => text.toLowerCase().replace(/\bfestival\b/g,"fest").replace(/[^\p{L}\p{N}]/gu,"");

// The US place helper strips non-ASCII letters. Preserve international names.
export function festivalPlaceKey(value?:string | null) {
  const text = (value ?? "").normalize("NFKC").trim().toLowerCase();
  return /\P{ASCII}/u.test(text) ? text : normalizePlace(text);
}
export function festivalRegionKey(value?:string | null) {
  return normalizeUsState(value) ?? festivalPlaceKey(value);
}

export function festivalResults(rows: FestivalSource[], center: FestivalPoint | null, radius: number,
  mode: "cover_event" | "original" | "hybrid" | null) {
  const groups = new Map<string, FestivalSource[]>();
  for (const row of rows) {
    if (!row.name.trim() || !row.source.trim()) continue;
    const key = JSON.stringify([normalize(row.name),festivalPlaceKey(row.city),festivalRegionKey(row.region)]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key,group);
  }
  const results = Array.from(groups.values(), sources => {
    const {name,city,region} = sources[0]!;
    const points = sources.flatMap(s => s.point && festivalPoint(s.point.lat,s.point.lng) ? [s.point] : []);
    const point = points[0];
    const conflict = point && points.some(p => p.lat !== point.lat || p.lng !== point.lng);
    const miles = center && point && !conflict ? straightLineMiles(center,point) : null;
    const years = new Set(sources.flatMap(s => [s.year,s.formYear]).filter(Boolean));
    const status = [
      sources.some(s=>s.submitted) && "Previously submitted per band records. No repeat pitch.",
      sources.some(s=>s.closed) && "Call closed.",
      years.size > 1 && "Years disagree. Verify the form.",
      conflict && "Locations disagree. Verify the venue.",
      "Performer page unverified."
    ].filter(Boolean).join(" ");
    const fit = !sources.some(s=>s.originalsOnly) ? "Music requirements unknown."
      : "Originals only. " + (mode === "cover_event" ? "Cover act mismatch."
        : mode === "original" ? "Musical match only." : mode === "hybrid" ? "Hybrid needs an original set." : "Check band format.");
    return {name,city,region,miles,status,fit,sources};
  });
  return {
    nearby: results.filter(r=>r.miles !== null && r.miles <= radius + 1e-10).sort((a,b)=>a.miles! - b.miles!),
    unknown: results.filter(r=>r.miles === null)
  };
}

export type FestivalSearchResult = ReturnType<typeof festivalResults> & {
  radius: number; homeCity:string | null; homeRegion:string | null; origin: string; partial: boolean; notice: string;
  venues: {id:string; label:string}[];
};
