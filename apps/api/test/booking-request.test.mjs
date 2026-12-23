import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import answerModule from "../dist/manager/ask-storyboard-answer.js";
import serviceModule from "../dist/manager/ask-storyboard.service.js";

const question = "Find us a Friday or Saturday opening slot in Oklahoma City in March 2027. Check who we know, prepare a pitch and help us promote the show if we get booked.";

test("Home and Duder recognize a one-time booking goal separately from status, social and hold actions", () => {
  const intent = q => answerModule.askIntent(q).kind;
  assert.equal(intent(question), "booking_request");
  assert.equal(intent("Book a show"), "booking_request");
  assert.equal(intent("Find us an opening slot in Tulsa on Thursdays in April 2027."), "booking_request");
  assert.equal(intent("Who should we pitch in this market?"), "market_pitch");
  assert.equal(intent("What is our next show?"), "next_show");
  assert.equal(intent("Release the hold for the opening slot in March"), "overview");
  assert.equal(intent("Post an announcement about our opening slot in Tulsa."), "social_status");
  assert.equal(intent("What's pending for OKC?"), "pending");
});

test("a booking request is private, scoped, provider-free and carries no action or approval", async () => {
  const audit = [];
  const client = {
    artist: { findUniqueOrThrow: async ({where}) => {
      assert.equal(where.id, "one");
      return { name: "Example Act" };
    }},
    managerSettings: { findUnique: async ({where}) => {
      assert.equal(where.artistId, "one");
      return {timezone:"America/Denver"};
    }}
  };
  const service = new serviceModule.AskStoryBoardService(
    { client }, { log: async event => audit.push(event) },
    { answerRecordedQuestion: async () => assert.fail("never forward a private booking request") }, {}, {}
  );
  const response = await service.ask("one", {id:"member",email:"member@example.test"}, question, new Date("2027-01-05T06:30:00Z"));
  assert.equal(response.mode,"deterministic");
  assert.equal(response.bandName,"Example Act");
  assert.equal(response.bookingPlan.today,"2027-01-04");
  assert.equal(response.bookingPlan.request.city,"Oklahoma City");
  assert.equal(response.proposal,null);
  assert.equal(response.approvalId,undefined);
  assert.equal(audit.length,1);
  assert.equal(audit[0].artistId,"one");
  assert.equal(audit[0].metadata.intent,"booking_request");
  assert.doesNotMatch(JSON.stringify(audit),/Oklahoma City|opening slot|Check who we know/i);
});

for (const [text, expected] of [
  ["Find our next show", "next_show"],
  ["Find average show pay", "money"],
  ["Find missing lyrics for the next show", "missing_lyrics"],
  ["Need a Friday show in Tulsa", "booking_request"],
  ["We need a Friday gig in Portland", "booking_request"]
]) {
  test("Ask chooses " + expected + " for " + text, () => {
    assert.equal(answerModule.askIntent(text).kind, expected);
  });
}

test("booking request telemetry is optional, records the private outline only and never includes the question or answer", async () => {
  const events = [];
  let fail = false;
  const service = new serviceModule.AskStoryBoardService({ client: {
    artist: { findUniqueOrThrow: async () => ({name:"Private Sentinel Act"}) },
    managerSettings: { findUnique: async () => ({ timezone:"America/Denver" }) }
  } }, { log: async () => { if (fail) throw new Error("audit offline"); } }, {}, {}, {}, undefined, undefined, {
    captureFor: (...args) => { events.push(args); throw new Error("telemetry offline"); }
  });
  const actor = { id:"operator", email:"private@example.test", name:"Secret Person", devBypass:true };
  const plan = await service.ask("one", actor, question, new Date("2027-01-04T16:00:00Z"));
  assert.equal(plan.bookingPlan.request.city,"Oklahoma City");
  fail = true;
  await assert.rejects(service.ask("one", actor, question),/audit offline/);
  const prefix = [{id:"operator",devBypass:true},"one"];
  assert.deepEqual(events,[
    [...prefix,"booking_request_started",{}],
    [...prefix,"booking_request_outcome",{outcome:"prepared"}],
    [...prefix,"booking_request_started",{}],
    [...prefix,"booking_request_outcome",{outcome:"failed"}]
  ]);
});

