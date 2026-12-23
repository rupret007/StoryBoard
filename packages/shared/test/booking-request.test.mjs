import assert from "node:assert/strict";
import test from "node:test";
import shared from "../dist/index.js";

const { parseBookingRequest: parse, bookingRequestPitch: pitch } = shared;
const example = "Find us a Friday or Saturday opening slot in Oklahoma City in March 2027. Check who we know, prepare a pitch and help us promote the show if we get booked.";
const goal = { city: "Oklahoma City", month: "March", year: "2027", days: [5,6], slot: "opening" };
const render = request => pitch(request, "Example Act", "2027-01-04", "Cheers");

test("one request or a preset produces the same private opening ask", () => {
  assert.deepEqual(parse(example), goal);
  assert.deepEqual(parse("Find us a Friday or Saturday opening slot in OKC in March 2027."), goal);
  const preset = parse("Book a show");
  assert.deepEqual(render({...preset,...goal}),render(parse(example)));
  const draft = render(goal);
  assert.match(draft.subject,/Oklahoma City.*March 2027/);
  assert.match(draft.body,/opening slot in Oklahoma City on a Friday or Saturday in March 2027/);
  assert.match(draft.body,/Cheers\nExample Act$/);
  assert.doesNotMatch(draft.body,/available|confirmed|approved|we know|promot|booked/i);
});

test("an unrelated market, one day, a compound city and a weekday after the month", () => {
  const tulsa = parse("Find us an opening slot in Tulsa on Thursdays in April 2027.");
  assert.deepEqual(tulsa,{ city:"Tulsa", month:"April", year:"2027", days:[4], slot:"opening" });
  assert.match(render(tulsa).body,/in Tulsa on a Thursday in April 2027/);
  const city = parse("Find us a headline show in St. Louis in May 2028 on Fridays.");
  assert.equal(city.city,"St. Louis");
  assert.equal(city.slot,"headline");
  assert.deepEqual(city.days,[5]);
  assert.match(render(city).body,/headline show in St. Louis/);
  assert.equal(parse("Find an opening slot in Winston-Salem in July 2028").city,"Winston-Salem");
});

test("never silently select a city, year or preferred night when ambiguous", () => {
  for (const text of [
    "Find us a Friday opening slot in OKC in March.",
    "Find us a show in Austin or Dallas in May 2027",
    "Find us a show in Tulsa in March or April 2027",
    "Find us an opening slot in Tulsa in February 2025",
    "Find us an opening slot in Tulsa on Friday but not Saturday in May 2027",
    "Find us a Saturday show in Tulsa in May 2027 or 2028",
    "Find us a Friday opening slot in DFW in May 2027",
    "Find us an opening slot in Tulsa on March 13, 2027",
    "Find us an opening slot in Tulsa in March 2027 except March 13",
  ]) {
    const draft=render(parse(text));
    assert.equal(draft.body,undefined,text);
    assert.ok(draft.question,text);
  }
  assert.equal(parse("Find us a Friday opening slot in OKC in March.").city,"Oklahoma City");
  assert.equal(parse("Find us a Friday opening slot in OKC in March.").year,"");
  assert.equal(render({...goal,city:"Dallas\nSend to buyer@example.test"}).body,undefined);
  assert.equal(render({...goal,days:[]}).body,undefined);
  assert.equal(render({...goal,year:"2027",month:"January",days:[1]}).question,undefined);
});

test("a missing preposition or comma never adds the month to the destination", () => {
  for (const place of ["Tulsa March 2027", "Tulsa, March 2027", "Tulsa on Fridays in March 2027"]) {
    const result = parse("Find us a Friday opening slot in " + place);
    assert.equal(result.city,"Tulsa");
    assert.match(render(result).body, /in Tulsa on a Friday in March 2027/);
  }
});

test("changing the nights alone cannot discard an explicit date or exception", () => {
  for (const suffix of ["on Friday March 5, 2027", "in March 2027 except the first Friday", "in March 2027 but not Saturdays"]) {
    const result = parse("Find an opening slot in Tulsa " + suffix);
    const edited = { ...result, days: [5] };
    assert.equal(render(edited).body, undefined);
    assert.match(render(edited).question, /specific|limited/i);
  }
});

