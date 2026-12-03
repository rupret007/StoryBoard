import { formatBookingOpenDate } from "@storyboard/shared";
import type { ArtistBookingProfile } from "../generated/prisma/client";

const factList = new Intl.ListFormat("en-US");

export function pitchFacts(profile: ArtistBookingProfile | null, dates: readonly string[] = []) {
  const genres = profile?.genres.join(" / ");
  const home = [profile?.homeCity, profile?.homeRegion].filter(Boolean).join(", ");
  const draw = profile?.typicalDraw;
  const facts = [
    genres && `play ${genres}`,
    home && `are based in ${home}`,
    draw != null && `typically draw around ${draw} people`
  ].filter((fact): fact is string => Boolean(fact));
  return {
    openDates: dates.length ? `Open dates we can offer: ${dates.map(formatBookingOpenDate).join("; ")}.` : "",
    bandFacts: facts.length ? `We ${factList.format(facts)}.` : "",
    liveVideoUrl: profile?.liveVideoUrl ?? ""
  };
}