test("Home and the assistant share a booking request allowance for the resolved band and actor", async () => {
  const { AskStoryBoardController } = (await import("../dist/manager/ask-storyboard.controller.js")).default;
  const calls = [];
  const controller = new AskStoryBoardController(
    { resolveArtistId: async () => "resolved" },
    { assertCanMutateWorkflow: async (op, band) => calls.push([op,band]) },
    { ask: async () => assert.fail("rate limit must run before work") },
    { allow: async key => { calls.push(JSON.parse(key)); return false; }, retryAfterSeconds: async () => 31 }
  );
  const headers = {};
  await assert.rejects(controller.ask({question}, { id:"op" }, {}, "untrusted", {header: (k,v) => {headers[k]=v;}}), err => err.getStatus?.() === 429);
  assert.deepEqual(calls,[["op","resolved"],["resolved","op"]]);
  assert.equal(headers["Retry-After"],"31");
});

test("calendar searches keep the existing route while a bare need still starts a plan", () => {
  for (const query of ["Find a show on our schedule","Find a gig on our calendar","Find our shows",
    "Find a show in the band calendar","Look for a show in our records","Find a show on my itinerary"]) {
    assert.notEqual(answerModule.askIntent(query).kind, "booking_request", query);
  }
  for (const query of ["Need a show", "Find a gig on Friday", "Find us a Friday opening slot in Tulsa in March 2027. Check our calendar."]) {
    assert.equal(answerModule.askIntent(query).kind, "booking_request", query);
  }
});

test("a primary booking request keeps a secondary hold or social check in the original text", () => {
  const ask = "Find us a Friday opening slot in Tulsa in March 2027";
  for (const extra of [". Check any holds.", " and help with Instagram posts.", ". Check our calendar and Instagram posts."]) {
    assert.equal(answerModule.askIntent(ask + extra).kind,"booking_request",extra);
  }
  assert.equal(answerModule.askIntent("Check any holds").kind,"holds");
  assert.equal(answerModule.askIntent("Help with Instagram posts").kind,"social_status");
});

test("the primary request remains in front of secondary lookups", () => {
  const first = "Find us a Friday opening slot in Tulsa in March 2027. ";
  for (const extra of ["Check for conflicts with our next show.", "Check our next rehearsal.", "Find missing lyrics for the next show.", "Check average show pay."]) {
    assert.equal(answerModule.askIntent(first + extra).kind, "booking_request", extra);
  }
  assert.equal(answerModule.askIntent("Find a show from March 2025").kind,"overview");
});

test("a city before a historical date does not change a lookup into a request", () => {
  assert.equal(answerModule.askIntent("Find a show in Tulsa from 2025").kind,"overview");
});

test("a secondary conflict check cannot take over the first request", () => {
  const pitch = "Find us a Friday opening slot in Tulsa in March 2027";
  assert.equal(answerModule.askIntent(pitch + " and make sure it doesn't clash with our next show.").kind,"booking_request");
  assert.equal(answerModule.askIntent("Find our next show").kind,"next_show");
});

for (const city of ["Tulsa, OK", "St. Louis", "Ft. Worth, TX", "Oklahoma City, OK"]) {
  test("history lookup keeps the full name of " + city, () => {
    assert.equal(answerModule.askIntent("Find a show in " + city + " from 2025").kind,"overview");
    assert.equal(answerModule.askIntent("Find a show in " + city + " on our schedule").kind,"overview");
    assert.equal(answerModule.askIntent("Find a show in " + city + " in May 2027").kind,"booking_request");
  });
}

for (const text of [
  "Find us a Friday and Saturday opening slot in Tulsa in March 2027. Check for conflicts with our next show.",
  "Find us a Friday opening slot in Tulsa in March 2027 that doesn't clash with our next show.",
  "Find us a Friday, Saturday or Sunday show in St. Louis, MO in March 2027 and check our next show.",
  "Find us a gig in Tulsa in March 2027 without conflicting with our next gig."
]) {
  test("preserve the booking goal in " + text, () => assert.equal(answerModule.askIntent(text).kind,"booking_request"));
}

