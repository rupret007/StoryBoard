import { isKnownMarketName, normalizeUsState, US_STATES } from "./region-match";

/**
 * Reads a pasted bio and show list into facts a person can check. Pure text work:
 * it never opens a web address, and a fact the text does not give stays null with
 * a plain reason. Every non-empty line ends up in a fact, a heading or `unused`.
 */

export const PASTE_MAX_CHARS = 20_000;
export const PASTE_MAX_SHOWS = 100;
export const PASTE_MAX_PEOPLE = 20;

export const PASTE_MORE_DATES = "This line has another date too. Check it.";
export const PASTE_CHECK_PERSON = "We do not know this instrument, or your list gives none. Is this a person? Check it.";
export const PASTE_WHICH_PLACE = "We could not tell which place this date belongs to. Check it.";

export type PastedFactKey =
  | "bookingPitch" | "homeCity" | "homeRegion" | "genres" | "typicalDraw"
  | "setLengthMinutes" | "targetCapacity" | "pressKitUrl" | "liveVideoUrl";
export type PastedFact = { key: PastedFactKey; value: string; source: string; flag: string | null };
export type PastedPerson = { name: string; instruments: string[]; source: string; flag: string | null };
export type PastedVenue = { name: string; city: string | null; region: string | null; source: string; flag: string | null };
export type PastedMonthDay = { month: number; day: number; weekday: number | null };
export type PastedShow = {
  /** Null when the list names no event. The venue name is used instead. */
  title: string | null;
  /** YYYY-MM-DD, or null when the list does not give one full date. */
  day: string | null;
  /** Set when only the year is missing. */
  monthDay: PastedMonthDay | null;
  /** HH:mm, or null when the list gives no start time. */
  time: string | null;
  /** Position in `venues`. */
  venue: number | null;
  /** Town given without a venue. */
  city: string | null;
  notes: string;
  source: string;
  /** What to check, by the field it is about. */
  flags: { date: string | null; time: string | null; venue: string | null };
  /** Why this show starts left out. The person can still add it. */
  leftOut: string | null;
};
export type PastedUnused = { line: string; reason: string };
export type PastedSetup = {
  facts: PastedFact[];
  people: PastedPerson[];
  venues: PastedVenue[];
  shows: PastedShow[];
  unused: PastedUnused[];
  headings: string[];
};

export const PASTE_REASONS = {
  unclear: "We could not tell what this is.",
  web: "Web address. We did not open it.",
  contact: "Contact details are not saved from a paste.",
  social: "Social accounts are not saved from a paste.",
  name: "Your band already has a name.",
  button: "Looks like a button or link label.",
  repeat: "We already found this fact in your text.",
  tooMany: `Only ${PASTE_MAX_SHOWS} shows fit at once. Save these, then paste the rest.`,
  tooManyPeople: `Only ${PASTE_MAX_PEOPLE} people fit at once.`
} as const;

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const WEEKDAY = "(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)";
const MONTH_KEYS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ORDINAL = "(?:st|nd|rd|th)?";
const YEAR = "((?:19|20)\\d\\d|['’]\\d\\d)";
const DASH = "[-\\u2010-\\u2015]";
const LEAD_DAY = `(?:(${WEEKDAY})\\b\\.?,?\\s*(?:the\\s+)?)?`;

const VENUE_WORD = /\b(?:hall|club|bar|pub|tavern|room|theat(?:er|re)|lounge|brewery|brewing|brewpub|taproom|tap house|taphouse|saloon|caf[eé]|coffee ?house|coffee|ballroom|arena|amphitheat(?:er|re)|stage|garage|warehouse|grill|cantina|winery|vineyard|distillery|records|festival|fest|fair|fairgrounds|church|center|centre|casino|hotel|inn|house|cellar|basement|den|park|pavilion|auditorium|barn|gallery|bookstore|bookshop|library|market|patio|plaza|kitchen|dive|roadhouse|social|underground|pizza|pizzeria|lanes|speakeasy|studio|depot|venue)\b/i;
/** Second halves of town names that also follow a venue word: "Park City", "College Station". */
const TOWN_TAIL = /^(?:city|springs?|station|harbor|hills?|falls|grove|beach|island|heights|ridge|creek|valley|lake|point|village|township)$/i;
const TOWNS = new Set(("albuquerque,amarillo,ann arbor,arlington,asheville,athens,atlanta,baltimore,baton rouge,birmingham,boise,boston,boulder,brooklyn,buffalo,charleston,charlotte,chattanooga,chicago,cincinnati,cleveland,colorado springs,columbia,columbus,corpus christi,denton,denver,des moines,detroit,el paso,eugene,fayetteville,fort collins,fresno,grand rapids,honolulu,houston,indianapolis,iowa city,jackson,jacksonville,knoxville,lafayette,las vegas,lawrence,lexington,lincoln,little rock,long beach,los angeles,louisville,lubbock,madison,memphis,mesa,miami,milwaukee,minneapolis,mobile,nashville,new orleans,norfolk,oakland,omaha,orlando,pensacola,phoenix,pittsburgh,plano,portland,providence,raleigh,reno,richmond,riverside,rochester,sacramento,san antonio,san diego,san francisco,san jose,santa fe,savannah,seattle,shreveport,sioux falls,spokane,springfield,st paul,stillwater,syracuse,tallahassee,tampa,tempe,toledo,topeka,tucson,waco,wichita,wilmington").split(","));
const PROVINCES = new Set(["ON", "QC", "BC", "AB", "MB", "SK", "NS", "NB", "NL", "PE"]);
const COUNTRIES = /^(?:canada|mexico|uk|u\.k\.|united kingdom|england|scotland|wales|ireland|northern ireland|france|germany|spain|italy|netherlands|belgium|australia|new zealand|japan)$/i;

const GENRES = ["singer-songwriter", "alternative rock", "alternative country", "classic rock", "southern rock", "country rock", "indie rock", "indie folk", "indie pop", "folk rock", "garage rock", "psychedelic rock", "progressive rock", "post-punk", "post-rock", "pop punk", "pop rock", "punk rock", "hard rock", "blues rock", "soft rock", "yacht rock", "surf rock", "math rock", "red dirt", "honky tonk", "western swing", "power pop", "dream pop", "synth-pop", "synthpop", "heavy metal", "death metal", "black metal", "doom metal", "metalcore", "hip-hop", "hip hop", "r&b", "americana", "bluegrass", "alt-country", "alt-rock", "shoegaze", "electronic", "hardcore", "reggae", "country", "grunge", "gospel", "techno", "mariachi", "tejano", "cumbia", "latin", "blues", "house", "metal", "disco", "indie", "rock", "folk", "jazz", "soul", "funk", "punk", "emo", "ska", "rap", "pop"];
const INSTRUMENT = /\b(?:vocals?|vox|voice|sing(?:er|s|ing)|guitar(?:s|ist)?|bass(?:ist)?|drum(?:s|mer)?|percussion(?:ist)?|keys|keyboards?(?:ist)?|piano|pianist|organ|synths?|sax(?:ophone|ophonist)?|trumpet(?:er)?|trombone|horns?|fiddle|violin(?:ist)?|viola|cello|cellist|banjo|mandolin|harmonica|accordion|pedal steel|lap steel|steel|ukulele|flute|clarinet|dj|turntables|harmon(?:y|ies)|lead|rhythm|backing|electronics|samples)\b/i;

type Section = "none" | "bio" | "shows" | "people" | "booking" | "other";
type LabelKind =
  | "genres" | "home" | "people" | "draw" | "set" | "capacity" | "press" | "video" | "site" | "contact"
  | "social" | "bio" | "name" | "date" | "venue" | "location" | "city" | "time" | "doors" | "extra" | "event" | "shows";
const LABELS: Readonly<Record<string, LabelKind>> = Object.fromEntries((
  [
    ["genres", "genre,genres,style,styles,musical style,music style,sound"],
    ["home", "hometown,home town,home base,home city,home,based in,based,from,we are from,we're from"],
    ["people", "members,band members,the band,lineup,line-up,line up,personnel,players,musicians,who we are"],
    ["draw", "draw,typical draw,average draw,local draw,usual draw,crowd,crowd size"],
    ["set", "set length,set,sets,length of set,typical set"],
    ["capacity", "capacity,room size,room sizes,venue size,venue capacity,target capacity,preferred capacity,ideal capacity"],
    ["press", "epk,press kit,presskit,electronic press kit"],
    ["video", "video,videos,live video,live videos,youtube,vimeo"],
    ["site", "website,web,web site,site,link,links,spotify,bandcamp,soundcloud,apple music,music,listen,merch"],
    ["contact", "email,e-mail,phone,cell,text,contact,booking,bookings,booking contact,for booking,management,manager,mgmt,agent"],
    ["social", "instagram,ig,insta,facebook,fb,tiktok,twitter,x,threads,socials,social"],
    ["bio", "bio,short bio,long bio,band bio,artist bio,biography,about,about us,about the band,our story,pitch,description,summary"],
    ["name", "band,band name,artist,artist name,name,act"],
    ["date", "date,when,day"],
    ["venue", "venue,where,place"],
    ["location", "location"],
    ["city", "city,town"],
    ["time", "time,start,start time,starts,show time,showtime,set time,music"],
    ["doors", "doors,door,doors open"],
    ["extra", "tickets,ticket,price,cost,cover,support,supports,with,notes,note,ages,load in,load-in"],
    ["event", "event,event name,show name"],
    ["shows", "shows,show,gigs,upcoming,tour,dates"]
  ] as const
).flatMap(([kind, names]) => names.split(",").map((name) => [name, kind] as const)));

const URL_TEXT = /(?:https?:\/\/|www\.)[^\s<>()|]+|\b[a-z0-9][a-z0-9-]{0,62}(?:\.[a-z0-9-]{1,63}){0,3}\.(?:com|net|org|band|music|co|io|fm|tv|me|us|uk|ca|info|link|live|page|site|rocks|example|test|be|ly|gl|gle|bio|app|dev)(?:\/[^\s<>()|]*)?(?![\w@.-]*@)(?!\w)/gi;
const EMAIL_TEXT = /[^\s<>()|,;:@]{1,64}@[^\s<>()|,;:@]{1,200}\.[a-z]{2,24}/gi;
const PHONE_TEXT = /(?:\+?1[ .-]?)?(?:\(\d{3}\)\s?|\b\d{3}[ .-])\d{3}[ .-]\d{4}\b/g;

const linksIn = (text: string) => text.replace(EMAIL_TEXT, " ").match(URL_TEXT) ?? [];
/** Longer lines are paragraphs, never one show or label. */
const MAX_LINE = 600;
const pad = (value: number) => String(value).padStart(2, "0");
const has = (pattern: RegExp, text: string) => new RegExp(pattern.source, pattern.flags.replace("g", "")).test(text);
const hasContact = (text: string) => has(EMAIL_TEXT, text) || has(PHONE_TEXT, text);
const REACH = new RegExp([EMAIL_TEXT, URL_TEXT, PHONE_TEXT].map((pattern) => pattern.source).join("|"), "gi");
const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
const tidy = (text: string) => text.replace(/\s+/g, " ")
  .replace(/^[\s,;:|/~*•·@\u2010-\u2015-]+|[\s,;:|/~*•·@\u2010-\u2015-]+$/g, "")
  .replace(/^["“”']([^"“”']*)["“”']$/, "$1").trim();
