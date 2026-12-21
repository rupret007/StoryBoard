import { lookup } from "node:dns";
import { get } from "node:https";
import { BlockList } from "node:net";
import { z } from "zod";
import { festivalLink, festivalPoint, type FestivalPoint, type FestivalSource } from "@storyboard/shared";
import type {
  TicketmasterAdapter,
  TicketmasterEventHit,
  TicketmasterMarketSearch,
  TicketmasterMarketSignals,
  TicketmasterVenueHit
} from "../adapter.types";

const BASE = "https://app.ticketmaster.com/discovery/v2";

export class RealTicketmasterAdapter implements TicketmasterAdapter {
  readonly id = "ticketmaster" as const;
  readonly mode = "real" as const;

  constructor(private readonly apiKey: string) {}
  async searchFestivals(center: FestivalPoint, radius: number): Promise<FestivalSource[]> {
    const url = new URL(`${BASE}/events.json`);
    url.search = new URLSearchParams({
      apikey: this.apiKey, geoPoint: festivalGeohash(center), radius: String(radius),
      unit: "miles", keyword: "festival", classificationName: "Music", page: "0", size: "20"
    }).toString();
    const payload = await festivalPage(url);
    return festivalListings(payload);
  }


  async discoverVenues(query: string): Promise<{ name: string; city: string }[]> {
    const hits = await this.searchVenues(query, { size: 5 });
    return hits.map((v) => ({ name: v.name, city: v.city }));
  }

  async searchVenues(
    keyword: string,
    opts?: { size?: number }
  ): Promise<TicketmasterVenueHit[]> {
    const size = opts?.size ?? 8;
    const url = new URL(`${BASE}/venues.json`);
    url.searchParams.set("keyword", keyword);
    url.searchParams.set("apikey", this.apiKey);
    url.searchParams.set("size", String(size));
    const res = await fetch(url.toString());
    if (!res.ok) throw new Error(`Ticketmaster venue search failed (${res.status})`);
    const data = (await res.json()) as {
      _embedded?: { venues?: Record<string, unknown>[] };
    };
    const venues = data._embedded?.venues ?? [];
    return venues.map((v, i) => this.normalizeVenue(v, i));
  }

  private normalizeVenue(
    v: Record<string, unknown>,
    i: number
  ): TicketmasterVenueHit {
    const name = typeof v["name"] === "string" ? v["name"] : "Venue";
    const cityObj = v["city"] as Record<string, unknown> | undefined;
    const stateObj = v["state"] as Record<string, unknown> | undefined;
    const countryObj = v["country"] as Record<string, unknown> | undefined;
    const city =
      cityObj && typeof cityObj["name"] === "string" ? cityObj["name"] : "";
    const state =
      stateObj && typeof stateObj["stateCode"] === "string"
        ? stateObj["stateCode"]
        : undefined;
    const country =
      countryObj && typeof countryObj["countryCode"] === "string"
        ? countryObj["countryCode"]
        : undefined;
    const capacity =
      typeof v["capacity"] === "number" && Number.isFinite(v["capacity"])
        ? v["capacity"]
        : undefined;
    const id =
      typeof v["id"] === "string" ? v["id"] : `tm-venue-${i}-${name}`;
    const url =
      typeof v["url"] === "string" ? v["url"] : undefined;
    const hit: TicketmasterVenueHit = { id, name, city };
    if (state !== undefined) {
      hit.state = state;
    }
    if (country !== undefined) hit.country = country;
    if (capacity !== undefined) hit.capacity = capacity;
    if (url !== undefined) {
      hit.url = url;
    }
    return hit;
  }

