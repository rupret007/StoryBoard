import { RedisFixedWindowRateLimiter } from "../common/fixed-window-rate-limiter";
import { AnalyticsService, type AnalyticsActor } from "../observability/analytics.service";
import { captureApiError } from "../observability/sentry";
import { BadRequestException, HttpException, Injectable } from "@nestjs/common";
import { festivalPlaceKey, festivalRegionKey, festivalLink, festivalPoint, festivalResults, type FestivalPoint, type FestivalSource, type FestivalSearchResult } from "@storyboard/shared";
import { z } from "zod";
import { AdapterRegistryResolver } from "../integrations/adapter-registry.resolver";
import type { RealTicketmasterAdapter } from "../integrations/adapters/ticketmaster/real-ticketmaster.adapter";
import { readGrant } from "../plan/entitlements";
import { PrismaService } from "../prisma/prisma.service";

const fields = z.object({
  originalsOnly:z.boolean().catch(false), submitted:z.boolean().catch(false), closed:z.boolean().catch(false),
  year:z.int().min(1900).max(2200).nullable().catch(null),
  formYear:z.int().min(1900).max(2200).nullable().catch(null),
  deadline:z.iso.date().nullable().catch(null), checkedAt:z.iso.date().nullable().catch(null)
});
type Search = {radius:number; consent:boolean; confirmedVenueId?:string | undefined};
const same = (a:string|null,b:string|null) => a?.trim().toLowerCase() === b?.trim().toLowerCase();

export class FestivalSearchLimit extends RedisFixedWindowRateLimiter {
  constructor() {
    super("festival-research", {limit:20,windowMs:60_000,maxKeys:10_000});
  }
}