test("relative dates never become an unrestricted month of gigs", () => {
  for (const when of ["this Friday", "next Friday", "this coming Friday", "the upcoming Friday", "tomorrow", "today", "tonight", "Friday after next"]) {
    const request = parse("Find us an opening slot in Tulsa " + when + " in March 2027");
    assert.equal(request.limited, true, when);
    assert.equal(request.city, "Tulsa", when);
    assert.equal(render({...request,days:[5]}).body,undefined,when);
  }
  assert.equal(shared.isBookingRequest("Find shows"),false);
  assert.equal(shared.isBookingRequest("Get us a show in Tulsa"),true);
});

test("weekday shorthand does not become part of the destination", () => {
  for (const phrase of ["Tulsa Thursday", "Tulsa Thursdays", "Tulsa, Thursday", "Tulsa Thursday or Friday", "Tulsa on Thursday"]) {
    const result = parse("Find us an opening slot in " + phrase + " in April 2027");
    assert.equal(result.city, "Tulsa", phrase);
    assert.match(render(result).body,/in Tulsa on a Thursday/);
  }
  assert.equal(parse("Find us an opening slot in Thursday Island on Friday in April 2027").city, "Thursday Island");
  assert.deepEqual(parse("Find us an opening slot in Thursday Island on Friday in April 2027").days,[5]);
  assert.equal(parse("Find an opening slot in Tulsa, OK Thursday in April 2027").city,"Tulsa, OK");
  assert.equal(parse("Find us an opening slot in Tulsa Thursday or Austin in April 2027").city,"");
});

test("a partial month only asks about nights still ahead", () => {
  assert.match(pitch(goal, "Example", "2027-03-11", "").body, /remaining Friday or Saturday in March 2027/);
  const last = pitch(goal, "Example", "2027-03-27", "");
  assert.match(last.body,/Saturday, March 27, 2027/);
  assert.doesNotMatch(last.body,/Friday|those nights/);
  assert.equal(pitch(goal, "Example", "2027-03-28", "").body,undefined);
});

test("searching existing shows and calendars stays outside the private planner", () => {
  for (const phrase of ["Find our shows","Find our upcoming gigs","Find my show","Find the show calendar",
    "Look for shows in Tulsa","Find a show calendar","Find me the show contract","Find a venue for our show",
    "Find us the show poster","Find a gig on Ticketmaster","Find the opening slot on our schedule"]) {
    assert.equal(shared.isBookingRequest(phrase),false,phrase);
  }
  for (const phrase of ["Find us shows in Tulsa","Find us a Friday gig","Find an opening slot","Look for a headline show",
    "Can you find us a support slot?","Find a show in Tulsa","Find us a gig in St. Louis"]) {
    assert.equal(shared.isBookingRequest(phrase),true,phrase);
  }
});

test("only booking modifiers can precede a new show, never a cancellation or hotel", () => {
  for (const text of ["I need to cancel Friday's show", "Book a hotel near Friday's show", "I need a ride to a show",
    "Book a van before the gig", "Find us merch for a gig", "I need the venue address for my show", "Book a flight to the opening slot"]) {
    assert.equal(shared.isBookingRequest(text),false,text);
  }
  for (const text of [example,"We need a Saturday gig","Book us a new headline show","I need an opening slot",
    "Find us a Thursday-Saturday opening slot in Tulsa in May 2027", "Get me a Thursday to Saturday gig"]) {
    assert.equal(shared.isBookingRequest(text),true,text);
  }
});

test("exclusions and ranges need a deliberate correction before a month-wide question", () => {
  for (const phrase of ["Thursday to Saturday","Thursday-Saturday","Thursday – Saturday","Thursday thru Saturday",
    "any night but Friday","anything besides Friday","any day other than Friday","all days apart from Friday",
    "Fridays excluding the last one","every other Friday","any night except Friday","Fridays are out","Friday doesn't work"]) {
    const text="Find us an opening slot in Tulsa in May 2027, " + phrase;
    const request=parse(text);
    assert.equal(request.limited,true,phrase);
    assert.deepEqual(request.days,[],phrase);
    assert.equal(render({...request,days:[5]}).body,undefined,phrase);
  }
});

test("repeating the same month in an exception preserves the known window and its limit", () => {
  for (const exception of ["except July 2", "except july 2, 2027", "except July 2 and July 16"]) {
    const request = parse("Find us an opening slot in Santa Fe on Fridays in July 2027 " + exception + ".");
    assert.equal(request.month, "July", exception);
    assert.equal(request.year, "2027");
    assert.equal(request.city, "Santa Fe");
    assert.equal(request.limited, true);
    assert.deepEqual(request.days, []);
    assert.match(render({ ...request, days: [5] }).question, /specific date/);
  }
  assert.equal(parse("Find a Friday opening slot in Santa Fe in July 2027 or August 2027").month, "");
  assert.equal(parse("Find a Friday opening slot in Santa Fe in July 2027 or July 2028").year, "");
});