  async searchEvents(
    keywordOrCity: string,
    opts?: { size?: number }
  ): Promise<TicketmasterEventHit[]> {
    const size = opts?.size ?? 8;
    const url = new URL(`${BASE}/events.json`);
    url.searchParams.set("keyword", keywordOrCity);
    url.searchParams.set("apikey", this.apiKey);
    url.searchParams.set("size", String(size));
    const res = await fetch(url.toString());
    if (!res.ok) throw new Error(`Ticketmaster event search failed (${res.status})`);
    const data = (await res.json()) as {
      _embedded?: { events?: Record<string, unknown>[] };
    };
    const events = data._embedded?.events ?? [];
    return events.map((e, i) => this.normalizeEvent(e, i));
  }

  private normalizeEvent(
    e: Record<string, unknown>,
    i: number
  ): TicketmasterEventHit {
    const name = typeof e["name"] === "string" ? e["name"] : "Event";
    const id = typeof e["id"] === "string" ? e["id"] : `tm-ev-${i}`;
    const dates = e["dates"] as Record<string, unknown> | undefined;
    const start = dates?.["start"] as Record<string, unknown> | undefined;
    const startAt =
      start && typeof start["dateTime"] === "string"
        ? start["dateTime"]
        : start && typeof start["localDate"] === "string"
          ? `${start["localDate"]}T12:00:00Z`
          : new Date().toISOString();
    const emb = e["_embedded"] as
      | Record<string, unknown>
      | undefined;
    const venues = emb?.["venues"] as Record<string, unknown>[] | undefined;
    const v0 = venues?.[0];
    const venueName =
      v0 && typeof v0["name"] === "string" ? v0["name"] : "Venue TBA";
    const cityObj = v0?.["city"] as Record<string, unknown> | undefined;
    const stateObj = v0?.["state"] as Record<string, unknown> | undefined;
    const countryObj = v0?.["country"] as Record<string, unknown> | undefined;
    const city =
      cityObj && typeof cityObj["name"] === "string"
        ? cityObj["name"]
        : undefined;
    const url = typeof e["url"] === "string" ? e["url"] : undefined;
    const state =
      stateObj && typeof stateObj["stateCode"] === "string"
        ? stateObj["stateCode"]
        : undefined;
    const country =
      countryObj && typeof countryObj["countryCode"] === "string"
        ? countryObj["countryCode"]
        : undefined;
    const hit: TicketmasterEventHit = {
      id,
      name,
      startAt,
      venueName
    };
    if (city !== undefined) {
      hit.city = city;
    }
    if (state !== undefined) hit.state = state;
    if (country !== undefined) hit.country = country;
    if (url !== undefined) {
      hit.url = url;
    }
    return hit;
  }

  async searchMarket(input: TicketmasterMarketSearch): Promise<TicketmasterMarketSignals> {
    const size = Math.max(1, Math.min(input.size ?? 12, 20));
    const [venueResponse, eventResponse] = await Promise.all([
      this.fetchDiscovery("venues", input, size),
      this.fetchDiscovery("events", input, size)
    ]);
    return {
      venues: (venueResponse._embedded?.venues ?? []).map((venue, index) =>
        this.normalizeVenue(venue, index)
      ),
      events: (eventResponse._embedded?.events ?? []).map((event, index) =>
        this.normalizeEvent(event, index)
      )
    };
  }

  private async fetchDiscovery(
    resource: "venues" | "events",
    input: TicketmasterMarketSearch,
    size: number
  ): Promise<{ _embedded?: { venues?: Record<string, unknown>[]; events?: Record<string, unknown>[] } }> {
    const url = new URL(`${BASE}/${resource}.json`);
    url.searchParams.set("apikey", this.apiKey);
    url.searchParams.set("city", input.city);
    url.searchParams.set("size", String(size));
    if (input.keyword) url.searchParams.set("keyword", input.keyword);
    if (input.country) url.searchParams.set("countryCode", input.country);
    if (input.region && input.country?.toUpperCase() === "US") {
      url.searchParams.set("stateCode", input.region);
    }
    const response = await fetch(url.toString());
    if (!response.ok) {
      throw new Error(`Ticketmaster market search failed (${response.status})`);
    }
    return response.json() as Promise<{
      _embedded?: { venues?: Record<string, unknown>[]; events?: Record<string, unknown>[] };
    }>;
  }
}