const townKey = (text: string) => text.toLowerCase().replace(/[.'’]/g, "").replace(/^saint /, "st ").replace(/\s+/g, " ").trim();
const monthNumber = (text: string) => MONTH_KEYS.indexOf(text.slice(0, 3).toLowerCase()) + 1;
const weekdayNumber = (text: string) => WEEKDAY_NAMES.findIndex((name) => name.toLowerCase().startsWith(text.slice(0, 3).toLowerCase()));

export function weekdayOf(day: string) {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

function realDay(year: number, month: number, day: number): string | null {
  const text = `${String(year).padStart(4, "0")}-${pad(month)}-${pad(day)}`;
  const date = new Date(`${text}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text ? text : null;
}

/** The next time this day comes round, today included. Null when the weekday on the list does not match it. */
export function nextUpcomingDay({ month, day, weekday }: PastedMonthDay, today: string): string | null {
  const year = Number(today.slice(0, 4));
  for (const candidate of [year, year + 1, year + 2, year + 3, year + 4]) {
    const found = realDay(candidate, month, day);
    if (found && found >= today) return weekday === null || weekdayOf(found) === weekday ? found : null;
  }
  return null;
}

/** The same place by name and town, however it is spaced or capitalised. */
export function pastedVenueKey(venue: { name: string; city: string | null }) {
  return JSON.stringify([venue.name, venue.city ?? ""].map((value) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase()));
}

/* ------------------------------------------------------------------ dates */

type DateRead = {
  index: number; length: number; day: string | null; monthDay: PastedMonthDay | null;
  flag: string | null; keep: string | null;
};
type DateContext = {
  dayFirst: boolean;
  /** From the heading above. */
  year: number | null; month: number | null;
  /** The last month read under this heading, and whether the list runs from new to old. */
  last: number | null; newestFirst: boolean;
  /** This month's days are written "Sat 13", so a plain number is not a day. */
  weekdays: boolean;
};

const RE_ISO = new RegExp(`${LEAD_DAY}\\b(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})\\b`, "i");
const RE_MONTH_DAY = new RegExp(`${LEAD_DAY}\\b(${MONTH})\\b\\.?,?\\s*(\\d{1,2})${ORDINAL}(?!\\d|:\\d)\\b(?:,?\\s*${YEAR}\\b)?`, "i");
const RE_DAY_MONTH = new RegExp(`${LEAD_DAY}\\b(\\d{1,2})${ORDINAL}\\.?\\s+(?:of\\s+)?(${MONTH})\\b\\.?(?:,?\\s*${YEAR}\\b)?`, "i");
const RE_NUMERIC_YEAR = new RegExp(`${LEAD_DAY}\\b(\\d{1,2})([/.-])(\\d{1,2})\\3(\\d{4}|\\d{2})\\b`, "i");
const RE_NUMERIC = new RegExp(`(?:^|(?<=\\S\\s${DASH}\\s)(?=[^/]*/\\d{1,2}\\s*(?:$|[(,|]|${DASH})))${LEAD_DAY}(\\d{1,2})/(\\d{1,2})(?![\\d/])`, "i");
const RE_BARE_DAY = new RegExp(`^${LEAD_DAY}(\\d{1,2})${ORDINAL}(?=\\s*(?:$|[,:|@]|${DASH}\\s|\\s[A-Z]|\\s\\d{1,2}(?::\\d\\d)?\\s*[ap]\\.?m\\b|(?:&|and\\b)\\s*\\d{1,2}(?!\\w)))`, "i");
/** "Harbor Hall, Tulsa, OK - Sat 13 - 8pm" under a month heading. */
const RE_LATER_DAY = new RegExp(`(?<=(?:\\s${DASH}|[,|(])\\s*)(${WEEKDAY})\\b\\.?,?\\s*(\\d{1,2})${ORDINAL}(?=\\s*(?:$|[,|@)]|${DASH}\\s|\\d{1,2}(?::\\d\\d)?\\s*[ap]\\.?m\\b))`, "i");
const STREET_WORD = "(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|hwy|highway|way|pkwy|parkway|broadway)";
/** "8 PM", "8:30": a clock time, not a day of the month, whatever stands before it. */
const RE_CLOCK_AFTER = /^(?:\s*:\d|\s*[ap]\.?m\b)/i;
/** "4th Street Pub", "21 and up", "2 sets": the number belongs to the words after it. */
const RE_NOT_A_DAY = new RegExp(`^\\s+(?:${STREET_WORD}\\b|(?:and|&)\\s+(?:up|over|older)\\b|(?:sets?|songs?|hours?|hrs?|min(?:ute)?s?|people|bands?|piece|dollars|bucks|years?|doors)\\b)`, "i");
/** "8 - 11 PM" on a line of its own. */
const RE_CLOCK_LINE = new RegExp(`^(?:[1-9]|1[0-2])\\s*${DASH}\\s*\\d{1,2}(?::\\d\\d)?\\s*[ap]\\.?m\\.?$`, "i");
/** "12 Main Street": the street word ends the name, so "4th Street Pub" is not an address. */
const RE_ADDRESS = new RegExp(`^\\d+\\s+(?:[^\\s,|\\u2010-\\u2015-][^\\s,|]*\\s+){0,4}?${STREET_WORD}\\b\\.?(?=\\s*(?:$|[,|#(]|(?:suite|ste|unit)\\b))`, "i");
const RE_STARTS_WEEKDAY = new RegExp(`^${WEEKDAY}\\b`, "i");
const RE_ADDRESS_TOWN = new RegExp(`^(\\d+\\s+(?:\\S+\\s+){1,4}?${STREET_WORD}\\b\\.?)\\s+(\\D+)$`, "i");
const RE_MONTH_YEAR = new RegExp(`^(${MONTH})\\b\\.?,?\\s*((?:19|20)\\d\\d)\\b`, "i");
const RE_WEEKDAY_ONLY = new RegExp(`^(?:(every)\\s+)?(${WEEKDAY}s?)\\b\\.?(?=\\s*[,:|]|\\s+${DASH}\\s)`, "i");
const RE_EVERY = new RegExp(`^every\\s+(?:other\\s+)?${WEEKDAY}s?\\b`, "i");
const RE_TRAILING_DAY = new RegExp(`^\\s*[,(]?\\s*(${WEEKDAY})\\b\\.?\\)?`, "i");
/** "More dates coming soon" says nothing about one show. */
const RE_MORE_SHOWS = /^(?:more|new|additional|other|all)\b.*\b(?:dates?|shows?)\b|^(?:\S+\s+){0,3}dates\b/i;
const RE_TBA = /^(?:tba|tbd|tbc)$/i;
/** These lines name a day that is not the day of the show. */
const RE_OTHER_DAY = /^\W*(?:(?:re-?)?scheduled from|moved from|postponed from|originally|formerly|was|rain ?dates?|(?:tickets?|tix|pre-?sales?|vip)\b.{0,20}\bon ?sale|(?:tickets?|tix|pre-?sales?)\s+(?:start|go|from|until|by|on)|on ?sale|pre-?sale|early bird|rsvp by|deadline|last played|announced|updated|posted|published)\b/i;
const RE_FREE_DAY = /^(?:(?:a |our )?(?:day|night) off|off|no (?:show|gig)|travel(?:l?ing)?(?: day)?|rest day|driving\b.*)(?:\s*[,.!-].*)?$/i;
const RE_MORE_DATES = new RegExp(`\\b${MONTH}\\b\\.?\\s+\\d{1,2}\\b(?!:)|(?<![\\d/])\\d{1,2}/\\d{1,2}(?![\\d/])`, "i");
/** A bare number is a day only under a month heading. */
const RE_BARE_NUMBER = /^\d{1,2}(?:st|nd|rd|th)?$/i;
const EVENT_WORD = /\b(?:release|party|night|fest|festival|benefit|fundraiser|anniversary|wedding|celebration|session|opening|birthday|jam|tribute|showcase|parade|picnic|bash|reunion|ball|dance|gala|show|event)\b/i;
const RE_NO_DATE = /\b(?:date|dates|day)\s*(?:is\s*)?(?:tba|tbd|tbc|to be (?:announced|confirmed|determined)|coming soon|unknown|\?+)|^(?:tba|tbd|tbc|to be (?:announced|confirmed|determined))\b/i;
/** A second day right after the first: "14-16", "14 & 15", "14 to Apr 2". A clock time is not a second day. */
const RE_RANGE_TAIL = new RegExp(
  `^\\s*(${DASH}|&|\\+|and\\b|to\\b|thru\\b|through\\b|,(?=\\s*(?:and\\s+)?(?:${WEEKDAY}\\b\\.?,?\\s*)?${MONTH}\\b\\.?\\s*\\d))\\s*(?:and\\s+)?(?:${WEEKDAY}\\b\\.?,?\\s*)?` +
  `(?:(\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?)|(${MONTH})\\b\\.?\\s*(\\d{1,2})${ORDINAL}|(\\d{1,2})${ORDINAL}(?=\\s*(?:$|[,;|@(]|${DASH}|:\\s|/\\s|(?:19|20)\\d\\d\\b)|(?<=(?:&|\\+|and)\\s*\\d{1,2}(?:st|nd|rd|th)?)\\s+[A-Z])(?!\\s*${DASH}\\s*\\d{1,2}(?::\\d\\d)?\\s*[ap]\\.?m?\\b))` +
  `(?:,?\\s*${YEAR}\\b)?`, "i");

/** "7, 8, and 9 2027" after a month. */
const RE_DAY_LIST = new RegExp(`^${ORDINAL}\\s*,\\s*\\d{1,2}${ORDINAL}(?:\\s*,?\\s*(?:and|&|,)\\s*\\d{1,2}${ORDINAL})+(?![\\d:/-])(?!\\s*[ap]\\.?m)(?:,?\\s*${YEAR}\\b)?`, "i");

const toYear = (text: string | undefined) => !text ? null
  : /^['’]?\d\d$/.test(text) ? 2000 + Number(text.slice(-2)) : Number(text);

/**
 * The heading's year, while the list still runs inside it. "Dec 28" and then "Jan 9" under "Shows 2026"
 * has reached a year the list does not name. A list that runs from new to old stays in its year.
 */
function headingYear(ctx: DateContext, month: number, written: number | null) {
  if (written !== null) { if (written !== ctx.year) ctx.year = null; }
  else if (ctx.last !== null && month < ctx.last) {
    if (ctx.month !== null || ctx.last >= 9 && month <= 4 && !ctx.newestFirst) ctx.year = null;
    else ctx.newestFirst = true;
  }
  ctx.last = month;
  return written ?? ctx.year;
}

/** `plain` false: a number at the start of this line is known not to be a day. */
function readDate(line: string, ctx: DateContext, plain = true): DateRead | null {
  let year: number | null = null;
  let month = 0;
  let day = 0;
  let weekdayText: string | undefined;
  let hit: RegExpExecArray | null;
  const order = (first: number, second: number) => ctx.dayFirst || first > 12 && second <= 12
    ? [second, first] as const : [first, second] as const;

  if ((hit = RE_ISO.exec(line))) {
    weekdayText = hit[1]; year = Number(hit[2]); month = Number(hit[3]); day = Number(hit[4]);
  } else if ((hit = RE_NUMERIC_YEAR.exec(line))) {
    weekdayText = hit[1]; [month, day] = order(Number(hit[2]), Number(hit[4])); year = toYear(hit[5]);
  } else {
    const byMonth = RE_MONTH_DAY.exec(line);
    const byDay = RE_DAY_MONTH.exec(line);
    // "14 March 2027" also reads as "March 20". The one that starts first is the date.
    if (byDay && (!byMonth || byDay.index < byMonth.index)) {
      hit = byDay; weekdayText = hit[1]; day = Number(hit[2]); month = monthNumber(hit[3]!); year = toYear(hit[4]);
    } else if (byMonth) {
      hit = byMonth; weekdayText = hit[1]; month = monthNumber(hit[2]!); day = Number(hit[3]); year = toYear(hit[4]);
    } else if ((hit = RE_NUMERIC.exec(line)) && (Number(hit[2]) <= 12 || ctx.dayFirst)) {
      weekdayText = hit[1]; [month, day] = order(Number(hit[2]), Number(hit[3]));
      if (month > 12) return null;
    } else if (plain && ctx.month && (hit = RE_BARE_DAY.exec(line)) && Number(hit[2]) <= 31 &&
      !RE_CLOCK_AFTER.test(line.slice(hit[0].length)) && (hit[1] || !RE_NOT_A_DAY.test(line.slice(hit[0].length)))) {
      weekdayText = hit[1]; month = ctx.month; day = Number(hit[2]);
    } else if (ctx.month && (hit = RE_LATER_DAY.exec(line)) && Number(hit[2]) <= 31) {
      weekdayText = hit[1]; month = ctx.month; day = Number(hit[2]);
    } else hit = null;
  }

  if (!hit) {
    if ((hit = RE_EVERY.exec(line))) {
      return { index: 0, length: hit[0].length, day: null, monthDay: null, keep: hit[0], flag: "This repeats, so the date is blank. Add the first date." };
    }
    if ((hit = RE_MONTH_YEAR.exec(line))) {
      return { index: 0, length: hit[0].length, day: null, monthDay: null, keep: hit[0], flag: `Your list says ${tidy(hit[0])} but no day, so the date is blank.` };
    }
    if ((hit = RE_NO_DATE.exec(line))) {
      return { index: hit.index, length: hit[0].length, day: null, monthDay: null, keep: null, flag: "No date on your list, so it is blank." };
    }
    if ((hit = RE_WEEKDAY_ONLY.exec(line))) {
      return { index: 0, length: hit[0].length, day: null, monthDay: null, keep: hit[0], flag: "Your list gives a weekday but no date, so the date is blank." };
    }
    return null;
  }

  let end = hit.index + hit[0].length;
  let several = false;
  const more = RE_DAY_LIST.exec(line.slice(end));
  if (more) { end += more[0].length; several = true; }
  for (let last = day; ;) {
    const range = RE_RANGE_TAIL.exec(line.slice(end));
    if (!range) break;
    const later = Number(range[4] ?? range[5] ?? 0);
    if (!range[2] && !range[3] && (later <= last || later > 31)) break;
    last = later;
    end += range[0].length;
    several = true;
  }
  if (several) {
    const text = tidy(line.slice(hit.index, end));
    return { index: hit.index, length: end - hit.index, day: null, monthDay: null, keep: `Dates on your list: ${text}`, flag: "Your list gives more than one day here, so the date is blank. Pick the day you play." };
  }
  if (!weekdayText) {
    const after = RE_TRAILING_DAY.exec(line.slice(end));
    // "Mar 14 Sun Room" names a room, so an unmarked weekday after the date needs its full name or brackets.
    if (after && (/^\s*[,(]/.test(after[0]) || new RegExp(`^\\s+${DASH}\\s`).test(line.slice(end + after[0].length)) || /day$/i.test(after[1]!))) { weekdayText = after[1]; end += after[0].length; }
  }
  const weekday = weekdayText ? weekdayNumber(weekdayText) : null;
  year = headingYear(ctx, month, year);
  const base = { index: hit.index, length: end - hit.index, keep: null };
  if (!realDay(year ?? 2028, month, day)) {
    return { ...base, day: null, monthDay: null, keep: `Date on your list: ${tidy(hit[0])}`, flag: "That date does not exist, so it is blank." };
  }
  if (year === null) {
    return { ...base, day: null, monthDay: { month, day, weekday }, flag: "No year on your list, so the date is blank." };
  }
  const found = realDay(year, month, day)!;
  const flag = weekday !== null && weekdayOf(found) !== weekday
    ? `Your list says ${WEEKDAY_NAMES[weekday]}, but this date is a ${WEEKDAY_NAMES[weekdayOf(found)]}. Check it.` : null;
  return { ...base, day: found, monthDay: null, flag };
}

/* ------------------------------------------------------------------ times */

type TimeRead = { rest: string; time: string | null; notes: string[]; flag: string | null };
const MERIDIEM = "(a\\.?m\\.?|p\\.?m\\.?)(?![a-z])";
const RE_LABEL_TIME = new RegExp(`\\b(doors?|load[- ]?in|sound ?check|show ?time|show|music|starts?|on ?stage|set ?time|set|time)(?:\\s+(?:open|opens|at|is))*\\s*[:@=-]?\\s*(?:at\\s+)?(\\d{1,2})(?::([0-5]\\d))?(?!\\d|/|-?\\s*min|-?\\s*song|\\s*hours?)\\s*${MERIDIEM.replace("(?![a-z])", "")}?(?![a-z\\d$])`, "gi");
const RE_THEN_DASH = new RegExp(`^\\s*(?:${DASH}|@|at\\b)`);
/** "$10 - 8pm" is a price and a time, not ten to eight. */
const NOT_PRICE = `(?<![$£€]\\s?(?:[\\d.,]{1,8}(?:${DASH}|/|\\s?to\\s?))?[\\d.,]{0,8})`;
const RE_CLOCK_RANGE = new RegExp(`${NOT_PRICE}\\b(\\d{1,2})(?::([0-5]\\d))?\\s*(?:${MERIDIEM}|([ap])\\b)?\\s*(?:${DASH}|to|til|till|until)\\s*(?:(\\d{1,2})(?::([0-5]\\d))?\\s*(?:${MERIDIEM}|([ap])\\b)|(\\d{1,2}):([0-5]\\d)(?!\\d))`, "gi");
const RE_CLOCK = new RegExp(`\\b(\\d{1,2})(?::([0-5]\\d))?(?:\\s*${MERIDIEM}|([ap])\\b)|\\b([01]?\\d|2[0-3]):([0-5]\\d)(?!\\d)`, "gi");

function clock(hourText: string, minuteText: string | undefined, half: string | undefined): { time: string; assumed: boolean } | null {
  let hour = Number(hourText);
  const minute = Number(minuteText ?? 0);
  const meridiem = half?.toLowerCase()[0];
  if (meridiem) {
    if (hour < 1 || hour > 12) return hour < 24 ? { time: `${pad(hour)}:${pad(minute)}`, assumed: false } : null;
    hour = hour % 12 + (meridiem === "p" ? 12 : 0);
    return { time: `${pad(hour)}:${pad(minute)}`, assumed: false };
  }
  if (hour > 23) return null;
  if (hour >= 13 || hourText.length === 2 && hourText.startsWith("0") || hour === 0) return { time: `${pad(hour)}:${pad(minute)}`, assumed: false };
  return { time: `${pad(hour === 12 ? 12 : hour + 12)}:${pad(minute)}`, assumed: true };
}

export function clockLabel(time: string) {
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  return `${hour % 12 || 12}:${pad(minute)} ${hour < 12 ? "AM" : "PM"}`;
}

function readTimes(text: string): TimeRead {
  const notes: string[] = [];
  let show: { time: string; assumed: boolean } | null = null;
  let plain: { time: string; assumed: boolean } | null = null;
  let unsure: string | null = null;
  // "doors 7 / show 8pm": a bare hour takes the half of day written beside it.
  text = text.replace(/\b(\d{1,2})\.([0-5]\d)(?=\s*[ap]\.?m)/gi, "$1:$2");
  const shared = new RegExp(`\\d\\s*${MERIDIEM}|\\d([ap])\\b`, "i").exec(text);
  const half = shared?.[1] ?? shared?.[2];
  let rest = text.replace(RE_LABEL_TIME, (whole: string, label: string, hour: string, minute: string | undefined, own: string | undefined, at: number, all: string) => {
    const read = clock(hour, minute, own ?? half);
    if (!read || !own && !minute && Number(hour) > 12) return whole;
    // "The Blue Door - 7:30pm": the last word of a name, not a label.
    if (/^(?:Door|Show|Music|Set|Time)$/.test(label) && /\p{Lu}[\p{L}'’&]*\s+$/u.test(all.slice(0, at)) && RE_THEN_DASH.test(whole.slice(label.length))) return whole;
    if (/^(?:door|load|sound)/i.test(label)) {
      notes.push(`${/^door/i.test(label) ? "Doors" : /^load/i.test(label) ? "Load-in" : "Soundcheck"} ${clockLabel(read.time)}`);
    } else show ??= read;
    return " | ";
  });
  rest = rest.replace(RE_CLOCK_RANGE, (whole, hour: string, minute: string | undefined, own: string | undefined, ownShort: string | undefined,
    endHour: string | undefined, _endMinute: string | undefined, endHalf: string | undefined, endShort: string | undefined) => {
    const later = (endHalf ?? endShort)?.toLowerCase()[0];
    const first = own ?? ownShort ?? (later && Number(hour) % 12 > Number(endHour) % 12 ? later === "a" ? "p" : "a" : later);
    const bare = !minute && !own && !ownShort;
    const read = bare && Number(hour) > 12 ? null : clock(hour, minute, first);
    if (!read) return whole;
    // "Stage 2 - 8pm" may be a room and a start time.
    if (!plain && bare && new RegExp(`^\\d+\\s+${DASH}`).test(whole)) unsure = `We read “${tidy(whole)}” as a start and an end. Check the start time.`;
    plain ??= read;
    notes.push(`Time on your list: ${tidy(whole)}`);
    return " | ";
  });
  rest = rest.replace(RE_CLOCK, (whole, hour?: string, minute?: string, own?: string, short?: string, hour24?: string, minute24?: string) => {
    const read = clock((hour ?? hour24)!, minute ?? minute24, own ?? short);
    if (!read) return whole;
    if (plain || show) notes.push(clockLabel(read.time));
    else plain = read;
    return " | ";
  });
  if (!show && !plain) rest = rest.replace(new RegExp(`(^|\\s)(\\d{1,2})\\s*${DASH}\\s*(\\d{1,2})\\s*$`), (whole, lead: string, hour: string, end: string) => {
    if (Number(hour) < 1 || Number(hour) > 12 || Number(end) > 12) return whole;
    plain = clock(hour, undefined, undefined);
    notes.push(`Time on your list: ${tidy(whole)}`);
    return `${lead}|`;
  });
  rest = rest.replace(/\bnoon\b/i, (whole) => {
    if (show || plain) return whole;
    plain = { time: "12:00", assumed: false };
    return " | ";
  });
  const chosen = (show ?? plain) as { time: string; assumed: boolean } | null;
  return {
    rest, notes, time: chosen?.time ?? null,
    flag: chosen?.assumed ? `Your list does not say AM or PM. We read ${clockLabel(chosen.time)}. Check it.` : chosen && chosen === plain ? unsure : null
  };
}

/* ----------------------------------------------------------------- places */

type Place = { title: string | null; venue: string | null; city: string | null; region: string | null; guess: boolean; extra: string[] };

function regionCode(text: string, afterComma: boolean): string | null {
  const value = text.trim().replace(/\.$/, "");
  if (COUNTRIES.test(value) && (afterComma || /^[A-Z]/.test(value))) return value;
  const bare = value.replace(/\./g, "");
  if (/^[A-Za-z]{2}$/.test(bare)) {
    // "in", "or", "me" and "ok" are words unless a comma or capitals mark a state.
    const code = bare.toUpperCase();
    return (bare === code || afterComma) && (Object.hasOwn(US_STATES, code) || PROVINCES.has(code)) ? code : null;
  }
  return afterComma || /^[A-Z]/.test(value) ? normalizeUsState(value) : null;
}

/** "Venue, City, ST", "City, ST", "City ST" and "Venue City, ST". */
function cityAndState(text: string, towns: Set<string>): { before: string; city: string | null; region: string } | null {
  const value = tidy(text.replace(/,?\s*(?:USA|U\.S\.A?\.?|United States)\.?\s*$/i, "").replace(/\s+\d{5}(?:-\d{4})?\s*$/, ""));
  let left = "";
  let region: string | null = null;
  const comma = /^(.+),\s*([^,]+)$/.exec(value);
  if (comma && (region = regionCode(comma[2]!, true))) left = comma[1]!.trim();
  else {
    const spaced = /^(.+?)\s+([A-Z]{2}|[A-Z]\.[A-Z]\.)$/.exec(value);
    if (!spaced || !(region = regionCode(spaced[2]!, false))) return null;
    left = tidy(spaced[1]!);
  }
  const cut = left.lastIndexOf(",");
  if (cut >= 0) return { before: tidy(left.slice(0, cut)), city: tidy(left.slice(cut + 1)), region };
  if (towns.has(townKey(left))) return { before: "", city: left, region };
  const inside = /^(.+?)\s+in\s+(\p{Lu}\S*(?:\s\p{Lu}\S*){0,2})$/u.exec(left);
  if (inside) return { before: inside[1]!, city: inside[2]!, region };
  const street = RE_ADDRESS_TOWN.exec(left);
  if (street) return { before: street[1]!, city: street[2]!, region };
  const words = left.split(" ");
  for (let i = words.length - 1; i > 0; i--) {
    if (towns.has(townKey(words.slice(i).join(" "))) && i > 0 && VENUE_WORD.test(words.slice(0, i).join(" "))) {
      return { before: words.slice(0, i).join(" "), city: words.slice(i).join(" "), region };
    }
  }
  // "Harbor Hall Tulsa, OK": the town follows the last venue word. "Park City, UT" stays a town.
  for (let i = words.length - 1; i > 1; i--) {
    const town = words.slice(i).join(" ");
    if (VENUE_WORD.test(words[i - 1]!) && !VENUE_WORD.test(town) && !TOWN_TAIL.test(town)) return { before: words.slice(0, i).join(" "), city: town, region };
  }
  if (words.length > 1 && VENUE_WORD.test(words.at(-1)!) && !TOWN_TAIL.test(words.at(-1)!)) return { before: left, city: null, region };
  return { before: "", city: left, region };
}

const STREET = /^\d+\s+\S+/;
const FILLER_TITLE = /^(?:live|playing|we play|we are playing|show|gig|concert|performance|performing|set|live music|location|venue)$/i;
const NO_VENUE = /^(?:venue|location|place|city)?\s*(?:tba|tbd|tbc|to be (?:announced|confirmed|determined)|\?+)$/i;
const PRIVATE = /\b(?:private|wedding|corporate (?:event|party|gig))\b/i;

function readPlace(input: string, towns: Set<string>): Place {
  const place: Place = { title: null, venue: null, city: null, region: null, guess: false, extra: [] };
  const known = (text: string) => towns.has(townKey(text));
  let text = tidy(input);
  if (!text) return place;

  const bracket = /^(.*?\S)\s*\(([^()]+)\)\s*(.*)$/.exec(text);
  if (bracket) {
    const inner = tidy(bracket[2]!);
    const found = cityAndState(inner, towns);
    if (found && !found.before && found.city) { place.city = found.city; place.region = found.region; }
    else if (known(inner)) place.city = inner;
    else if (inner) place.extra.push(inner);
    // "The Crypt (Manchester, NH) - costume party!"
    const note = place.city && /^\s*[-–—|,:]/.test(bracket[3]!) && !VENUE_WORD.test(bracket[3]!) ? tidy(bracket[3]!) : "";
    if (note) place.extra.push(note);
    text = tidy(note ? bracket[1]! : `${bracket[1]} ${bracket[3]}`);
  }

  // "Dale's, Fort Smith AR. confirmed, not announced yet"
  const after = /^(.+\s([A-Z]{2}))[.;]\s+(\p{Ll}.*)$/u.exec(text);
  if (after && regionCode(after[2]!, false)) { place.extra.push(after[3]!); text = after[1]!; }

  const at = /^(.*?)(?:\s*@\s*|(?:^|\s+)at\s+)(\S.*)$/i.exec(text);
  if (at) {
    const right = readPlace(at[2]!, towns);
    const left = tidy(at[1]!);
    const found = left ? cityAndState(left, towns) : null;
    place.venue = right.venue ?? right.title;
    place.title = right.venue ? right.title : null;
    place.city ??= right.city;
    place.region ??= right.region;
    place.guess = right.guess;
    place.extra.push(...right.extra);
    if (found && !found.before && found.city) { place.city ??= found.city; place.region ??= found.region; }
    else if (left && known(left)) place.city ??= left;
    else if (left && !FILLER_TITLE.test(left)) {
      if (place.title) place.extra.push(place.title);
      place.title = left;
    }
    return place;
  }

  // A table keeps the town and the state in their own columns.
  text = text.replace(/([^|,]+?)\s*\|\s*([^|,]+?)(?=\s*(?:\||$))/g, (whole, town: string, state: string) =>
    regionCode(state, false) && /^[A-Z.]{2,4}$/.test(state) ? `${town}, ${state}` : whole);
  type Part = { text: string; found: ReturnType<typeof cityAndState>; town: boolean; room: boolean };
  const parts: Part[] = text.split(new RegExp(`\\s+(?:${DASH}+|/)\\s+|\\s*[|•·~;\\t]+\\s*|:\\s+`)).map(tidy).filter(Boolean)
    .filter((part) => !NO_VENUE.test(part) && !FILLER_TITLE.test(part))
    .map((part) => ({ text: part, found: cityAndState(part, towns), town: known(part), room: VENUE_WORD.test(part) }));
    const located = parts.findIndex((part) => part.found);
  const townOnly = located < 0 ? parts.findIndex((part) => part.town) : -1;

  /** Names, streets and extras left once the town is known. The venue word, or the name nearest the town, wins. */
  const settle = (names: string[]) => {
    const kept: string[] = [];
    for (const name of names) {
      if (!/[\p{L}\d]/u.test(name) || NO_VENUE.test(name)) continue;
      if (STREET.test(name) && (new RegExp(`\\b(?:${STREET_WORD}|suite)\\b`, "i").test(name))) place.extra.push(`Address: ${name}`);
      else kept.push(name);
    }
    if (!kept.length) return;
    const withWord = kept.findIndex((name) => VENUE_WORD.test(name));
    const pick = withWord >= 0 ? withWord : kept.length - 1;
    place.venue = kept[pick]!;
    kept.forEach((name, index) => {
      if (index === pick) return;
      if (index < pick && !place.title) place.title = name;
      else place.extra.push(name);
    });
  };

  if (located >= 0) {
    const { found } = parts[located]!;
    place.city ??= found!.city;
    place.region ??= found!.region;
    const before = found!.before ? found!.before.split(/,\s*/) : [];
    const earlier = parts.slice(0, located).map((part) => part.text);
    const later = parts.slice(located + 1).map((part) => part.text);
    if (before.length) { settle([...earlier, ...before]); place.extra.push(...later); }
    else if (earlier.length) { settle(earlier); place.extra.push(...later); }
    else { settle(later.slice(0, 1)); place.extra.push(...later.slice(1)); }
  } else if (townOnly >= 0 && !place.city) {
    place.city = parts[townOnly]!.text;
    const names = parts.filter((_, index) => index !== townOnly).map((part) => part.text);
    settle(townOnly === 0 ? names.slice(0, 1) : names.slice(0, townOnly));
    place.extra.push(...names.slice(townOnly === 0 ? 1 : townOnly));
  } else if (parts.length === 1) {
    const pieces = parts[0]!.text.split(/,\s*/).map(tidy).filter(Boolean);
    const lead = pieces.length === 2 && !place.city ? cityAndState(pieces[0]!, towns) : null;
    if (lead && !lead.before && lead.city) { place.city = lead.city; place.region = lead.region; pieces.shift(); }
    const townAt = place.city ? -1 : pieces.findIndex((piece, index) => known(piece) && (index > 0 || pieces.length > 1));
    if (townAt >= 0) {
      place.city = pieces[townAt]!;
      settle(pieces.filter((_, index) => index !== townAt));
    } else if (place.city || pieces.length === 1) {
      const inTown = place.city ? null : /^(.+?)\s+in\s+([A-Z][^,]*)$/.exec(pieces[0]!);
      if (inTown) { place.city = inTown[2]!; settle([inTown[1]!]); }
      else settle(pieces);
    } else if (pieces.length === 2 && VENUE_WORD.test(pieces[1]!) && !VENUE_WORD.test(pieces[0]!)) {
      place.title = pieces[0]!;
      place.venue = pieces[1]!;
    } else {
      const last = pieces.at(-1)!;
      // "Harbor Hall, acoustic set": a town starts with a capital when the venue does.
      const townLike = !/\d/.test(last) && wordCount(last) <= 3 && !(/^\p{Ll}/u.test(last) && /^\p{Lu}/u.test(pieces[0]!));
      if (townLike) { place.city = last; place.guess = true; }
      settle(townLike ? pieces.slice(0, -1) : pieces);
    }
  } else if (parts.length) {
    const room = parts.findIndex((part) => part.room);
    const venueAt = room >= 0 ? room : 0;
    const townAt = place.city ? -1 : parts.findIndex((part, index) => index !== venueAt && !part.room && wordCount(part.text) <= 3 && !/\d/.test(part.text));
    const rooms = parts.filter((_, index) => index !== townAt).map((part) => part.text);
    const nested = parts[venueAt]!.text.split(/,\s*/);
    if (nested.length === 2 && !place.city) {
      place.venue = tidy(nested[0]!); place.city = tidy(nested[1]!); place.guess = !known(place.city);
      const names = parts.filter((_, index) => index !== venueAt).map((part) => part.text);
      place.title = names.shift() ?? null;
      place.extra.push(...names);
    } else {
      if (townAt >= 0) { place.city = parts[townAt]!.text; place.guess = true; }
      settle(rooms);
    }
  }
  if (place.venue && PRIVATE.test(place.venue)) {
    if (place.title) place.extra.push(place.title);
    place.title = place.venue;
    place.venue = null;
  }
  return place;
}

/* ------------------------------------------------------------------ shows */

const STATUS_OFF = /\b(cancel+ed|cancel+ation|postponed)\b/i;
const EXTRA_BITS: readonly RegExp[] = [
  /\b(?:sold out|rescheduled|low tickets)\b/gi,
  /\b(?:all ages|\d{2}\s?\+|(?:18|21) (?:and|&) (?:over|up)|aa only)(?!\w)/gi,
  /(?:[$£€]\s?\d+(?:[.,]\d{2})?(?:\s*(?:-|\/|to)\s*[$£€]?\s?\d+(?:[.,]\d{2})?)*(?:\s*(?:adv(?:ance)?|dos|day of show|doors?|at the door|cover|guarantee|presale))?(?:\s*\/\s*[$£€]?\s?\d+(?:[.,]\d{2})?\s*(?:adv(?:ance)?|dos|day of show|doors?|at the door))?)/gi,
  /\b(?:free (?:show|entry|admission|event)|no cover)\b/gi
];
/** "$12 at the door - 8pm" and "$12 door - 8pm" say what it costs at the door, not when doors open. */
const PRICE = `[$£€]\\s?\\d+(?:[.,]\\d{2})?(?:\\s?(?:${DASH}|/|to)\\s?[$£€]?\\d+(?:[.,]\\d{2})?)?`;
const RE_DOOR_PRICE = new RegExp(`(?:${PRICE}\\s*(?:adv(?:ance)?|presale)?\\s*[,/&]?\\s*)?(?:${PRICE}|\\b(?:pay|cash|tickets?))\\s*(?:(?:at|@)\\s+(?:the\\s+)?doors?\\b|door\\b(?=\\s*(?:$|[,;|/()]|${DASH})))`, "gi");
const SUPPORT = /(?:^|\s)(?:w\/|with\s|feat(?:uring|\.)?\s|ft\.?\s|supporting\s|opening for\s|support(?:\s+from|:)\s)\s*.+$/i;
const NOISE = /^(?:\(?\s*(?:buy |get |more )?(?:tickets?|tix|info|details|rsvp|directions|map|more|share|notify me|set reminder|on sale(?: now)?|free|link|website|facebook event|view all|load more|see all dates)\s*\)?[!.:]?)$/i;
const NOISE_WORDS = /\b(?:buy tickets?|get tickets?|tickets? (?:here|at|on sale|link)|tickets|rsvp|more info|on sale now)\b:?/gi;

type Draft = { lines: string[]; date: DateRead | null; time: string | null; timeFlag: string | null; place: Place; notes: string[]; off: string | null; stacked: boolean; /** Its date stood on a line of its own. */ alone: boolean };
const emptyPlace = (): Place => ({ title: null, venue: null, city: null, region: null, guess: false, extra: [] });
const newDraft = (): Draft => ({ lines: [], date: null, time: null, timeFlag: null, place: emptyPlace(), notes: [], off: null, stacked: false, alone: false });

/** Everything on a show line except its date. Returns the place text that is left. */
function readShowText(draft: Draft, input: string): string {
  let text = ` ${input} `;
  const links = linksIn(text);
  text = text.replace(/\p{Extended_Pictographic}[\ufe0f\u200d]*/gu, " ");
  if (hasContact(text)) {
    draft.notes.push("A contact detail on this line was left out.");
    text = text.replace(/\b(?:contact|call|e-?mail|phone|text|tel)\b:?\s*(?:\p{Lu}[\p{L}'’-]+\s+){0,2}(?=\S+@|[+(\d])/giu, " ");
  }
  text = text.replace(EMAIL_TEXT, " ").replace(URL_TEXT, " ").replace(PHONE_TEXT, " ").replace(NOISE_WORDS, " | ");
  const off = STATUS_OFF.exec(text);
  if (off) {
    draft.off = /^post/i.test(off[1]!) ? "Your list says this show is postponed." : "Your list says this show is cancelled.";
    text = text.replace(STATUS_OFF, " ");
  }
  const bits: string[] = [];
  text = text.replace(RE_DOOR_PRICE, (whole) => { bits.push(tidy(whole)); return " | "; });
  const times = readTimes(text);
  text = times.rest;
  if (times.time && !draft.time) { draft.time = times.time; draft.timeFlag = times.flag; }
  else if (times.time) draft.notes.push(clockLabel(times.time));
  for (const pattern of EXTRA_BITS) text = text.replace(pattern, (whole) => { bits.push(tidy(whole)); return " | "; });
  const support = SUPPORT.exec(text);
  if (support) {
    const [head, ...tail] = support[0].split(new RegExp(`\\s+${DASH}\\s+|\\s*\\|\\s*|\\s@\\s`));
    // "with The Lanterns, Tulsa OK": the town after the last comma belongs to the show.
    const town = cityAndState(tidy(head!), new Set());
    const split = town?.before && town.city ? town : null;
    draft.notes.push(split ? split.before : tidy(head!));
    text = `${text.slice(0, support.index)} | ${[...tail, ...(split ? [`${split.city}, ${split.region}`] : [])].join(" | ")}`;
  }
  draft.notes.push(...times.notes, ...bits, ...links.map((link) => `Link on your list: ${link}`));
  const left = tidy(text.replace(/\(\s*[|,\s]*\)/g, " ").replace(/\s*\|[\s|]*/g, " | ")
    .replace(/(^|\|)\s*(?:at|on|from|to|@)\s*(?=\||$)/gi, "$1 ").replace(/\s(?:at|from|on|@)\s*(?=\||$)/gi, " "));
  return new RegExp(`^${WEEKDAY}$`, "i").test(left) ? "" : left;
}

function addPlace(draft: Draft, text: string, towns: Set<string>) {
  if (!text) return;
  const found = readPlace(text, towns);
  const place = draft.place;
  if (place.city && !place.venue && !found.venue && found.city && !found.region) { found.venue = found.city; found.city = null; }
  if (place.venue && found.venue) draft.notes.push(found.venue);
  place.venue ??= found.venue;
  place.title ??= found.title;
  place.city ??= found.city;
  place.region ??= found.region;
  place.guess ||= found.guess;
  draft.notes.push(...found.extra);
}

/* ------------------------------------------------------------------- text */

const HEADING = /^(?:(?:our|the|all|my)\s+)?(?:(?:upcoming|past|previous|recent|live|tour|full|current|next|future|20\d\d|spring|summer|fall|autumn|winter)\s+)*(?:shows?|gigs?|tour(?:\s+dates?)?|dates|concerts?|performances?|show list|gig list|show dates|gig dates|schedule|calendar|upcoming|where to see us)(?:\s+20\d\d)?$/i;
const RE_PERIOD = new RegExp(`^(?:(${MONTH})\\.?)?\\s*((?:19|20)\\d\\d)?$`, "i");

/** Titles that close the list of members. What follows is about records, press or gear. */
const ENDS_MEMBERS = /^(?:(?:our|the|selected|recent|latest|past|former|previous|full|official|special|musical)\s+)*(?:discography|releases?|albums?|eps?|singles?|songs?|set ?lists?|covers|repertoire|(?:press )?quotes?|press|reviews?|praise|testimonials?|what people say|influences?|sounds? like|for fans of|riyl|similar (?:artists|bands)|achievements?|awards?|accolades|highlights?|credits|label|gear|equipment|backline|(?:tech(?:nical)? )?rider|stage plot|input list|merch(?:andise)?|photos?|links?|news|history|crew|management|sponsors?|endorsements?|thanks|shared (?:the )?stages? with|played with|(?:past|former|previous) (?:members?|lineups?)|guests?|guest musicians?)$/i;
const titleText = (text: string) => text.replace(/^#+\s*/, "").replace(/^[*_=\s~-]+|[*_=\s~:-]+$/g, "").trim();

function isProse(text: string) {
  const words = wordCount(text);
  return words >= 22 || words >= 7 && /[.!?]["”')]?$/.test(text);
}

function headingOf(line: string, bandName?: string): { section: Section; year: number | null; month: number | null } | null {
  const text = titleText(line);
  if (!text || text.length > 60) return null;
  if (bandName && text.toLowerCase().startsWith(`${bandName.trim().toLowerCase()} `)) return headingOf(text.slice(bandName.trim().length).replace(/^['’]s?\s/, ""));
  const year = /\b((?:19|20)\d\d)\b/.exec(text);
  // The first row of a table: "Date | Venue | City".
  const columns = text.toLowerCase().split(/\s*[|,]\s*/);
  if (columns.length > 2 && columns.every((name) => Object.hasOwn(LABELS, name) || /^(?:state|region|country|address|status)$/.test(name))) return { section: "shows", year: null, month: null };
  const period = RE_PERIOD.exec(text);
  if (period && (period[1] || period[2])) return { section: "shows", year: toYear(period[2]), month: period[1] ? monthNumber(period[1]) : null };
  if (HEADING.test(text)) return { section: "shows", year: toYear(year?.[1]), month: null };
  const label = LABELS[text.toLowerCase()];
  if (label === "bio") return { section: "bio", year: null, month: null };
  if (label === "people") return { section: "people", year: null, month: null };
  if (label === "contact" || label === "social" || label === "site") return { section: "booking", year: null, month: null };
  return null;
}

const bulletless = (line: string) => line.replace(/^(?:\p{Extended_Pictographic}[\ufe0f\u200d]*\s*)+(?=[\p{L}\d])/u, "").replace(/^(?:[-*•·▪►»>–—]+\s+)*(?:\d{1,2}[.)](?=\s+\D|\s+\d{1,4}[-/.])\s+)?/, "").replace(/\*\*|__/g, "").trim();

function labelOf(line: string): { kind: LabelKind; value: string; name: string } | null {
  const hit = new RegExp(`^([A-Za-z][A-Za-z '’/-]{0,28}?)\\s*(?::|=|\\s${DASH}(?=\\s))\\s*(.*)$`).exec(line);
  if (!hit) return null;
  const name = hit[1]!.trim().toLowerCase().replace(/’/g, "'");
  const kind = Object.hasOwn(LABELS, name) ? LABELS[name]! : null;
  return kind ? { kind, value: hit[2]!.trim(), name } : null;
}

const webAddress = (link: string) => {
  const text = link.replace(/[.,;:!?'")\]]+$/, "");
  return /^https?:\/\//i.test(text) ? text : `https://${text}`;
};
const isVideo = (link: string) => /(?:^|[/.])(?:youtube\.com|youtu\.be|vimeo\.com)(?:\/|$)/i.test(link);

function numberIn(text: string): { value: string; range: boolean } | null {
  const hit = new RegExp(`(\\d[\\d,]*)(?:\\s*(?:${DASH}|to)\\s*(\\d[\\d,]*))?`).exec(text);
  return hit ? { value: String(Number(hit[1]!.replace(/,/g, ""))), range: Boolean(hit[2]) } : null;
}
const RANGE_FLAG = "Your text gives a range. We used the lower number. Check it.";

/** "Joe van der Berg", not "Find us" or "Music". */
const isName = (name: string) => !/^(?:music|merch|listen|find|follow|hear|book|bookings?|contact|watch|e-?mail|call|based|from|for|see|visit|write|more|tickets?|shows?|links?|website)\b/i.test(name) &&
  name.split(/\s+/).every((word) => /^["“”'‘(]?(?:[\p{Lu}\d]|(?:de|da|del|della|der|den|di|dos|du|la|le|van|von|ter|bin|al|el|jr|sr|y)\b)/u.test(word));

/** "Drums - TBA" is a seat without a person. */
const RE_OPEN_SEAT = /\b(?:tba|tbd|tbc|wanted|needed|vacant|open spot|looking for)\b/i;
function peopleIn(text: string, source: string): { people: PastedPerson[]; loose: string[] } {
  const people: PastedPerson[] = [];
  const loose: string[] = [];
  const list = (value: string) => value.split(/\s*(?:,|\/|&|\+|\band\b)\s*/i).map(tidy).filter(Boolean);
  // Commas inside brackets separate instruments, not people.
  const chunks = text.replace(/\(([^)]*)\)/g, (_, inner: string) => `(${inner.replace(/,/g, "/").replace(/\band\b|&/gi, "/")})`)
    .split(/\s*(?:[,;|]|\band\b|&)\s*/i).map((part) => part.trim()).filter(Boolean);
  for (const chunk of chunks) {
    const hit = new RegExp(`^([^(:]+?)\\s*(?:\\(([^)]*)\\)|(?::|\\s${DASH}|\\son\\b|\\splays\\b)\\s*(.+))$`, "i").exec(chunk);
    let name = tidy(hit?.[1] ?? chunk);
    let instruments = list(hit?.[2] ?? hit?.[3] ?? "");
    if (hit && INSTRUMENT.test(name) && !INSTRUMENT.test(instruments.join(" "))) [name, instruments] = [instruments.join(" "), list(name)];
    const plays = hit ? null : /^(\p{Lu}\S*(?:\s+\p{Lu}\S*){0,3})\s+(\p{Ll}.*)$/u.exec(name);
    if (plays && INSTRUMENT.test(plays[2]!) && !INSTRUMENT.test(plays[1]!)) { name = plays[1]!; instruments = list(plays[2]!); }
    // "Music on Spotify" is shaped like "Ana on drums".
    const wrongVerb = hit?.[3] !== undefined && /\s(?:on|plays)\s/i.test(chunk) && wordCount(name) < 2 && !INSTRUMENT.test(instruments.join(" "));
    if (!hit && INSTRUMENT.test(name) && !/^[A-Z][\w.'’-]+ [A-Z]/.test(name)) {
      if (people.length) people.at(-1)!.instruments.push(...list(name));
      else loose.push(chunk);
      continue;
    }
    if (!name || wrongVerb || RE_OPEN_SEAT.test(chunk) || !/^\p{Lu}/u.test(name) || !isName(name) || wordCount(name) > 5 || /(?<!\b[js]r)[.!?]$/i.test(name) && wordCount(name) > 2 || /\d/.test(name)) loose.push(chunk);
    else people.push({ name, instruments, source, flag: null });
  }
  return { people, loose };
}

export function parsePastedSetup(input: string, options: { today: string; bandName?: string; homeCity?: string | null }): PastedSetup {
  const out: PastedSetup = { facts: [], people: [], venues: [], shows: [], unused: [], headings: [] };
  const raw = input.replace(/\r\n?/g, "\n").replace(/[\u00a0\u2000-\u200a\u202f]/g, " ").replace(/[\u200b-\u200f\u2060\ufeff]/g, "").split("\n");
  let lines = joinSplitDates(raw.map((line) => columns(line.trim())));
  const towns = new Set(TOWNS);
  if (options.homeCity) towns.add(townKey(options.homeCity));
  // A town written with its state anywhere in the text is known everywhere in it.
  for (const line of lines) for (const hit of line.matchAll(/(?:^|[,@(|–—-]|\bin|\bfrom)\s*([A-Z][A-Za-z.'’]+(?: [A-Z][A-Za-z.'’]+){0,2}),\s*([A-Z]{2}|[A-Z][a-z]+(?: [A-Z][a-z]+)?)\b/g)) {
    if (regionCode(hit[2]!, true) && !VENUE_WORD.test(hit[1]!)) towns.add(townKey(hit[1]!));
  }
  const townSet: Set<string> = Object.assign(towns, { has: (key: string) => Set.prototype.has.call(towns, key) || isKnownMarketName(key) });
  const numeric = [...input.matchAll(/\b(\d{1,2})[/.](\d{1,2})[/.](?:\d{4}|\d{2})\b/g)].map((hit) => [Number(hit[1]), Number(hit[2])] as const);
  const ctx: DateContext = {
    dayFirst: numeric.some(([first, second]) => first > 12 && second <= 12) && !numeric.some(([first, second]) => first <= 12 && second > 12),
    year: null, month: null, last: null, newestFirst: false, weekdays: false
  };

  const ordered = datesFirst(lines, ctx, townSet, options.bandName);
  lines = ordered.lines;
  /** The line being read. */
  let now = 0;

  let section: Section = "none";
  /** Lines under the members heading that name people, and whether to ask about them. */
  let members = new Map<number, MemberLine>();
  let draft: Draft | null = null;
  const bio: string[] = [];
  let bioBreak = false;
  let run: string[] = [];

  const unused = (line: string, reason: string) => { out.unused.push({ line, reason }); };
  const why = (link: string | undefined) => link ? PASTE_REASONS.web : PASTE_REASONS.unclear;
  const fact = (key: PastedFactKey, value: string, source: string, flag: string | null = null) => {
    const clean = value.trim();
    if (!clean) return false;
    if (out.facts.some((row) => row.key === key)) { unused(source, PASTE_REASONS.repeat); return true; }
    out.facts.push({ key, value: clean, source, flag });
    return true;
  };
  const addBio = (line: string) => {
    const last = bio.at(-1);
    if (last === undefined) bio.push(line);
    else if (bioBreak) bio.push("", line);
    else if (last.length > 45 && !/[.!?:]$/.test(last) || /^\p{Ll}/u.test(line)) bio[bio.length - 1] = `${last} ${line}`;
    else bio.push(line);
    bioBreak = false;
  };
  /** Plain lines before any heading are a bio only when together they read as sentences. */
  const endRun = () => {
    if (options.bandName && run.length > 1 && townKey(run[0]!) === townKey(options.bandName)) unused(run.shift()!, PASTE_REASONS.name);
    if (!run.length) return;
    if (isProse(run.join(" "))) { bioBreak = bio.length > 0; run.forEach(addBio); bioBreak = true; }
    else for (const line of run) {
      unused(line, options.bandName && townKey(line) === townKey(options.bandName) ? PASTE_REASONS.name : PASTE_REASONS.unclear);
    }
    run = [];
  };
  const endShow = () => {
    if (!draft) return;
    finishShow(out, draft, options.today);
    draft = null;
  };
  const startShow = (line: string, date: DateRead | null) => {
    endShow();
    draft = newDraft();
    draft.lines.push(line);
    if (date && ordered.unsure.has(now)) date = { ...date, flag: [date.flag, PASTE_WHICH_PLACE].filter(Boolean).join(" ") };
    draft.date = date;
    if (date?.keep) draft.notes.push(tidy(date.keep));
    return draft;
  };
  const people = (text: string, source: string, unsure: string | null = null) => {
    const found = peopleIn(text, source);
    for (const person of found.people) {
      if (out.people.some((row) => townKey(row.name) === townKey(person.name))) unused(source, PASTE_REASONS.repeat);
      else if (out.people.length >= PASTE_MAX_PEOPLE) unused(source, PASTE_REASONS.tooManyPeople);
      else {
        const plays = person.instruments.join(" ");
        // "Lead Single - Dusty Road" has an instrument word and is no person.
        out.people.push({ ...person, flag: !INSTRUMENT.test(plays) ? unsure : onlyInstruments(plays) && !INSTRUMENT.test(person.name) ? null : PASTE_CHECK_PERSON });
      }
    }
    for (const chunk of found.loose) unused(chunk, PASTE_REASONS.unclear);
  };
  /** Pages often follow the names with links, a contact or a town. Only names become people. */
  const peopleLine = (text: string, bare: string, link: string | undefined, line: string, at: number) => {
    const from = /^(?:[Ww]e(?:['’]re| are) )?(?:[Bb]ased (?:out )?(?:in|of)|[Hh]ailing from|[Ff]rom|[Oo]ut of)\s+(\p{Lu}.*)$/u.exec(bare);
    if (from) { home(from[1]!, line, "We read this as your home town. Check it."); return; }
    const contact = hasContact(text);
    if (link || contact) {
      const found = peopleIn(bare, line);
      if (!found.people.length || found.loose.length || !found.people.every((person) => INSTRUMENT.test(person.instruments.join(" ")))) {
        unused(line, link ? PASTE_REASONS.web : PASTE_REASONS.contact);
        return;
      }
    }
    const member = members.get(at);
    if (!member) { unused(line, PASTE_REASONS.unclear); return; }
    if (!member.text) return;
    people(member.text, member.source, PASTE_CHECK_PERSON);
    if (member.rest) unused(member.rest, PASTE_REASONS.unclear);
  };
  /** Whether the lines around this one, up to a blank line, describe a show. */
  const showLabelNear = (at: number) => {
    for (const step of [-1, 1]) for (let i = at + step, seen = 0; lines[i] && seen < 6; i += step, seen++) {
      if (["date", "venue", "event", "doors"].includes(labelOf(lines[i]!)?.kind ?? "")) return true;
    }
    return false;
  };
  const home = (value: string, source: string, flag: string | null = null) => {
    const found = cityAndState(value, townSet);
    const city = tidy(found?.city ?? (found ? "" : value));
    if (!city || wordCount(city) > 4) { unused(source, PASTE_REASONS.unclear); return; }
    if (fact("homeCity", city, source, flag) && found && !out.facts.some((row) => row.key === "homeRegion")) fact("homeRegion", found.region, source, flag);
  };

  for (const [at, line] of lines.entries()) {
    now = at;
    if (ordered.starts.has(at)) endShow();
    if (!line) { endRun(); if (bio.length) bioBreak = true; continue; }
    if (line.length > MAX_LINE) {
      if (section === "bio") addBio(line);
      else if (section === "none") run.push(line);
      else if (!bio.length) { endShow(); addBio(line); }
      else unused(line, PASTE_REASONS.unclear);
      continue;
    }
    const text = bulletless(line);
    if (!text) { out.headings.push(line); continue; }

    const heading = headingOf(text, options.bandName);
    // "2027" or "March" under a date-only line would be odd, so a period always starts a new part of the list.
    if (heading) {
      endRun(); endShow();
      out.headings.push(line);
      section = heading.section;
      if (section === "people") members = readMembers(lines, at + 1);
      if (heading.year !== null || heading.month === null) ctx.year = heading.year;
      // "December 2026" and then "January": the list does not say which year January is in.
      else if (ctx.month !== null && heading.month < ctx.month) ctx.year = null;
      ctx.month = heading.month;
      ctx.last = heading.month;
      ctx.newestFirst = ctx.weekdays = false;
      continue;
    }

    if (section === "people" && (ENDS_MEMBERS.test(titleText(text)) || ENDS_MEMBERS.test(text.split(":")[0]!.trim()) && !labelOf(text))) {
      section = "other";
      if (/:\s*\S/.test(text)) unused(line, PASTE_REASONS.unclear); else out.headings.push(line);
      continue;
    }

    const label = labelOf(text);
    // "Location: Tulsa" is the band's home until a show has started.
    if (label?.kind === "location") label.kind = section === "shows" || draft ? "venue" : "home";
    // "VENUE: Harbor Hall" and then "WHERE: Tulsa, OK".
    if (label?.kind === "venue" && label.name !== "venue" && townOnly(label.value, townSet)) label.kind = "city";
    const link = linksIn(text)[0];
    // A fact sheet says "City: Tulsa, OK" about the band. A show says it next to a date or a venue.
    if (label?.kind === "city" && !draft && section !== "shows" && !showLabelNear(at)) {
      endRun();
      home(label.value, line, "We read this as your home town. Check it.");
      continue;
    }
    // "Music: 8pm" is a start time. "Music: https://..." is a link.
    if (label?.name === "music" && section !== "bio" && !/\d/.test(label.value.replace(URL_TEXT, ""))) {
      endRun();
      if (label.value) unused(line, why(link)); else out.headings.push(line);
      continue;
    }
    if (label && !(section === "bio" && ["name", "event", "extra", "time", "doors", "date", "venue", "city", "shows"].includes(label.kind))) {
      const { kind, value } = label;
      const inShow = ["date", "venue", "city", "time", "doors", "extra", "event"].includes(kind);
      if (inShow) {
        endRun();
        section = "shows";
        if (kind === "date") {
          const date = readDate(value, ctx);
          const open = draft as Draft | null;
          const current: Draft = open && !open.date && !ordered.leads.has(now) ? open : startShow(line, null);
          if (current.lines.at(-1) !== line) current.lines.push(line);
          current.date = date ?? { index: 0, length: 0, day: null, monthDay: null, keep: value ? `Date on your list: ${value}` : null, flag: "We could not read this date, so it is blank." };
          if (current.date.keep) current.notes.push(tidy(current.date.keep));
          if (date) addPlace(current, readShowText(current, cutOut(value, date)), townSet);
          continue;
        }
        const open = draft as Draft | null;
        const taken = !open || (kind === "venue" || kind === "event") && Boolean(open.place.venue && kind === "venue" || open.place.title && kind === "event");
        const current: Draft = taken ? startShow(line, null) : open;
        if (current.lines.at(-1) !== line) current.lines.push(line);
        if (kind === "event") current.place.title = tidy(value) || null;
        else if (kind === "city") {
          const found = cityAndState(value, townSet);
          current.place.city ??= found?.city ?? (tidy(value) || null);
          current.place.region ??= found?.region ?? null;
        } else if (kind === "time" || kind === "doors") {
          const rest = readShowText(current, `${kind === "doors" ? "doors" : "show"} ${value}`);
          const left = tidy(rest.replace(/^(?:doors|show)\b/i, ""));
          if (left) current.notes.push(left);
        } else if (kind === "extra") current.notes.push(tidy(`${label.name}: ${value}`));
        else addPlace(current, readShowText(current, value), townSet);
        continue;
      }
      else {
        endRun(); endShow();
        if (kind === "genres") { if (!fact("genres", value.split(/\s*(?:[,/;|]|\band\b|\s&\s)\s*/i).map(tidy).filter(Boolean).join(", "), line)) unused(line, PASTE_REASONS.unclear); }
        else if (kind === "home") home(value, line);
        else if (kind === "people") { if (value) people(value, line); else { section = "people"; members = readMembers(lines, at + 1); out.headings.push(line); } }
        else if (kind === "draw" || kind === "set" || kind === "capacity") { if (!numberFact(kind, value, line, fact)) unused(line, PASTE_REASONS.unclear); }
        else if (kind === "press" && link) fact("pressKitUrl", webAddress(link), line);
        else if (kind === "video" && link) fact("liveVideoUrl", webAddress(link), line);
        else if (kind === "social") unused(line, PASTE_REASONS.social);
        else if (kind === "site") unused(line, why(link));
        else if (kind === "contact") unused(line, PASTE_REASONS.contact);
        else if (kind === "name") unused(line, PASTE_REASONS.name);
        else if (kind === "bio") { section = "bio"; if (value) addBio(value); else out.headings.push(line); }
        else if (kind === "shows") { section = "shows"; handleShowLine(value || line, line); }
        else unused(line, why(link));
        continue;
      }
    }

    const withoutLink = tidy(text.replace(REACH, ""));
    if (!withoutLink || wordCount(withoutLink) <= 2 && !readDate(text, ctx) && (link || hasContact(text))) {
      endRun();
      if (link && isVideo(link)) fact("liveVideoUrl", webAddress(link), line);
      else unused(line, link ? PASTE_REASONS.web : PASTE_REASONS.contact);
      continue;
    }
    if (/^@[\w.]+$/.test(text)) { endRun(); unused(line, PASTE_REASONS.social); continue; }

    if (section === "shows") { handleShowLine(text, line); continue; }
    const date = readDate(text, ctx);
    if (date && (date.index === 0 || (date.day || date.monthDay) && placeBefore(text.slice(0, date.index), townSet)) && !datedSentence(cutOut(text, date))) {
      endRun();
      section = "shows";
      handleShowLine(text, line);
      continue;
    }
    if (section === "bio") addBio(text);
    else if (section === "people" && (members.has(at) || !isProse(text))) peopleLine(text, withoutLink, link, line, at);
    else if (section === "other") { if (!bio.length && wordCount(text) >= 20) addBio(text); else unused(line, PASTE_REASONS.unclear); }
    else if (section === "booking" && !isProse(text)) unused(line, hasContact(text) ? PASTE_REASONS.contact : why(link));
    else run.push(text);
  }
  endRun();
  endShow();

  /** Under a month heading, a number can start a day or a detail of the show above: its address or its hours. */
  function isDetail(text: string, open: Draft | null) {
    const day = /^(\d{1,2})(?:st|nd|rd|th)?(?!\w)/i.exec(text);
    if (!ctx.month || !day) return false;
    if (RE_CLOCK_LINE.test(text) && open && !open.time) return true;
    const place = cityAndState(text, townSet);
    if (RE_ADDRESS.test(text) || place && RE_ADDRESS.test(place.before)) return true;
    if (ctx.weekdays && place?.city && open?.place.venue && !open.place.city) return true;
    // "Sat 13" and then "5 Points Tavern".
    if (ctx.weekdays && open?.alone && !open.place.venue) return true;
    if (VENUE_WORD.test(text)) return false;
    if (ctx.weekdays) return true;
    // "13 Harbor Hall" and then "12 Elm, Tulsa, OK": days do not run backwards, so this is where Harbor Hall is.
    return Boolean(open?.place.venue && !open.place.city && place?.city && (open.alone || Number(day[1]) <= Number(open.date?.day?.slice(8) ?? open.date?.monthDay?.day ?? 0)));
  }

  /** Adds what another line says about the open show. */
  function join(open: Draft, more: Draft, line: string) {
    open.lines.push(line);
    if (!open.time && more.time) { open.time = more.time; open.timeFlag = more.timeFlag; }
    open.off ??= more.off;
    open.notes.push(...more.notes);
  }

  function handleShowLine(text: string, line: string) {
    const open = draft;
    if (RE_OTHER_DAY.test(text)) {
      if (open) { open.lines.push(line); open.notes.push(tidy(text)); } else unused(line, PASTE_REASONS.unclear);
      return;
    }
    const read = readDate(text, ctx, !isDetail(text, open));
    if (read && ctx.month && RE_STARTS_WEEKDAY.test(text)) ctx.weekdays = true;
    if (open && RE_TBA.test(text)) { open.lines.push(line); return; }
    const date = read && (read.day || read.monthDay || read.keep || !RE_MORE_SHOWS.test(text)) ? read : null;
    const rest = date ? cutOut(text, date) : text;
    if (date ? datedSentence(rest) : isProse(text)) {
      if (!date && !bio.length && wordCount(text) >= 20) { endShow(); addBio(text); } else unused(line, PASTE_REASONS.unclear);
      return;
    }
    // "Sat 6 - Harbor Hall" and then "7th Inning Grill": a number without its weekday may be a name.
    if (date && (ctx.weekdays || RE_NO_DATE.test(text)) && RE_BARE_NUMBER.test(tidy(text.slice(date.index, date.index + date.length)))) ordered.unsure.add(now);
    if (date && RE_FREE_DAY.test(tidy(rest))) { endShow(); unused(line, PASTE_REASONS.unclear); return; }
    if (date && RE_MORE_DATES.test(rest)) date.flag = [date.flag, PASTE_MORE_DATES].filter(Boolean).join(" ");
    if (date) {
      if (open && !open.date && !ordered.leads.has(now)) {
        const probe = newDraft();
        // The place came first and its date is on the next line.
        if (!readShowText(probe, rest)) {
          open.date = date;
          open.alone = true;
          if (date.keep) open.notes.push(tidy(date.keep));
          join(open, probe, line);
          return;
        }
      }
      const current = startShow(line, date);
      const left = readShowText(current, rest);
      const titled = ordered.titled.has(now);
      current.stacked = current.alone = !left || titled;
      if (titled) current.place.title = tidy(left.replace(/^[\s|,]+|[\s|,]+$/g, "")) || null;
      else addPlace(current, left, townSet);
      return;
    }
    if (RE_MORE_SHOWS.test(text)) { unused(line, PASTE_REASONS.unclear); return; }
    if (NOISE.test(text)) { unused(line, PASTE_REASONS.button); return; }
    const probe = newDraft();
    const left = readShowText(probe, text);
    if (open) {
      const place = cityAndState(left, townSet);
      if (!place && RE_ADDRESS.test(left) && !left.split(",").slice(1).some((part) => VENUE_WORD.test(part))) {
        open.notes.push(`Address: ${left}`);
        join(open, probe, line);
        return;
      }
      if (open.stacked && open.place.venue && !open.place.title && !open.place.city && place?.before && place.city && !STREET.test(place.before) && (lines[now - 1] || !VENUE_WORD.test(open.place.venue))) {
        // Date, event, then the whole place on one line.
        open.stacked = false;
        join(open, probe, line);
        open.place.title = open.place.venue;
        open.place.venue = null;
        addPlace(open, left, townSet);
        return;
      }
      const townLine = place ? !place.before || STREET.test(place.before) : townSet.has(townKey(left));
      if (open.stacked && open.place.venue && !open.place.title && !open.place.city && left && !place && !townLine && wordCount(left) <= 6 && !/\?/.test(left)) {
        // Date, event, venue, town: one per line.
        const before = open.place.venue;
        open.stacked = false;
        join(open, probe, line);
        if (VENUE_WORD.test(before) && !VENUE_WORD.test(left)) open.notes.push(left);
        else { open.place.title = before; open.place.venue = null; addPlace(open, left, townSet); }
        return;
      }
      if (!left || !open.place.city && townLine || !open.place.venue && (!open.place.title || open.stacked)) {
        join(open, probe, line);
        addPlace(open, left, townSet);
        return;
      }
    }
    // No date anywhere. It is a show only if it clearly names a place.
    const place = left ? readPlace(left, townSet) : emptyPlace();
    const named = cityAndState(left, townSet);
    if (left && !/\?/.test(left) && wordCount(left) <= 14 && place.venue && (named || VENUE_WORD.test(place.venue) || /@/.test(text))) {
      const current = startShow(line, null);
      addPlace(current, readShowText(current, text), townSet);
      return;
    }
    unused(line, PASTE_REASONS.unclear);
  }

  if (bio.length) {
    const pitch = bio.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    out.facts.unshift({ key: "bookingPitch", value: pitch, source: "", flag: null });
    bioFacts(pitch, out, home, fact);
  }
  return out;
}

/** Tabs, a table's edges, stars and rows of dots stand between columns. */
function columns(line: string) {
  if (/^\|[\s|:-]*-[\s|:-]*\|$/.test(line)) return "";
  const text = line.replace(/\s*\t+\s*/g, " | ").replace(/^\|\s*(.*\|.*?)\s*\|$/, "$1").replace(/\s[★☆✦✩⭐→»]\ufe0f?\s/gu, " | ");
  return (text.match(/\s\.{3,}\s/g)?.length ?? 0) > 1 ? text.replace(/\s\.{3,}\s/g, " | ") : text;
}

/** Website copies often put the month, day and year on their own lines. */
function joinSplitDates(lines: string[]) {
  const out: string[] = [];
  const month = new RegExp(`^(?:${WEEKDAY}\\b\\.?,?\\s*)?${MONTH}\\.?$`, "i");
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;
    const next = lines[i + 1];
    if (next && month.test(line) && /^\d{1,2}(?:st|nd|rd|th)?,?$/i.test(next)) {
      line = `${line} ${next}`;
      i++;
      if (/^(?:19|20)\d\d$/.test(lines[i + 1] ?? "")) line = `${line} ${lines[++i]}`;
    }
    out.push(line);
  }
  return out;
}

/** By line. `unsure`: the list can be read both ways. `leads`: the place of this date follows it. `titled`: an event, not a place, stands beside the date. */
type Ordered = { lines: string[]; unsure: Set<number>; leads: Set<number>; titled: Set<number>; /** A new show begins here. */ starts: Set<number> };
/** What a line of a list is, before it is known which show it belongs to. "whole" has a date and more. A wall ends the list. */
type LineKind = "gap" | "date" | "detail" | "text" | "whole" | "label" | "wall";

/** Line by line, a date below its place looks like the next show. So each date first moves to the top of its show. */
function datesFirst(lines: string[], start: DateContext, towns: Set<string>, bandName?: string): Ordered {
  const texts = lines.map((line) => line.length > MAX_LINE ? "" : bulletless(line));
  const details = (text: string) => NOISE.test(text) ? "" : readShowText(newDraft(), text);
  const names = (at: number) => {
    const left = details(texts[at]!);
    const place = cityAndState(left, towns);
    const town = place ? !place.before : towns.has(townKey(left));
    const street = place ? STREET.test(place.before) : RE_ADDRESS.test(left);
    return { full: Boolean(place?.before && place.city), town, street, city: townKey(place?.city ?? left), any: Boolean(place) || town || VENUE_WORD.test(left) };
  };
  let month: number | null = null;
  const kinds: LineKind[] = [];
  /** The labels of labelled lines, the days of bare numbers, and the lines that end a list for good. */
  const labels = new Map<number, LabelKind>();
  const bare = new Map<number, number>();
  const read = new Map<number, DateRead>();
  const ends = new Set<number>();
  /** Under this month heading, days carry their weekday. */
  let weekdays = false;
  const dateIn = (text: string) => readDate(text, { ...start, month, last: null, newestFirst: false },
    !(RE_ADDRESS.test(text) || RE_CLOCK_LINE.test(text) || weekdays && !RE_STARTS_WEEKDAY.test(text)));
  for (const [at, text] of texts.entries()) {
    if (!lines[at]) { kinds.push("gap"); continue; }
    const heading = text ? headingOf(text, bandName) : null;
    if (heading) {
      month = heading.month;
      weekdays = false;
      if (month) for (let i = at + 1; i < texts.length && !(texts[i] && headingOf(texts[i]!, bandName)); i++) if (RE_STARTS_WEEKDAY.test(texts[i]!) && dateIn(texts[i]!)) { weekdays = true; break; }
    }
    if (!text || heading || /:$/.test(text) || bandName && townKey(text) === townKey(bandName)) { kinds.push("wall"); ends.add(at); continue; }
    if (RE_OTHER_DAY.test(text)) { kinds.push("detail"); continue; }
    const label = labelOf(text);
    if (label) {
      labels.set(at, label.kind);
      if (["shows", "people", "bio", "name", "genres", "home"].includes(label.kind)) ends.add(at);
      const labelled = label.kind === "date" ? dateIn(label.value) : null;
      if (labelled && !details(cutOut(label.value, labelled))) kinds.push("date");
      else kinds.push(["time", "doors", "extra"].includes(label.kind) ? "detail" : ["date", "venue", "event", "city", "location"].includes(label.kind) ? "label" : "wall");
      continue;
    }
    if (linksIn(text).length && wordCount(text) < 3) { kinds.push("detail"); continue; }
    // "TBA" alone stands for the date only where its block has no other date, or below a place that is complete.
    const datedNear = (step: number) => { for (let i = at + step; lines[i]; i += step) if (dateIn(texts[i]!)) return true; return false; };
    const tba = RE_TBA.test(text) && (datedNear(-1) || datedNear(1));
    if (tba && kinds[at - 1] === "text" && (names(at - 1).full || names(at - 1).town)) { kinds.push("detail"); continue; }
    const date = tba ? null : dateIn(text);
    if (date) read.set(at, date);
    if (date && RE_BARE_NUMBER.test(tidy(text.slice(date.index, date.index + date.length)))) bare.set(at, Number.parseInt(text.slice(date.index), 10));
    if (RE_MORE_SHOWS.test(text) && !(date?.day || date?.monthDay || date?.keep)) { kinds.push("wall"); continue; }
    if (date) kinds.push(details(cutOut(text, date)) ? datedSentence(cutOut(text, date)) || isProse(text) ? "wall" : "whole" : "date");
    else kinds.push(isProse(text) ? "wall" : details(text) ? "text" : "detail");
  }

  const order = lines.map((_, at) => at);
  const unsure = new Set<number>();
  const move = (from: number, before: number) => {
    if (from === before) return;
    order.splice(order.indexOf(from), 1);
    order.splice(order.indexOf(before), 0, from);
  };
  /** "April 9, 2027 - Album release": what stands beside the date is not where it is. */
  const eventOnly = (at: number) => {
    const date = read.get(at);
    if (!date?.day && !date?.monthDay || placeIn(cutOut(texts[at]!, date))) return false;
    const next = kinds[at + 1] === "detail" ? at + 2 : at + 1;
    return kinds[next] !== "text" || !names(next).town && !names(next).street;
  };
  const placeIn = (text: string) => { const left = details(text); return Boolean(cityAndState(left, towns)) || towns.has(townKey(tidy(left))) || VENUE_WORD.test(left); };
  /** One group: a block between blank lines, or the whole list when blank lines do not separate shows. */
  const arrange = (group: number[], near: number[], changes = false) => {
    if (group.some((at) => kinds[at] === "label")) return;
    // A line with its own date and place is a show by itself. A list that changes its style there is not certain.
    const cut = group.findIndex((at) => kinds[at] === "whole" && !eventOnly(at));
    if (cut >= 0) {
      const rest = group.slice(cut + 1);
      while (rest.length && (names(rest[0]!).town || names(rest[0]!).street || kinds[rest[0]!] === "detail")) rest.shift();
      for (const part of [group.slice(0, cut), rest]) arrange(part, part, true);
      return;
    }
    const dates = group.filter((at) => kinds[at] === "date" || kinds[at] === "whole");
    if (!dates.length) return;
    const between = (from: number | undefined, to: number | undefined) => group.filter((at) => kinds[at] === "text" && (from === undefined || at > from) && (to === undefined || at < to));
    /** The lines above a date that belong to it, not to a show without a date before it. */
    const own = (run: number[]) => {
      let cut = run.length - 1;
      while (cut > 0 && !group.some((at) => kinds[at] === "detail" && at > run[cut - 1]! && at < run[cut]!)) cut--;
      const rest = run.slice(Math.max(cut, 0));
      const ends = rest.map((at, index) => ({ index, ...names(at) })).filter((row) => row.full || row.town);
      const [earlier, last] = ends.slice(-2);
      return earlier && last && (!last.street || last.city !== earlier.city) ? rest.slice(earlier.index + 1) : rest;
    };
    const size = dates.length > 1 ? own(between(dates[0], dates[1])).length : 0;
    const above = between(undefined, dates[0]);
    const below = between(dates.at(-1), undefined);
    if (!above.length) return;
    if (changes) for (const at of dates) unsure.add(at);
    const first = own(size ? above.slice(-size) : above.filter((at) => near.includes(at)).slice(-4));
    const aboveNames = first.some((at) => names(at).any);
    const belowNames = below.some((at) => names(at).any);
    // Venue, date, town: the date stands inside its show.
    const step = dates.length > 1 ? between(dates[0], dates[1]).length : 0;
    const over = step - below.length;
    if (below.length && above.length && over > 0 && dates.every((date, index) => { const next = between(date, dates[index + 1]); return next.length > 0 && (names(next[0]!).town || names(next[0]!).street); }) &&
      below.every((at) => names(at).town || names(at).street)) {
      const even = over <= above.length && dates.every((date, index) => between(date, dates[index + 1]).length === (index === dates.length - 1 ? below.length : step));
      // Uneven groups: a show in between has no date of its own.
      if (!even) for (const at of dates) unsure.add(at);
      dates.forEach((date, index) => move(date, (index ? between(dates[index - 1], date) : above).slice(even ? -over : -1)[0]!));
      return;
    }
    let placeFirst = aboveNames;
    let clear = true;
    if (dates.length === 1) {
      const towns = [...above, ...below].filter((at) => names(at).town || names(at).full);
      // "Harbor Hall, Tulsa" and then "12 Main Street, Tulsa" are one place.
      const places = towns.filter((at, index) => !index || names(at).full && !names(at).street || names(at).city !== names(towns[index - 1]!).city || at > dates[0]! && towns[index - 1]! < dates[0]!);
      const tba = (from: number, to: number) => group.some((at) => at > from && at < to && RE_TBA.test(texts[at]!));
      placeFirst = !below.length || (aboveNames || !below.some((at) => VENUE_WORD.test(texts[at]!))) && !below.some((at) => names(at).full && !names(at).street);
      if (places.length > 1) {
        // Two places and one date. A "TBA" shows on which side of its place a date stands.
        const top = tba(-1, places[0]!), end = tba(places.at(-1)!, Infinity);
        placeFirst = !top && first.some((at) => names(at).full || names(at).town);
        clear = top || end && placeFirst;
      } else clear = !below.length || !aboveNames || placeFirst || !below.some((at) => names(at).full);
    }
    else if (!below.length) { placeFirst = true; clear = aboveNames || !between(dates[0], dates[1]).some((at) => names(at).any); }
    else if (aboveNames === belowNames) { placeFirst = first.length === size && below.length !== size; clear = false; }
    // A town right below the date may end a place that began above it.
    if (!placeFirst && step && step !== below.length && names(between(dates[0], dates[1])[0]!).town) clear = false;
    if (!clear) for (const at of dates) unsure.add(at);
    if (!placeFirst) return;
    dates.forEach((date, index) => {
      const lead = index ? own(between(dates[index - 1], date)) : first;
      if (lead.length) move(date, lead[0]!);
    });
  };
  type Unit = { at: number; any: boolean; full: boolean; city: string | null; town: boolean };
  type Token = Unit & { kind: "date" | "whole" | "place" | "town" | "tba"; block: number; street: boolean; titled: boolean };
  const tokensAt = (at: number, block: number): Token[] => {
    const token = tokenAt(at, block);
    if (token?.kind !== "whole") return token ? [token] : [];
    const beside = details(cutOut(texts[at]!, read.get(at)!));
    // "Sat 9/11 - Buffalo, NY": the date and the town of a venue on the next line or the line before.
    return townOnly(beside, towns) ? [{ ...token, kind: "date" }, { ...token, kind: "town", any: true, town: true, city: townKey(cityAndState(beside, towns)?.city ?? beside) }] : [token];
  };
  const tokenAt = (at: number, block: number): Token | null => {
    const kind = kinds[at]!, name = labels.get(at);
    const token = (is: Token["kind"], rest: Partial<Token> = {}): Token => ({ at, kind: is, block, any: false, full: false, city: null, town: false, street: false, titled: false, ...rest });
    if (RE_TBA.test(texts[at]!)) return token("tba");
    if (kind === "date" || kind === "label" && name === "date") return token("date");
    if (kind === "whole") {
      const beside = cutOut(texts[at]!, read.get(at)!);
      // "April 9, 2027 - Album release" is a date line. "April 9, 2027 - Mickey's" is a show by itself.
      const any = placeIn(beside);
      return token(!any && EVENT_WORD.test(beside) ? "date" : "whole", { any, titled: !any, city: cityAndState(details(beside), towns)?.city?.toLowerCase() ?? null });
    }
    if (kind !== "text" && !(kind === "label" && ["venue", "location", "city"].includes(name!))) return null;
    const left = details(kind === "label" ? labelOf(texts[at]!)!.value : texts[at]!);
    const place = cityAndState(left, towns), known = towns.has(townKey(left));
    const street = place ? STREET.test(place.before) : RE_ADDRESS.test(left);
    const town = name === "city" || kind === "label" && name === "venue" && labelOf(texts[at]!)!.name !== "venue" && townOnly(left, towns) || (place ? !place.before : known);
    return token(town || street ? "town" : "place", { any: Boolean(place) || known || VENUE_WORD.test(left) || name === "venue", full: Boolean(place?.before && place.city) && !street, city: place?.city ? townKey(place.city) : town ? townKey(left) : null, street });
  };
  /** Name, street and town lines that make one place. */
  const placesIn = (tokens: Token[]) => {
    const places: Unit[] = [];
    for (const token of tokens) {
      const last = places.at(-1);
      if (token.kind === "town") {
        if (last && (!last.city || !token.city || last.city === token.city)) { last.city ??= token.city; last.any = true; }
        else places.push({ ...token, town: true });
      } else if (last?.town && !token.full) { last.town = false; last.any = true; }
      else places.push({ ...token });
    }
    return places;
  };
  /** Which place each date belongs to when the lines follow one order from start to end. Null: they do not. */
  const pairUp = (tokens: Token[]): { placeFirst: boolean; rows: { date: number; places: Unit[]; sure: boolean }[] } | null => {
    const dates = tokens.flatMap((token, index) => token.kind === "date" ? [index] : []);
    const part = (from: number, to: number) => tokens.slice(from, to);
    const above = part(0, dates[0]!), below = part(dates.at(-1)! + 1, tokens.length);
    if (above.length && below.length) {
      // Venue, date, town.
      const inside = tokens.length === dates.length * 3 && dates.every((at, index) => at === index * 3 + 1 && tokens[at - 1]!.kind === "place" && !tokens[at - 1]!.full && tokens[at + 1]!.kind === "town") ||
        dates.length > 0 && dates.every((at, index) => tokens[at - 1]?.kind === "place" && !tokens[at - 1]!.full && tokens[at + 1]?.kind === "town" && placesIn(part(at + 1, index === dates.length - 1 ? tokens.length : dates[index + 1]! - 1)).length === 1) && dates[0] === 1;
      return inside ? { placeFirst: true, rows: dates.map((at) => ({ date: tokens[at]!.at, places: [tokens[at - 1]!], sure: true })) } : null;
    }
    const placeFirst = above.length > 0;
    const groups = dates.map((at, index) => placesIn(placeFirst ? part(index ? dates[index - 1]! + 1 : 0, at) : part(at + 1, dates[index + 1] ?? tokens.length)));
    // An event and then its place, for every date.
    const events = groups.every((places) => places.length === 2 && !places[0]!.any && places[1]!.any) && groups.some((places) => EVENT_WORD.test(texts[places[0]!.at]!));
    const lone = dates.length === 1 && !groups[0]!.length;
    // A date at both ends: one of them has no place, and nothing says which.
    const open = !lone && !above.length && !below.length;
    return { placeFirst, rows: dates.map((at, index) => ({
      date: tokens[at]!.at, places: groups[index]!,
      sure: lone || !open && (events || groups[index]!.length === 1 && groups[index + (placeFirst ? 1 : -1)]?.length !== 0)
    })) };
  };
  const leads = new Set<number>(), starts = new Set<number>();
  /** A date on its own line counts as certain only in a list that is regular. Every other one asks. */
  const settle = (tokens: Token[], lines: number[]) => {
    const dates = tokens.filter((token) => token.kind === "date" || token.kind === "whole" || token.kind === "tba");
    if (!dates.length) { if (tokens[0]) starts.add(tokens[0].at); return; }
    const guess = () => { const group = lines.filter((at) => kinds[at] !== "wall" && kinds[at] !== "gap"); arrange(group, group); for (const token of dates) if (token.kind === "date") unsure.add(token.at); };
    if (tokens.some((token) => token.kind === "whole")) {
      const known = tokens.filter((token) => token.kind !== "tba");
      let sure = known[0]!.kind !== "place" || known.at(-1)!.kind !== "whole" || known.at(-1)!.any;
      const wholes = known.flatMap((token, index) => token.kind === "whole" ? [index] : []);
      for (const [index, from] of [-1, ...wholes].entries()) {
        const run = known.slice(from + 1, wholes[index] ?? known.length);
        const whole = from < 0 ? null : known[from]!;
        const first = run.findIndex((token) => token.kind === "date");
        const next = run.slice(0, first < 0 ? run.length : first).filter((token) => token.block === whole?.block);
        while (whole && next[0]?.kind === "town" && (next[0].street || !whole.city || !next[0].city || next[0].city === whole.city)) next.shift();
        // "March 13, 2027 - Mickey's" and then "Copper Room, Norman, OK": one show or two.
        if (whole && !whole.any && next.length) unsure.add(whole.at);
        if (whole) for (const place of placesIn(next)) starts.add(place.at);
        const pairs = first > 0 ? null : pairUp(run);
        if (first >= 0 && (!pairs?.rows.every((row) => row.sure) || run.some((token) => token.titled) && run.length > 1)) sure = false;
      }
      if (!sure) guess();
      return;
    }
    // "TBA" alone is a missing date where that makes the list regular.
    const readings = [tokens.map((token) => token.kind === "tba" ? { ...token, kind: "date" as const } : token), tokens.filter((token) => token.kind !== "tba")];
    const pairs = readings.map(pairUp);
    const found = pairs.find((pair) => pair?.rows.every((row) => row.sure)) ?? pairs[1];
    if (!found) { guess(); return; }
    const labelled = lines.some((at) => kinds[at] === "label");
    for (const row of found.rows) {
      if (!row.sure) unsure.add(row.date);
      // The other places beside this date are shows without a date.
      if (!(row.places.length === 2 && row.sure)) for (const place of found.placeFirst ? row.places.slice(0, -1) : row.places.slice(1)) starts.add(place.at);
      if (labelled) { if (!found.placeFirst) leads.add(row.date); continue; }
      if (found.placeFirst && row.places.length) move(row.date, (row.places.length === 2 && row.sure ? row.places[0]! : row.places.at(-1)!).at);
      leads.add(row.date);
      starts.add(row.date);
    }
  };
  for (let from = 0; from < kinds.length;) {
    if (ends.has(from)) { from++; continue; }
    let to = from;
    while (to < kinds.length && !ends.has(to)) to++;
    const blocks: number[][] = [[]];
    for (let at = from; at < to; at++) if (kinds[at] === "gap") blocks.push([]); else blocks.at(-1)!.push(at);
    const tokens = blocks.map((block, index) => block.flatMap((at) => tokensAt(at, index)));
    const dated = tokens.filter((block) => block.some((token) => token.kind === "date"));
    if (dated.some((block) => !block.some((token) => token.kind === "place" || token.kind === "town"))) settle(tokens.flat(), blocks.flat());
    else tokens.forEach((block, index) => settle(block, blocks[index]!));
    // Bare numbers under a month are days only while they count upwards and no other line writes its date in full.
    const numbers = [...bare].filter(([at]) => at >= from && at < to);
    if (numbers.some(([, day], index) => index > 0 && day < numbers[index - 1]![1]) || new Set(numbers.map(([at]) => kinds[at])).size > 1 || numbers.length && tokens.flat().some((token) => (token.kind === "date" || token.kind === "whole") && !bare.has(token.at))) for (const [at] of numbers) unsure.add(at);
    from = to;
  }
  const where = (test: (at: number, index: number) => boolean) => new Set(order.flatMap((at, index) => test(at, index) ? [index] : []));
  return {
    lines: order.map((at) => lines[at]!), unsure: where((at) => unsure.has(at)),
    titled: where((at, index) => {
      const next = order.slice(index + 1).find((later) => kinds[later] !== "detail");
      return kinds[at] === "whole" && next !== undefined && kinds[next] === "text" && names(next).full && !names(next).street && eventOnly(at);
    }),
    starts: where((at) => starts.has(at)),
    leads: where((at, index) => leads.has(at) || kinds[at] === "date" && kinds[order.slice(index + 1).find((next) => !["gap", "detail"].includes(kinds[next]!)) ?? -1] === "text")
  };
}

/** The block under a members heading. A line without an instrument counts only beside one that has it. Names alone end at a gap. */
function readMembers(lines: string[], from: number): Map<number, MemberLine> {
  type Row = MemberLine & { at: number; block: number; plays: boolean };
  const rows: Row[] = [];
  const keep = new Map<number, MemberLine>();
  let block = 0;
  for (let at = from; at < lines.length; at++) {
    const source = lines[at]!;
    const whole = source.length > MAX_LINE ? "" : bulletless(source);
    if (!source) { block++; continue; }
    if (!whole || headingOf(whole) || ENDS_MEMBERS.test(titleText(whole)) || ENDS_MEMBERS.test(whole.split(":")[0]!.trim())) break;
    if (labelOf(whole)) continue;
    const plain = tidy(whole.replace(REACH, "")).replace(/(?<!\b[JS]r)\.$/, "");
    const reads = (text: string) => {
      const found = peopleIn(text, source);
      const known = found.people.filter((person) => INSTRUMENT.test(person.instruments.join(" "))).length;
      return { known, all: known > 0 && known === found.people.length && !found.loose.length, bareName: found.people.length === 1 && !found.people[0]!.instruments.length && !found.loose.length };
    };
    // "Ana Reed - vocals. Ana started singing in church": the story after the instrument is not part of it.
    const story = /^([^.]{3,80})\.\s+(\p{Lu}.*)$/u.exec(plain);
    const cut = story && reads(story[1]!).all ? story : null;
    const text = cut ? cut[1]! : plain;
    const read = reads(text);
    const quoted = /^["“”'‘]\S+\s+\S+\s/.test(text);
    if (isProse(whole) && (quoted || !read.all)) continue;
    const above = rows.at(-1);
    // "Ana Reed" and then "Vocals, guitar".
    if (above && !above.plays && onlyInstruments(text) && reads(above.text).bareName && (above.block === block || above.block === block - 1)) {
      Object.assign(above, { text: `${above.text} (${text})`, source: `${above.source} / ${source}`, plays: true, block });
      keep.set(at, { text: "", source, rest: "" });
      continue;
    }
    rows.push({ at, block, text, source, rest: cut ? cut[2]! : "", plays: read.known > 0 && !quoted });
  }
  if (!rows.some((row) => row.plays)) {
    const single = new Set(rows.map((row) => row.block)).size === rows.length;
    for (const row of rows) if (single || row.block === rows[0]!.block) keep.set(row.at, row);
    return keep;
  }
  rows.forEach((row, index) => {
    const before = rows[index - 1];
    // "Kim Lee - theremin" right below a player, or a name between two players.
    if (row.plays || rows.slice(index + 1).some((later) => later.plays && later.block === row.block) ||
      before && before.block === row.block && keep.has(before.at) && !/\d/.test(row.text) && RE_OTHER_ROLE.test(row.text)) keep.set(row.at, row);
  });
  return keep;
}
type MemberLine = { text: string; source: string; /** Left over after the instrument. */ rest: string };
const RE_OTHER_ROLE = new RegExp(`^\\S+\\s+\\S.*?(?:\\s${DASH}\\s|\\().*\\p{Ll}`, "u");
const onlyInstruments = (text: string) => INSTRUMENT.test(text) &&
  !/[\p{L}\d]/u.test(text.replace(new RegExp(INSTRUMENT.source, "gi"), " ").replace(/\b(?:and|electric|acoustic|upright|double|slide|classical|all|other|main|co|player|string|\d+)\b/gi, " "));

function townOnly(text: string, towns: Set<string>) {
  const place = cityAndState(text, towns);
  return place ? !place.before && Boolean(place.city) : towns.has(townKey(text));
}

/** "Harbor Hall, Tulsa, OK - March 13, 2027": only a place stands before the date, not a sentence. */
function placeBefore(text: string, towns: Set<string>) {
  const place = tidy(text).replace(/\s(?:on|at)$/i, "");
  return wordCount(place) <= 12 && place.split(/[\s,]+/).every((word) => /^(?:[\p{Lu}\d&|@/(\u2010-\u2015-]|(?:of|the|and|at|on|in|de|la|el)$)/u.test(word)) &&
    (Boolean(cityAndState(place, towns)) || towns.has(townKey(place)) || VENUE_WORD.test(place));
}

const cutOut = (text: string, date: DateRead) => `${text.slice(0, date.index)} | ${text.slice(date.index + date.length)}`;
/** "March 14, 2019 was the day we met" starts with a date but is not a show. */
const datedSentence = (rest: string) => /^[\s|,]*(?:was|were|is|saw|marks?|marked|we|our|they|i|and|the band|will|came)\b/i.test(rest) && wordCount(rest) > 4;

function numberFact(kind: "draw" | "set" | "capacity", value: string, source: string, fact: (key: PastedFactKey, value: string, source: string, flag?: string | null) => boolean) {
  if (kind === "capacity") {
    const pair = new RegExp(`(\\d[\\d,]*)\\s*(?:${DASH}|to|and)\\s*(\\d[\\d,]*)`).exec(value);
    if (!pair) return false;
    return fact("targetCapacity", `${Number(pair[1]!.replace(/,/g, ""))} to ${Number(pair[2]!.replace(/,/g, ""))}`, source);
  }
  const found = numberIn(value);
  if (!found) return false;
  const minutes = kind === "set" && /\bhours?|hrs?\b/i.test(value) ? String(Number(found.value) * 60) : found.value;
  return fact(kind === "draw" ? "typicalDraw" : "setLengthMinutes", minutes, source, found.range ? RANGE_FLAG : null);
}

const FROM_BIO = "We found this in your bio. Check it.";

function bioFacts(pitch: string, out: PastedSetup, home: (value: string, source: string, flag?: string | null) => void,
  fact: (key: PastedFactKey, value: string, source: string, flag?: string | null) => boolean) {
  const missing = (key: PastedFactKey) => !out.facts.some((row) => row.key === key);
  const flat = pitch.slice(0, 4_000).replace(/\s+/g, " ");
  const sentence = (index: number) => {
    const start = Math.max(flat.lastIndexOf(". ", index) + 1, 0);
    const stop = flat.indexOf(". ", index);
    return flat.slice(start, stop < 0 ? undefined : stop + 1).trim().slice(0, 240);
  };
  if (missing("homeCity")) {
    const town = "([A-Z][\\w.'’]+(?: [A-Z][\\w.'’]+){0,2})";
    const from = new RegExp(`\\b(?:based (?:out )?(?:in|of)|hailing from|out of|from|[Bb]ased in|[Ff]rom)\\s+${town},\\s*([A-Z][A-Za-z.]*(?: [A-Z][a-z]+)?)`).exec(flat);
    const based = new RegExp(`\\b${town}(?:, ([A-Z][A-Za-z]+))?[- ]based\\b`).exec(flat);
    const hit = from ?? based;
    if (hit) {
      const region = hit[2] ? regionCode(hit[2], true) ?? regionCode(hit[2].split(/[. ]/)[0]!, true) : null;
      const city = hit[1]!.replace(/^(?:The|A|An)\s+/, "");
      if (region || TOWNS.has(townKey(city)) || isKnownMarketName(city)) home(region ? `${city}, ${region}` : city, sentence(hit.index), FROM_BIO);
    }
  }
  if (missing("genres")) {
    let text = flat.toLowerCase();
    const found: { genre: string; index: number }[] = [];
    for (const genre of GENRES) {
      const index = text.search(new RegExp(`(?<![\\w-])${genre.replace(/[-&]/g, (char) => char === "-" ? "[- ]" : char)}(?![\\w])`));
      // "house" and "soul" are ordinary words more often than genres.
      if (index < 0 || ["house", "soul", "latin", "pop"].includes(genre) && !/^[\w-]+(?:\s*(?:,|and|&|\/|-)|\s+(?:band|music|act|duo|trio|group|quartet))/.test(text.slice(index))) continue;
      found.push({ genre, index });
      text = `${text.slice(0, index)}${" ".repeat(genre.length)}${text.slice(index + genre.length)}`;
    }
    if (found.length) {
      found.sort((a, b) => a.index - b.index);
      fact("genres", found.slice(0, 6).map((row) => row.genre).join(", "), sentence(found[0]!.index), FROM_BIO);
    }
  }
  const numbers = [
    ["draw", "typicalDraw", /\b(?:draws?|drawing|draw of|brings?|bringing|pulls?|pulling)\b[^.\d]{0,30}\d[\d,]*(?:\s*(?:-|–|to)\s*\d[\d,]*)?\+?\s*(?:people|fans|heads|locally|a night|per show|at home)/i],
    ["set", "setLengthMinutes", /\b\d{2,3}(?:\s*(?:-|–|to)\s*\d{2,3})?[- ]min(?:ute)?s?\s+(?:\w+\s+)?sets?\b/i],
    ["capacity", "targetCapacity", /\b(?:rooms?|venues?|clubs?)\b[^.\d]{0,25}\d[\d,]*\s*(?:-|–|to|and)\s*\d[\d,]*(?:\s*(?:cap|people|seats))?|\b\d[\d,]*\s*(?:-|–|to)\s*\d[\d,]*[- ](?:cap(?:acity)?|seat|person)\b/i]
  ] as const;
  for (const [kind, key, pattern] of numbers) {
    const hit = missing(key) && pattern.exec(flat);
    if (hit) numberFact(kind, hit[0], sentence(hit.index), (name, value, source, flag) => fact(name, value, source, flag ?? FROM_BIO));
  }
}

function finishShow(out: PastedSetup, draft: Draft, today: string) {
  const { place, date } = draft;
  const source = draft.lines.join(" / ");
  if (out.shows.length >= PASTE_MAX_SHOWS) { out.unused.push({ line: source, reason: PASTE_REASONS.tooMany }); return; }
  let venue: number | null = null;
  if (place.venue) {
    const name = place.venue;
    const same = out.venues.findIndex((row) => pastedVenueKey({ name: row.name, city: null }) === pastedVenueKey({ name, city: null }) &&
      (!row.city || !place.city || townKey(row.city) === townKey(place.city)));
    if (same >= 0) {
      const row = out.venues[same]!;
      if (!row.city && place.city) { row.city = place.city; row.region = place.region; row.flag = place.guess ? cityGuess(place.city) : null; }
      row.region ??= place.region;
      venue = same;
    } else {
      out.venues.push({
        name, city: place.city, region: place.region, source,
        flag: !place.city ? "No town on your list. Add it to save this venue." : place.guess ? cityGuess(place.city) : null
      });
      venue = out.venues.length - 1;
    }
  }
  const day = date?.day ?? null;
  const earlier = day ? out.shows.some((row) => row.day === day && row.venue === venue && row.time === draft.time && !row.leftOut && (venue !== null || row.title === place.title)) : false;
  out.shows.push({
    title: place.title, day, monthDay: date?.monthDay ?? null, time: draft.time, venue,
    city: venue === null ? [place.city, place.region].filter(Boolean).join(", ") || null : null,
    notes: [...new Set(draft.notes.map((note) => note.trim()).filter((note) => /[\p{L}\d]/u.test(note)))].join("\n"),
    source,
    flags: {
      date: date ? date.flag : "No date on your list, so it is blank.",
      time: draft.timeFlag,
      venue: venue === null ? "No venue on your list, so it is blank." : null
    },
    leftOut: draft.off ?? (day && day < today ? "This date has passed." : earlier ? "This show is on your list twice." : null)
  });
}
const cityGuess = (city: string) => `We read “${city}” as the town. Check it.`;