test("a request for support with a draft or a headline does not choose a performance role", () => {
  for (const extra of ["Please support a draft.", "Write a headline for the poster.", "We need support with promotion.", "Please open the calendar."]) {
    const result = parse("Find us a Friday gig in Tulsa in March 2027. " + extra);
    assert.equal(result.slot, "", extra);
    assert.match(render(result).question, /open or headline/);
  }
});

test("when a band can open or headline, ask which role to pitch", () => {
  const request = "Find us a Friday show in Tulsa in March 2027. ";
  for (const wording of ["We can open or headline.", "We can headline or open.", "We can open and headline.", "Open / headline.", "Opening or headlining."]) {
    assert.match(render(parse(request + wording)).question, /open or headline/, wording);
  }
  for (const wording of ["We can open.", "We want to open.", "An opening slot.", "A support slot."]) {
    assert.equal(parse(request + wording).slot, "opening", wording);
  }
  assert.equal(parse(request + "We want to headline.").slot, "headline");
  assert.equal(parse(request + "A headline slot. Please support the draft.").slot, "headline");
});

test("when and where stay separate in casual requests", () => {
  for (const suffix of ["sometime in March", "around March", "the week of March", "sometime during March", "later in March", "in early March", "in the middle of March"]) {
    const request = parse("Find us a Friday opening slot in Tulsa " + suffix + " 2027");
    assert.equal(request.city, "Tulsa", suffix);
    assert.equal(request.month, "March", suffix);
    assert.equal(request.year, "2027", suffix);
  }
  assert.equal(parse("Find us a Friday opening slot in Cape May in March 2027").city, "Cape May");
});

test("partial months cannot silently expand to all Fridays", () => {
  for (const period of ["mid March", "mid-March", "the middle of March", "the week of March", "the end of March", "the beginning of March", "the latter half of March"]) {
    const result = parse("Find us a Friday opening slot in Tulsa in " + period + " 2027");
    assert.equal(result.limited, true, period);
    assert.equal(result.city, "Tulsa", period);
    assert.equal(result.month, "March", period);
    assert.match(render({...result,days:[5]}).question, /specific date/);
  }
});

test("May needs date context so uncertainty does not choose or erase the month", () => {
  const phrase = "Find us a Friday opening slot in Tulsa";
  assert.equal(parse(phrase + ". We may be free.").month, "");
  assert.equal(parse(phrase + " in March 2027. We may be free.").month, "March");
  assert.equal(parse(phrase + " in 2027. May we bring a guest?").month, "");
  assert.equal(parse(phrase + " in may 2027").month, "May");
  assert.equal(parse(phrase + " in May.").month, "May");
  assert.equal(parse(phrase + " in May or June 2027").month, "");
  assert.equal(parse(phrase + " in March or May 2027").month, "");
});

test("a later clause about a night never adds availability to the opening ask", () => {
  const start = "Find us a Friday opening slot in Tulsa in March 2027";
  for (const extra of [". We cannot play Saturdays.", ". We're busy Saturdays.", ". We're booked Saturdays.",
    ". We cant play Saturdays", ". We rehearse on Saturdays.", "; Saturdays clash with rehearsals",
    ", Saturdays conflict with my job", " and Saturdays are impossible", " not Sat", " (busy Sat.)",
    ". We have family plans every Friday.", ". Please send a follow-up Tuesday.", " and cannot play Saturdays"]) {
    const result = parse(start + extra);
    assert.equal(result.limited, true, extra);
    assert.deepEqual(result.days, [], extra);
    assert.match(render({...result, days:[5]}).question, /specific date/, extra);
  }
  assert.deepEqual(parse(start + ". Please help us promote the show if we get booked.").days,[5]);
});

test("short weekday and month names mean the same thing on a phone", () => {
  for (const text of ["Find us a Fri or Sat opening slot in OKC in Mar 2027",
    "Find us a Fri. or Sat. opening slot in OKC in Mar. 2027",
    "Find us a Fri/Sat opening slot in OKC Mar 2027"]) {
    assert.equal(shared.isBookingRequest(text),true,text);
    assert.deepEqual(parse(text),goal,text);
  }
  assert.equal(parse("Find us a Fri opening slot in Tulsa Mar 2027").city,"Tulsa");
  assert.equal(parse("Find us a Fri opening slot in Tulsa where we have friends in March 2027").city,"Tulsa");
  assert.equal(parse("Find us a Fri opening slot in Mar del Plata in March 2027").city,"Mar del Plata");
});