for (const city of ["Washington, D.C.", "Tulsa, Okla.", "Nashville, Tenn.", "St. Paul, Minn."]) {
  test("periods in a location do not truncate a lookup for " + city, () => {
    for (const source of ["from 2025","in our history","on my calendar","where we played last year"]) {
      assert.equal(answerModule.askIntent("Find a show in " + city + " " + source).kind,"overview",source);
    }
  });
}

test("secondary goals stay subordinate regardless of connector wording", () => {
  for (const connector of ["and also", "and could you", "then please", "plus", "and can you also", "while you"]) {
    const opening = "Find us a Friday opening slot in Tulsa in March 2027 ";
    assert.equal(answerModule.askIntent(opening + connector + " check our next show.").kind, "booking_request",connector);
  }
});

test("hometown, prior gigs and timing checks leave the booking request in front", () => {
  for (const message of [
    "Find us a Friday opening slot in Tulsa in March 2027. We're from Dallas.",
    "Book us a headline show in Tulsa in March 2027. We played there last year.",
    "Find us a Friday opening slot in Tulsa in March 2027 and see if it fits our schedule.",
    "Find us an opening slot in St. Paul in May 2027. Compare dates with gigs from last year.",
    "Find us an opening slot in New York in May 2027. Our last gig was great.",
    "Find us a show in March 2027. Research venues and check our calendar."
  ]) {
    assert.equal(answerModule.askIntent(message).kind,"booking_request",message);
  }
});

test("secondary booking and hold words cannot trigger a proposal instead of a private plan", () => {
  for (const message of [
    "Book us a Friday opening slot in Tulsa in March 2027. Check any holds.",
    "Find us a Friday opening slot in Tulsa in March 2027 and draft an email to the booking contact.",
    "Book us a show in Tulsa and check our holds."
  ]) assert.equal(answerModule.askIntent(message).kind,"booking_request",message);
  for (const message of ["Release the hold for the opening slot", "Book a show from our current hold", "Confirm the booking"]) {
    assert.notEqual(answerModule.askIntent(message).kind,"booking_request",message);
  }
});

test("lookups from last season or last month keep their prior intent", () => {
  for (const when of ["summer","spring","winter","autumn","fall","March","May","November","Friday","weekend"]) {
    assert.equal(answerModule.askIntent("Find a show in Tulsa last " + when).kind,"overview",when);
  }
});

test("lookups with a completed action stay out of the private planner", () => {
  for (const action of ["did","headlined","opened","booked","cancelled","played","performed","attended","had"]) {
    assert.equal(answerModule.askIntent("Find a show that we " + action + " in Tulsa in 2025").kind,"overview",action);
  }
});

test("searches for show records and missing lyrics keep their prior intent", () => {
  for (const detail of ["that sold out in Tulsa in 2025","that was cancelled","that got postponed","which went well"]) {
    assert.equal(answerModule.askIntent("Find a show " + detail).kind,"overview",detail);
  }
  assert.equal(answerModule.askIntent("Find a show with missing lyrics").kind,"missing_lyrics");
});

test("a search described by a prior performance stays a lookup regardless of the verb", () => {
  for (const clause of ["that paid $500 in Tulsa in 2025", "where we made $500 in 2025",
    "where we met the owner", "which drew the largest crowd", "that brought in the most people",
    "in Tulsa where we got paid", "that took place in Dallas", "we did at the fair"]) {
    assert.equal(answerModule.askIntent("Find a show " + clause).kind, "overview", clause);
  }
  assert.equal(answerModule.askIntent("Find us a show where we can open in March").kind,"booking_request");
});