function festivalGeohash({lat,lng}: FestivalPoint) {
  const ranges = [{low:-180,high:180},{low:-90,high:90}];
  let hash = "", bits = 0;
  for (let i=0; i<45; i++) {
    const range = ranges[i%2]!;
    const middle = (range.low + range.high)/2;
    const upper = (i%2 ? lat : lng) >= middle;
    range[upper ? "low" : "high"] = middle;
    bits = bits*2 + Number(upper);
    if (i%5 === 4) {
      hash += "0123456789bcdefghjkmnpqrstuvwxyz"[bits];
      bits = 0;
    }
  }
  return hash;
}

const blocked = new BlockList();
for (const cidr of ["0.0.0.0/8","10.0.0.0/8","100.64.0.0/10","127.0.0.0/8","169.254.0.0/16",
  "172.16.0.0/12","192.0.0.0/24","192.0.2.0/24","192.88.99.0/24","192.168.0.0/16",
  "198.18.0.0/15","198.51.100.0/24","203.0.113.0/24","224.0.0.0/3"]) {
  const [ip,bits] = cidr.split("/");
  blocked.addSubnet(ip!,Number(bits));
}

// Fixed provider only. Pin the checked IPv4 address at socket creation, keep TLS
// hostname verification, refuse every redirect and never include the key in errors.
function festivalPage(url: URL): Promise<unknown> {
  return new Promise((resolve,reject)=>{
    const fail = () => reject(new Error("Festival listings unavailable"));
    const req = get(url,{
      family:4, agent:false, signal:AbortSignal.timeout(3500),
      lookup(host,_options,callback) {
        lookup(host,{family:4,all:true},(error,addresses)=>{
          if (error || !addresses.length || addresses.some(a=>blocked.check(a.address))) {
            callback(new Error("Address denied"),"",4);
          } else callback(null,addresses[0]!.address,4);
        });
      }
    },response=>{
      response.on("error",fail);
      if (response.statusCode !== 200) { response.destroy(); fail(); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data",(chunk: Buffer)=>{
        size += chunk.length;
        if (size > 512_000) { response.destroy(); fail(); return; }
        chunks.push(chunk);
      });
      response.on("end",()=>{
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
        catch { fail(); }
      });
    });
    req.on("error",fail);
  });
}

const eventSchema = z.object({
  id:z.string().trim().min(1), name:z.string().trim().max(240).regex(/\bfest(?:ival)?\b/i),
  url:z.string(), _embedded:z.object({venues:z.array(z.object({
    city:z.object({name:z.string().trim().min(1)}),
    state:z.object({stateCode:z.string()}).optional(),
    location:z.object({latitude:z.string(),longitude:z.string()}).nullish().catch(null)
  }))})
});

export function festivalListings(payload: unknown): FestivalSource[] {
  const page = z.object({_embedded:z.object({events:z.array(z.unknown())}).optional()}).parse(payload);
  const checked = new Date().toISOString().slice(0,10);
  const coordinate = (value?:string) => value && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : null;
  return (page._embedded?.events ?? []).slice(0,20).flatMap(item=>{
    const parsed = eventSchema.safeParse(item);
    if (!parsed.success) return [];
    const event = parsed.data;
    const venue = event._embedded.venues[0];
    const url = festivalLink(event.url);
    if (!venue || !url || !/(^|\.)ticketmaster\.com$/.test(new URL(url).hostname)) return [];
    const point = event._embedded.venues.length === 1
      ? festivalPoint(coordinate(venue.location?.latitude),coordinate(venue.location?.longitude)) : null;
    return [{name:event.name,city:venue.city.name,region:venue.state?.stateCode ?? null,
      point,url,checked,source:"Ticketmaster event listing only"}];
  });
}