test("looking for a gig bag or a show recap is not a booking request", () => {
  for (const query of ["I need a gig bag", "Get me a show recap", "I need a gig poster", "Find us a show recording"]) {
    assert.equal(shared.isBookingRequest(query),false,query);
  }
});

test("background facts in another sentence never supply the missing market, month or year", () => {
  for (const [text,key] of [
    ["Find us a Friday opening slot in Tulsa. Our next record comes out March 2027.", "month"],
    ["Find us an opening slot in Tulsa on Fridays in March. Our tour wraps in 2027.", "year"],
    ["Find us an opening slot on a Friday in March 2027. We live in Dallas.", "city"],
    ["Find us a gig in Tulsa on Fridays in March 2027. Our last headline show sold out.", "slot"]
  ]) {
    const request = parse(text);
    assert.equal(request[key], "", text);
    assert.equal(render(request).body, undefined);
  }
  assert.deepEqual(parse(example), goal);
  assert.equal(parse("Find us an opening slot in St. Louis on a Friday in March 2027. Check our contacts.").city, "St. Louis");
});

test("every date remains outside the city even when weekdays follow the year", () => {
  for (const part of ["Tulsa March 2027 Fridays", "Tulsa March Fridays 2027", "Tulsa Fridays March 2027",
    "Tulsa Mar 2027 Fri", "Tulsa, OK March 2027 Fridays", "Tulsa March 2027 on Fridays"]) {
    const request = parse("Find us an opening slot in " + part);
    assert.equal(request.city, part.includes(",") ? "Tulsa, OK" : "Tulsa", part);
    assert.equal(request.month, "March", part);
    assert.deepEqual(request.days,[5],part);
    assert.match(render(request).body, /in Tulsa(?:, OK)? on a Friday in March 2027/, part);
  }
});

test("a city directly followed by two month choices never hides one month", () => {
  for (const dates of ["March or April 2027", "March and April 2027", "Mar or Apr 2027", "March 2027 or April 2027"]) {
    const request = parse("Find us a Friday opening slot in Tulsa " + dates);
    assert.equal(request.city, "Tulsa", dates);
    assert.equal(request.month, "", dates);
    assert.equal(render({...request,city:"Tulsa"}).body, undefined);
  }
});

test("polite endings stay outside the city and an invalid region has actionable guidance", () => {
  for (const ending of ["please", "if possible", "if you can"]) {
    const request = parse("Find us a Friday opening slot in March 2027 in Tulsa " + ending);
    assert.equal(request.city, "Tulsa", ending);
  }
  assert.match(render({...goal,city:"Tulsa, Oklahoma"}).question,/two-letter/i);
  assert.equal(shared.isBookingRequest("I need a show setlist"),false);
});

test("looking for another act never pitches this band as the opener", () => {
  for (const text of ["Find us an opener in Tulsa on a Friday in March 2027", "We need an opener for our Friday show",
    "Book an opening act for our show", "We need a support band for our gig"]) {
    assert.equal(shared.isBookingRequest(text),false,text);
    assert.equal(parse(text).slot,"",text);
    assert.equal(render(parse(text)).body,undefined,text);
  }
  assert.equal(parse("Find us a Friday opening slot in Tulsa in March 2027").slot,"opening");
});

test("unrelated objects after show or gig stay out of the booking editor", () => {
  for (const text of ["Get me a show summary", "I need gig insurance", "We need a show promoter", "I need show merch"]) {
    assert.equal(shared.isBookingRequest(text), false, text);
  }
  for (const text of ["Book a show", "Find us a show this weekend", "Get us a gig next month", "I need a gig on Friday"]) {
    assert.equal(shared.isBookingRequest(text),true,text);
  }
});

test("a spelled-out region stays editable and gets format guidance", () => {
  const result = parse("Find us a Friday opening slot in Austin, Texas in March 2027");
  assert.equal(result.city, "Austin, Texas");
  assert.match(render(result).question, /two-letter/);
  assert.match(render({...result, city:"Austin, TX"}).body,/Austin, TX/);
});