test("Hey Duder keeps a greeting with a private booking request out of provider chat", async () => {
  const audit = [];
  const service = new serviceModule.AskStoryBoardService({ client: {
    artist: { findUniqueOrThrow: async () => ({ name: "River Crossing" }) },
    managerSettings: { findUnique: async () => ({ timezone: "America/Chicago" }) }
  } }, { log: async event => audit.push(event) },
  { answerRecordedQuestion: async () => assert.fail("never forward a private booking request") }, {}, {});
  for (const prefix of ["Hey Duder! ", "hey duder, ", "Hey Duder ", "Hey, Duder! ", "Hey Duder: ", "Hey Duder:","Hey  Duder — ", "Hi Duder, ", "Hey Duder... ", "Duder, ", "Duder: "]) {
    assert.equal(answerModule.askIntent(prefix + question).kind, "booking_request");
    const result = await service.ask("one", { id: "member", email: "member@example.test" }, prefix + question);
    assert.deepEqual(result.bookingPlan.request, { city: "Oklahoma City", month: "March", year: "2027", slot: "opening", days: [5,6] });
  }
  assert.doesNotMatch(JSON.stringify(audit), /Oklahoma City|opening slot|Check who we know/i);
});

test("asking for an opener gets a clarification before looking up records or offering a pitch", async () => {
  const audit = [];
  const service = new serviceModule.AskStoryBoardService({ client: {
    artist: { findUniqueOrThrow: async () => ({ name: "River Crossing" }) }
  } }, { log: async event => audit.push(event) }, {}, {}, {});
  const result = await service.ask("one", { id: "member", email: "member@example.test" },
    "Can we get an opener in OKC next March, Friday or Saturday nights?");
  assert.match(result.answer, /open for another act/);
  assert.equal(result.mode, "deterministic");
  assert.equal(result.bookingPlan, undefined);
  assert.equal(result.proposal, null);
  assert.deepEqual(result.citations, []);
  assert.equal(audit.length, 1);
  assert.doesNotMatch(JSON.stringify(audit), /OKC|Friday|March/);
});

test("private calendar checks use one batch, multiple sources on one night and no event text", async () => {
  const audit = [];
  const calls = [];
  function records(name, rows=[]) {
    return { findMany: async ({where}) => {
      calls.push([name,where.artistId]);
      return rows;
    }};
  }
  const client = {
    artist: { findUniqueOrThrow: async () => ({ name:"Example" }) },
    managerSettings: { findUnique: async () => ({ timezone:"America/Denver" }) },
    bandEvent: records("show", [{id:"gig-1",title:"Private event",startsAt:new Date("2027-03-06T03:00:00Z"), timezone:"America/Chicago"}]),
    bookingOpportunity: records("booking", ["hold","offer","confirmed"].map((stage,i) => ({
      id:stage+"-id",stage,title:"Private opportunity",targetDate:new Date("2027-03-"+["05","12","13"][i])
    }))),
    memberUnavailability: records("time_off"),
    memberUnavailabilityRule: records("rule")
  };
  const service = new serviceModule.AskStoryBoardService({client},{log: async e => audit.push(e)}, {}, {}, {});
  const op = {id:"member", email:"member@example.test"};
  const now = new Date("2027-01-05T06:30Z");
  const {bookingPlan} = await service.ask("one",op,question,now);
  const calendar = bookingPlan.calendar;
  assert.equal(calendar.city, "Oklahoma City");
  assert.equal(calendar.nights.length, 8);
  assert.deepEqual(calendar.nights[0], {date:"2027-03-05",sources:[
    {kind:"show",href:"/operations/events/gig-1?planBand=one"},
    {kind:"hold",href:"/booking?opportunity=hold-id&planBand=one#opportunity-hold-id"}
  ]});
  assert.deepEqual(calendar.nights[1], {date:"2027-03-06",sources:[]});
  assert.equal(calendar.nights[2].sources[0].kind,"offer");
  assert.equal(calendar.nights[3].sources[0].kind,"confirmed");
  assert.doesNotMatch(JSON.stringify(calendar), /Private/);
  assert.doesNotMatch(JSON.stringify(audit), /gig-1|hold-id|Private|Oklahoma City/);
  const batch = [["show","one"],["booking","one"],["time_off","one"],["rule","one"]];
  assert.deepEqual(calls, batch);
  for (const [days,day,total] of [[[6],"2027-03-27",1],[[0,1,2,3,4,5,6],"2027-03-01",31]]) {
    calls.length = 0;
    const result = await service.checkCalendar("one",{...bookingPlan.request,days},new Date(day+"T12:00Z"));
    assert.equal(result.nights.length,total);
    assert.deepEqual(calls,batch);
  }
  calls.length = 0;
  const incomplete = await service.ask("one",op,"Book a show",now);
  assert.equal(Object.hasOwn(incomplete.bookingPlan,"calendar"),false);
  assert.deepEqual(calls,[]);
  client.bandEvent.findMany = async () => { throw new Error("Internal failure"); };
  const failed = await service.ask("one",op,question,now);
  assert.equal(failed.bookingPlan.calendar,null);
  assert.equal(failed.bookingPlan.request.city,"Oklahoma City");
  assert.doesNotMatch(JSON.stringify(failed),/Internal failure/);
});