@Injectable()
export class FestivalDiscoveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: AdapterRegistryResolver,
    private readonly rates: FestivalSearchLimit,
    private readonly analytics: AnalyticsService
  ) {}

  async search(artistId:string, actor:AnalyticsActor, input:Search) {
    if (!await this.rates.allow(artistId + ":" + actor.id)) {
      throw new HttpException("Please wait a minute before searching again.",429);
    }
    const record = (outcome?:"nearby"|"unknown"|"empty"|"failed") => {
      try {
        if (outcome) this.analytics.captureFor({id:actor.id,devBypass:actor.devBypass},artistId,"festival_search_outcome",{outcome});
        else this.analytics.captureFor({id:actor.id,devBypass:actor.devBypass},artistId,"festival_search_started",{});
      } catch {
        // Product analytics cannot change search results or access.
      }
    };
    record();
    try {
      const result = await this.lookup(artistId,input);
      record(result.nearby.length ? "nearby" : result.unknown.length ? "unknown" : "empty");
      return result;
    } catch (error) {
      record("failed");
      if (!(error instanceof HttpException) || error.getStatus() >= 500) {
        captureApiError(new Error("Festival research unavailable"),{kind:"request",method:"POST",route:"festival-discovery",artistId});
      }
      throw error;
    }
  }

  // One page per band per minute per process, including failed requests.
  private readonly pages = new Map<string,{key:string; until:number; rows?:FestivalSource[]}>();

  private async listings(artistId:string, center:FestivalPoint, radius:number, venueId:string) {
    // A provider key and a Pro plan alone do not establish commercial usage rights.
    if (process.env.TICKETMASTER_FESTIVAL_LICENSED !== "true") throw new Error("Provider unavailable");
    const grant = await readGrant(this.prisma.client,artistId);
    if (grant.tier !== "PRO" || grant.row?.integrationsPaused || grant.billingStatus === "past_due")
      throw new Error("Provider unavailable");
    const key = JSON.stringify(["ticketmaster",venueId,center,radius,grant.tier]);
    const now = Date.now();
    for (const [id,page] of this.pages) if (page.until <= now) this.pages.delete(id);
    const previous = this.pages.get(artistId);
    if (previous?.key === key && previous.rows) return previous.rows;
    if (previous || this.pages.size >= 1000) throw new Error("Search limit");
    const entry = {key,until:now+60_000};
    this.pages.set(artistId,entry);
    const {ticketmaster} = await this.registry.resolveForArtist(artistId);
    const adapter = ticketmaster as Partial<RealTicketmasterAdapter>;
    if (adapter.mode !== "real" || !adapter.searchFestivals) throw new Error("No provider");
    const rows = await adapter.searchFestivals(center,radius);
    this.pages.set(artistId,{...entry,rows});
    return rows;
  }

  private async lookup(artistId:string,{radius,consent,confirmedVenueId}:Search):Promise<FestivalSearchResult> {
    const db = this.prisma.client;
    const where = {artistId};
    const [booking,operating,places,prospects] = await Promise.all([
      db.artistBookingProfile.findUnique({where,select:{homeCity:true,homeRegion:true,homeCountry:true}}),
      db.artistOperatingProfile.findUnique({where,select:{homeCity:true,homeRegion:true,homeCountry:true,bandMode:true}}),
      db.venue.findMany({where:{artistId,lat:{not:null},lng:{not:null}},orderBy:{id:"asc"},take:101,
        select:{id:true,artistId:true,name:true,city:true,region:true,country:true,lat:true,lng:true}}),
      db.bookingProspect.findMany({where:{artistId,kind:"festival"},orderBy:[{updatedAt:"desc"},{id:"asc"}],take:201,
        select:{artistId:true,name:true,city:true,region:true,websiteUrl:true,sourceMetadata:true,sourceSystem:true,
          venue:{select:{artistId:true,lat:true,lng:true,name:true,city:true,region:true}}}})
    ]);
    const home = booking?.homeCity ? booking : operating;
    const mapped = places.slice(0,100).filter(v=>v.artistId === artistId && festivalPoint(v.lat,v.lng));
    const homeVenues = mapped.filter(v=>
      home?.homeCity && festivalPlaceKey(v.city) === festivalPlaceKey(home.homeCity) && (!home.homeRegion || festivalRegionKey(v.region) === festivalRegionKey(home.homeRegion))
        && (!home.homeCountry || same(v.country,home.homeCountry)));
    const markets = new Set(homeVenues.map(v=>JSON.stringify([festivalRegionKey(v.region),v.country?.trim().toLowerCase()])));
    const anchor = confirmedVenueId ? mapped.find(v=>v.id === confirmedVenueId)
      : markets.size === 1 ? homeVenues[0] : undefined;
    if (confirmedVenueId && !anchor) throw new BadRequestException("Confirm a mapped venue for this band.");
    const center = anchor ? festivalPoint(anchor.lat,anchor.lng) : null;
    const today = new Date().toISOString().slice(0,10);
    const rows:FestivalSource[] = prospects.slice(0,200).filter(p=>p.artistId === artistId &&
      (p.sourceSystem?.toLowerCase() !== "ticketmaster" || /\bfest(?:ival)?\b/i.test(p.name))).map(p=>{
      const venue = p.venue?.artistId === artistId && festivalPlaceKey(p.city) === festivalPlaceKey(p.venue.city)
        && festivalRegionKey(p.region) === festivalRegionKey(p.venue.region) ? p.venue : null;
      const raw = p.sourceMetadata;
      const meta = fields.parse(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {});
      const url = festivalLink(p.websiteUrl);
      const ticket = p.sourceSystem?.toLowerCase() === "ticketmaster"
        || Boolean(url && /(^|\.)ticketmaster\.com$/.test(new URL(url).hostname));
      return {
        name:p.name,city:p.city,region:p.region,point:festivalPoint(venue?.lat,venue?.lng),
        source:[ticket ? "Saved ticket listing" : "Band record",venue?.name].filter(Boolean).join(" · "),
        url,checked:meta.checkedAt && meta.checkedAt <= today ? meta.checkedAt : null,
        submitted:meta.submitted,originalsOnly:!ticket && meta.originalsOnly,
        closed:meta.closed || Boolean(meta.deadline && meta.deadline < today),
        ...(meta.deadline && {deadline:meta.deadline}),...(meta.year && {year:meta.year}),...(meta.formYear && {formYear:meta.formYear})
      };
    });
    const notices:string[] = [];
    if (!center) notices.push("No unambiguous mapped home venue. Confirm another starting point or check the band profile.");
    if (places.length > 100 || prospects.length > 200) notices.push("Showing up to 100 mapped venues and 200 saved festivals.");
    if (consent && center && anchor) {
      try {
        rows.push(...await this.listings(artistId,center,radius,anchor.id));
        notices.push("One Ticketmaster page checked. Listings do not establish eligibility.");
      } catch {
        notices.push("Ticketmaster unavailable or limited by plan. Showing saved festivals only.");
      }
    } else notices.push("Saved festivals only.");
    const results = festivalResults(rows,center,radius,operating?.bandMode ?? null);
    return {...results,radius,homeCity:home?.homeCity ?? null,homeRegion:home?.homeRegion ?? null,origin:anchor ? [anchor.name,anchor.city,anchor.region].filter(Boolean).join(", ") : home?.homeCity ?? "Home not set",
      venues:mapped.map(v=>({id:v.id,label:[v.name,v.city,v.region].filter(Boolean).join(", ")})),
      partial:true,notice:notices.join(" ")};
  }
}