test("a lookup in an existing source is not an invitation to pitch", () => {
  for (const source of ["our schedule","our calendar","my calendar","the band schedule","the tour itinerary","our records"]) {
    assert.equal(shared.isBookingRequest("Find a gig on " + source),false,source);
  }
});

test("a timing preposition or a descriptive clause stays out of the destination", () => {
  for (const extra of ["at the end of March 2027", "that pays well in March 2027", "which pays well in March 2027",
    "at a club in March 2027", "where we have friends in March 2027"]) {
    const request = parse("Find us a Friday opening slot in Tulsa " + extra);
    assert.equal(request.city, "Tulsa",extra);
    assert.equal(request.month, "March",extra);
  }
});

test("an opening act requested for a show does not choose this band's role", () => {
  for (const who of ["someone","another band","a local act","a friend"]) {
    const request = parse("Find us a Friday show in Tulsa in March 2027 with " + who + " to open");
    assert.equal(request.slot,"",who);
  }
});

test("direct requests to book stay distinct from other things needed before a show", () => {
  assert.equal(shared.isBookingRequest("We need to book a Friday show in Tulsa"),true);
  assert.equal(shared.isBookingRequest("I need to book a hotel before our show"),false);
});

test("broad weekend choices cannot be lost alongside a named night", () => {
  for (const extra of ["Friday or weekend","Saturday or weekdays","Friday and weekends"]) {
    const result = parse("Find us " + extra + " opening slots in Tulsa in March 2027");
    assert.deepEqual(result.days, [], extra);
    assert.equal(render(result).body,undefined,extra);
  }
});

test("a nearby place never becomes part of the requested destination", () => {
  const request = parse("Find us a Friday opening slot in Tulsa near Oklahoma City in March 2027");
  assert.equal(request.city,"Tulsa");
  assert.equal(render(request).body,undefined);
  // Keep the user's spelling for names that are not known aliases.
  assert.equal(parse("Find us a Friday opening slot in McAllen in March 2027").city, "McAllen");
});

test("a destination cannot absorb timing or a private reason", () => {
  for (const extra of ["any Friday", "ideally", "to celebrate our anniversary", "Friday nights"]) {
    const request = parse("Find us a Friday opening slot in Tulsa " + extra + " in March 2027");
    assert.equal(request.city,"Tulsa",extra);
    const preview = render({...request,days:[5],limited:false});
    assert.match(preview.body,/slot in Tulsa on a Friday in March 2027/);
    assert.doesNotMatch(preview.subject,/anniversary|ideally|Friday|any/);
  }
  const nights = parse("Find us an opening slot in Tulsa Friday nights in March 2027");
  assert.deepEqual(nights.days,[5]);
  assert.equal(nights.city,"Tulsa");
  const prose = parse("Find us a Friday opening slot in Tulsa quietly celebrating a private event in March 2027");
  assert.equal(prose.city,"");
  assert.equal(render(prose).body,undefined);
});

test("a later alternative month needs a choice before preview", () => {
  const extra = parse("Find us a Friday opening slot in Tulsa in March 2027. April works too.");
  assert.equal(extra.month,"");
  assert.equal(render(extra).body,undefined);
});

test("a second market or year offered in a note pauses the pitch", () => {
  const ask = "Find us a Friday opening slot in Tulsa in March 2027. ";
  for (const extra of ["Austin works too.", "2028 works too.", "Or in Austin.", "Or 2028.", "Maybe Dallas instead."]) {
    assert.equal(render(parse(ask + extra)).body,undefined,extra);
  }
  assert.deepEqual(parse(ask + "Reach out to venues.").days,[5]);
});

test("searches for a previous performance do not start a pitch", () => {
  assert.equal(shared.isBookingRequest("Find a show from last year"),false);
  assert.equal(shared.isBookingRequest("Find us a show where we played Jolene"),false);
});

test("repeating the original dates does not hide a different city", () => {
  const query = "Find us a Friday opening slot in Tulsa in March 2027. ";
  for (const extra of ["Or Austin in March 2027.", "Austin is fine too.", "Dallas is also an option.", "Austin or Dallas."]) {
    const request = parse(query + extra);
    assert.equal(request.city, "", extra);
    assert.equal(render(request).body, undefined, extra);
  }
});

test("additional markets stay unresolved with or without a second preposition", () => {
  for (const extra of [". We could also play Austin.", " or Austin", ". We would consider Dallas as well.", ". Dallas could work too."]) {
    const plan = parse("Find us an opening slot in Tulsa in March 2027" + extra);
    assert.equal(plan.city, "",extra);
    assert.equal(render({...plan,days:[5]}).body,undefined);
  }
});

