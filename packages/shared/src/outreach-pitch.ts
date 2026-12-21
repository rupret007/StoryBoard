import { replaceProseDashes } from "./band-voice";
import type { OutreachProfile, OutreachTarget } from "./outreach-intelligence";

export function enforceOutreachWritingRules(text: string, rules?: { noEmDashes?: boolean } | null) {
  const punctuation = rules?.noEmDashes === false ? /[ \t]*[\u2013\u2014][ \t]*/g : /[ \t]*(?:[\u2013\u2014]|-{2,})[ \t]*/g;
  return replaceProseDashes(text, punctuation, ", ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\r?\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function generateTailoredPitch(
  target: OutreachTarget,
  profile: OutreachProfile,
  options: { window?: string } = {}
) {
  const {
    bandName,
    setLengthMinutes,
    changeoverMinutes,
    showSwapMarket,
    outreachWritingRules: rules
  } = profile;
  const city = target.city || "your area";
  const window = options.window || target.window;
  const genre = profile.genres?.slice(0, 2).join(" and ");
  const intro = `We're ${bandName}${profile.homeCity ? " from " + profile.homeCity : ""}.${genre ? " We play " + genre + "." : ""}`;
  const set = setLengthMinutes ? `We can play a ${setLengthMinutes} minute set.` : "";
  const promo = profile.activePromoUrl || profile.liveVideoUrl || profile.pressKitUrl;
  const linkLabel = profile.activePromoUrl
    ? profile.activePromoTitle || "Listen here"
    : profile.liveVideoUrl ? "Live video" : "Press kit";
  const link = promo ? `${linkLabel}: ${promo}` : "";
  let subject: string;
  let ask: string;
  switch (target.kind) {
    case "promoter":
      subject = [city, window, bandName, genre].filter(Boolean).join(" | ");
      ask = `Do you have a spot for us at ${window ? "a show" : "an upcoming show"} in ${city}?`;
      break;
    case "venue":
      subject = [`${bandName} opening at ${target.name}`, window].filter(Boolean).join(" | ");
      ask = `Could we open for a similar act at ${target.name}?`;
      if (changeoverMinutes != null) {
        ask += ` We can change over in ${changeoverMinutes} ${changeoverMinutes === 1 ? "minute" : "minutes"}.`;
      }
      break;
    case "band": {
      const home = showSwapMarket || profile.homeCity;
      subject = home ? `Show swap with ${bandName} in ${home}` : `Sharing a show with ${bandName}`;
      ask = `Would you like to play a show together in ${city}?`;
      if (home) ask += ` Would you be up for a show swap in ${home} too?`;
      break;
    }
  }
  const body = [
    (target.kind === "band" ? "Hey " : "Hi ") + target.name + ",",
    intro,
    [ask, window && `We're looking at ${window}.`, target.kind !== "band" && set].filter(Boolean).join(" "),
    rules?.concise === false && profile.bookingPitch,
    link,
    (rules?.plainEnglish === false ? "Thanks for considering us!" : "Thanks!") + "\n" + bandName
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    subject: enforceOutreachWritingRules(subject.replace(/\s+/g, " ")),
    body: enforceOutreachWritingRules(body)
  };
}