test("calendar rechecks require a fresh resolved role, shared limit and just the structured request", async () => {
  const { AskStoryBoardController } = (await import("../dist/manager/ask-storyboard.controller.js")).default;
  const calls = [];
  let access = false, allowed = false;
  const controller = new AskStoryBoardController(
    { resolveArtistId: async () => "resolved" },
    { assertCanMutateWorkflow: async (op, band) => {
      assert.deepEqual([op,band],["op","resolved"]);
      if (!access) throw new Error("denied");
    }},
    { checkCalendar: async (...args) => { calls.push(args); return undefined; } },
    { allow: async key => { assert.deepEqual(JSON.parse(key),["resolved","op"]); return allowed; }, retryAfterSeconds: async () => 31 }
  );
  const req = {city:"Tulsa",month:"March",year:"2027",days:[5,6],slot:"opening"};
  const run = body => controller.calendar(body,{id:"op"},{},"untrusted",{header:()=>{}});
  await assert.rejects(run(req),/denied/);
  access = true;
  await assert.rejects(run(req), e => e.getStatus?.() === 429);
  allowed = true;
  for (const patch of [{body:"private"},{limited:true},{artistId:"foreign"},{days:[7]},{days:[]},{days:Array(8).fill(3)}]) {
    await assert.rejects(run({...req,...patch}),e => e.getStatus?.() === 400);
  }
  assert.deepEqual(calls,[]);
  assert.deepEqual(await run(req),{calendar:null,revise:true});
  assert.deepEqual(calls,[["resolved",req]]);
});

test("only a band's own time off links to operations, shared and travel conflicts reveal no private source", async () => {
  const client = {
    managerSettings:{findUnique:async()=>({timezone:"America/Chicago"}),findMany:async()=>[]},
    artistBookingProfile:{findUnique:async()=>({homeCity:"Dallas"})},
    artistMembership:{findMany:async({where})=>where.artistId==="one"?[{operatorId:"owner"}]:[{artistId:"sibling",role:"owner"}]},
    bandMember:{findMany:async()=>["one","sibling"].map(artistId=>({id:artistId,artistId,name:"Private player"}))},
    bandEvent:{findMany:async({where})=>where.artistId==="one"?[]:[{
      artistId:"sibling",startsAt:new Date("2027-03-05T18:00Z"),timezone:"UTC",venue:{city:"Private city"}
    }]},
    bookingOpportunity:{findMany:async()=>[]},
    memberUnavailabilityRule:{findMany:async()=>[]},
    memberUnavailability:{findMany:async({where})=>where.artistId==="one"?[{
      bandMemberId:"one",bandMember:{name:"Private player"},startsOn:new Date("2027-03-12"),endsOn:new Date("2027-03-12")
    }]:[]}
  };
  const service = new serviceModule.AskStoryBoardService({client},{},{},{},{});
  const result = await service.checkCalendar("one", {city:"Tulsa",month:"March",year:"2027",days:[5,6],slot:"opening"},new Date("2027-01-04T12:00Z"));
  assert.deepEqual(result.nights.slice(0,3),[
    {date:"2027-03-05",sources:[{kind:"busy",href:null}]},
    {date:"2027-03-06",sources:[{kind:"travel",href:null}]},
    {date:"2027-03-12",sources:[{kind:"time_off",href:"/operations?tab=events&planBand=one#time-off"}]}
  ]);
  assert.doesNotMatch(JSON.stringify(result),/sibling|Private|\/calendar/);
});