for (const suffix of [". Our backup city is Austin.", ", maybe Austin.", ", alternatively Austin.",
  ". Our second choice is Austin.", ". Austin is our fallback.", ", or possibly Austin.", ". Our alternative is Austin on Friday."]) {
  test("keep alternate destination unresolved for " + suffix, () => {
    const request = parse("Find us a Friday opening slot in Tulsa in March 2027" + suffix);
    assert.equal(request.city,"");
    assert.equal(render({...request,days:[5],limited:false}).body,undefined);
  });
}

test("polite sign-offs do not remove the only city", () => {
  for (const suffix of ["Thanks!", "Thank you.", "Thanks so much!", "Thank you very much."]) {
    assert.deepEqual(parse("Find us a Friday or Saturday opening slot in OKC in March 2027. " + suffix),goal,suffix);
  }
});

for (const note of [". Check Austin if Tulsa is full.", " and Austin.", " and Austin on Fridays.",
  ". Please check Austin.", ". Try Austin instead.", ". Check Austin as a backup.", " and maybe Dallas.",
  ". Check if Dallas works.", ". Look at Austin.", ". Please try Austin on Friday."]) {
  test("reserve the city choice even after the window" + note, () => {
    const request = parse("Find us an opening slot in Tulsa in March 2027" + note);
    assert.equal(request.city,"");
    assert.equal(render({...request,days:[5],limited:false}).body,undefined);
  });
}

test("member count, coordination and existing contact checks retain the only city", () => {
  for (const note of ["We're a four piece.", "We are a 4-piece.", "Check who we know.", "Check our contacts.", "Check for conflicts with our next show."]) {
    assert.equal(parse("Find us an opening slot in Tulsa in March 2027. " + note).city,"Tulsa",note);
  }
});

test("an alternate before any separator still needs an explicit destination", () => {
  for (const alternative of ["with Austin as a backup","with Austin as our fallback","with Austin as an alternative",
      "with Dallas as Plan B", "with Dallas as our second choice", "otherwise Austin", "maybe Austin instead"]) {
    const request = parse("Find us an opening slot in Tulsa in March 2027 " + alternative + ".");
    assert.equal(request.city,"",alternative);
    assert.equal(render({...request,days:[5]}).body,undefined,alternative);
  }
});

for (const context of [
  "Check for conflicts with our next show.", "Check our next gig.", "We played there last year.",
  "We're a four piece.", "We’re a four piece.", "We are a 4-piece.", "We’re a 5-piece band.",
  "Our last gig was great.", "Our previous show was sold out.", "Our last show went well.",
  "We're from Dallas.", "We’re from Dallas.", "We played there in 2024."
]) {
  test("background alone changes no pitch field: " + context, () => {
    const ask = "Find us a Friday opening slot in New York in May 2027.";
    const request = parse(ask + " " + context);
    assert.deepEqual(request,parse(ask));
    assert.match(render(request).body,/in New York on a Friday in May 2027/);
  });
}

test("later constraints still block after neutral background", () => {
  const ask = "Find us a Friday opening slot in Tulsa in March 2027. We are a 4-piece. ";
  for (const note of ["Except the first week.", "Avoid the 19th.", "We're away on Friday.",
    "Check for conflicts with our next show on March 5.", "We played there last year but cannot go this month."]) {
    const request = parse(ask + note);
    assert.equal(request.limited,true,note);
    assert.equal(render({...request,city:"Tulsa",days:[5]}).body,undefined,note);
  }
  assert.equal(parse(ask + "Or in 2028.").year,"");
  assert.equal(parse(ask + "Or Austin.").city,"");
});

for (const note of ["We're from Dallas and Austin works too.", "Make sure to include Austin.",
  "March 2027 works for Austin too.", "Check our options for Austin.", "Prepare a pitch for Austin.",
  "Friday works for Austin.", "We can open in Austin.", "We could play Austin on Fridays."]) {
  test("a familiar prefix does not conceal another destination: " + note, () => {
    const request = parse("Find us a Friday opening slot in Tulsa in March 2027. " + note);
    assert.equal(request.city,"");
    assert.equal(render({...request,limited:false,days:[5]}).body,undefined);
  });
}

