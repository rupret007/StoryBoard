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
  for (const when of ["this Friday", "next Friday", "this coming Friday", "the upcoming Friday", "tomorrow", "Friday after next"]) {
    const request = parse("Find us an opening slot in Tulsa " + when + " in March 2027");
    assert.equal(request.limited, true, when);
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