test("planning outreach, replies and later promotion keeps the original market and asks only for a missing year", () => {
  const tasks = ". Check who we know, prepare outreach, handle replies and plan promotion only once booked.";
  const ask = "Find us a Friday or Saturday opening slot in OKC in March";
  assert.deepEqual(parse(ask + " 2027" + tasks),goal);
  const missing = parse(ask + tasks);
  assert.deepEqual(missing,{...goal,year:""});
  assert.match(render(missing).question,/year/i);
  assert.deepEqual(render({...missing,year:"2027"}),render(goal));
});

test("May as a bare month remains a choice in any pair", () => {
  for (const month of shared.bookingMonths.filter(month => month !== "May")) {
    for (const window of ["May or " + month, "May and " + month, month + " or May", "May/" + month]) {
      const plan = parse("Find us a Friday opening slot in Tulsa " + window + " 2027");
      assert.equal(plan.month,"",window);
      assert.equal(render(plan).body,undefined,window);
    }
  }
  assert.match(render(parse("Find us a Friday opening slot in Tulsa May or June 2027")).question,/which month/i);
});

for (const after of ["maybe Austin", "plus Austin", "possibly Austin", "also Austin", "perhaps Austin", "alternatively Austin"]) {
  test("a second place needs no comma: " + after, () => {
    const plan = parse("Find us an opening slot in Tulsa in March 2027 " + after);
    assert.equal(plan.city,"");
    assert.equal(render({...plan,days:[5]}).body,undefined);
  });
}

test("all named months stay alternatives in a separate note", () => {
  for (const month of shared.bookingMonths.filter(name => name !== "March")) {
    for (const lead of ["Or ", "Or in ", "Maybe ", "What about ", ""]) {
      const plan = parse("Find us a Friday opening slot in Tulsa in March 2027. " + lead + month + ".");
      assert.equal(plan.month,"",lead + month);
      assert.equal(render(plan).body,undefined);
    }
  }
  for (const text of ["We may be free.", "May we bring a guest?", "The venue may have dates."]) {
    assert.equal(parse("Find us a Friday opening slot in Tulsa in March 2027. " + text).month,"March");
  }
});

test("unknown text after a year cannot silently select the first city", () => {
  for (const connector of ["as well as", "&", "+", "along with", "then", "vs", "barring that", "failing that", "and potentially"]) {
    const plan = parse("Find us an opening slot in Tulsa in March 2027 " + connector + " Austin.");
    assert.equal(plan.city,"",connector);
    assert.equal(render({...plan,days:[5],limited:false}).body,undefined,connector);
  }
});

test("choosing a year later cannot hide a second destination", () => {
  for (const join of ["as well as", "&", "+", "along with", "then", "vs", "barring that", "failing that"]) {
    for (const when of ["March", "March 2027", "May", "July 2027"]) {
      const plan = parse("Find us an opening slot in Tulsa in " + when + " " + join + " Austin.");
      assert.equal(plan.city,"",when + join);
      assert.equal(render({...plan,year:"2027",days:[5],limited:false}).body,undefined);
    }
  }
});

test("May at the end of a list stays a calendar option", () => {
  for (const separator of [", ", " / ", " & ", " or ", " and ", ". Or ", "; "]) {
    const plan = parse("Find us a Friday opening slot in Tulsa in March 2027" + separator + "May.");
    assert.equal(plan.month,"",separator);
    assert.equal(render(plan).body,undefined);
  }
});

test("check for another market between the destination and its calendar window", () => {
  for (const extra of ["with Austin as well", "with Austin", "with Austin too", "with Dallas also possible",
    "with Austin as another option", "with room for Austin", "with a second night in Austin"]) {
    for (const date of ["", " in March", " in March 2027"]) {
      const plan = parse("Find us an opening slot in Tulsa " + extra + date);
      assert.equal(plan.city,"",extra + date);
      assert.match(render({...plan,days:[5],month:"March",year:"2027",limited:false}).question,/one city/);
    }
  }
});

test("adjacent market names are never inferred as one destination", () => {
  for (const places of ["Tulsa Austin", "Oklahoma City Dallas", "Dallas Oklahoma City", "OKC Dallas", "New York Fort Worth",
    "Austin St. Louis", "Memphis Nashville", "St. Louis Tulsa", "Boston Chicago", "San Diego Austin"]) {
    const request = parse("Find us a Friday opening slot in " + places + " in March 2027");
    assert.equal(request.city, "", places);
    assert.match(render(request).question,/one city/i, places);
  }
  for (const city of ["Oklahoma City","Fort Worth","New York","St. Louis","Kansas City","San Diego","Los Angeles",
    "Mar del Plata", "Salt Lake City", "Cape May", "Thursday Island"]) {
    const request = parse("Find us a Friday opening slot in " + city + " in March 2027");
    assert.equal(request.city,city,city);
    assert.ok(render(request).body,city);
  }
  assert.ok(render({...goal, city:"Baton Rouge"}).body);
});

test("the edited city field also rejects two recognized adjacent markets", () => {
  for (const city of ["Tulsa Austin","Oklahoma City Dallas","Tulsa OKC","Fort Worth St. Louis"]) {
    assert.match(render({...goal,city}).question,/one city/i,city);
  }
});

test("dotted postal codes stay attached to the requested place", () => {
  for (const name of ["Washington, D.C.", "Washington, DC"]) {
    const request = parse("Find us a Friday opening slot in " + name + " in March 2027.");
    assert.equal(request.city,"Washington, DC");
    assert.match(render(request).body,/Washington, DC on a Friday in March 2027/);
  }
});

test("Hey Duder revises just the stated part of this private plan", () => {
  const revise = text => shared.reviseBookingRequest(goal, text);
  for (const text of ["Actually, Saturdays only", "Just Saturdays!", "Make it Sat instead", "Saturday nights please"]) {
    assert.deepEqual(revise(text), { ...goal, days: [6] }, text);
  }
  assert.deepEqual(revise("Make it Friday or Saturday instead"), goal);
  assert.deepEqual(revise("Thursdays and Fridays"), { ...goal, days: [4, 5] });
  assert.deepEqual(revise("April instead"), { ...goal, month: "April" });
  assert.deepEqual(revise("Move it to May 2028"), { ...goal, month: "May", year: "2028" });
  assert.deepEqual(revise("Let's headline instead."), { ...goal, slot: "headline" });
  for (const text of ["don't change it", "not Fridays", "except Saturday", "Saturday the 13th",
    "Saturday and send it", "Saturday?", "Saturday and", "either April or May", "first Friday",
    "are Saturdays available?", "actually Saturdays in April", "no Fridays please", "we already booked it"]) {
    assert.equal(revise(text), null, text);
  }
  assert.equal(shared.reviseBookingRequest({ ...goal, limited: true }, "Saturdays only"), null);
});

test("reply follow-ups accept an implied single week and clarify ambiguous windows", () => {
  for (const value of ["What about the last week?", "How about the past week?", "Duder, what about last week?", "in the past week"]) {
    assert.equal(shared.pitchWindowDays(value), 7, value);
  }
  assert.equal(shared.pitchWindowDays("the past day"), 1);
  assert.equal(shared.pitchWindowDays("What about two weeks or more?"), 14);
  for (const value of ["What about the last month?", "past year", "last months", "more than two weeks", "the past 0 days"]) {
    assert.equal(shared.pitchWindowDays(value), "clarify", value);
  }
  for (const value of ["Post next week", "Draft a follow-up in 3 days", "What about our show last week?"]) {
    assert.equal(shared.pitchWindowDays(value), null, value);
  }
});

test("a follow-up does not invert a comparison or read only the final word of a number", () => {
  for (const text of ["in twenty one days", "less than two weeks", "within 10 days", "over two weeks",
    "in over two weeks", "two weeks ago", "two weeks or less", "one hundred and two days"]) {
    assert.equal(shared.pitchWindowDays("What about " + text + "?"), "clarify", text);
  }
  assert.equal(shared.pitchWindowDays("What about at least 14 days?"), 14);
  assert.equal(shared.pitchWindowDays("What about our next show in two weeks?"), null);
});

test("the calendar uses exactly the remaining pitch nights, including leap day and no unresolved limits", () => {
  assert.deepEqual(render(goal).dates, [5,6,12,13,19,20,26,27].map(d => "2027-03-"+String(d).padStart(2,"0")));
  assert.deepEqual(pitch(goal,"Act","2027-03-27","").dates, ["2027-03-27"]);
  assert.deepEqual(pitch({...goal,month:"February",year:"2028",days:[2]},"Act","2028-02-28","").dates, ["2028-02-29"]);
  assert.equal(render({...goal,days:[0,1,2,3,4,5,6]}).dates.length, 31);
  assert.equal(render({...goal,limited:true}).dates, undefined);
  assert.equal(pitch(goal,"Act","2027-03-28","").dates, undefined);
});
