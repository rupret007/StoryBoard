import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HttpException } from "@nestjs/common";

const dir = dirname(fileURLToPath(import.meta.url));
const route = await import(pathToFileURL(join(dir, "../dist/manager/manager-assistant-route.js")).href);
const serviceMod = await import(pathToFileURL(join(dir, "../dist/manager/manager-assistant.service.js")).href);
const controllerMod = await import(pathToFileURL(join(dir, "../dist/manager/manager-assistant.controller.js")).href);
const limiterMod = await import(pathToFileURL(join(dir, "../dist/common/fixed-window-rate-limiter.js")).href);
const controllerSrc = readFileSync(join(dir, "../src/manager/manager-assistant.controller.ts"), "utf8");

const operator = { id: "op1", email: "travis@example.test" };

test("assistant routing keeps reads, drafts, chat, and outside research apart", () => {
  assert.equal(route.classifyManagerAssistant("What's our next show?").route, "ask");
  assert.equal(route.classifyManagerAssistant("When is our next rehearsal?").route, "ask");
  assert.equal(route.classifyManagerAssistant("rehearsal schedule").route, "ask");
  assert.equal(route.classifyManagerAssistant("What do we make on the next show?").route, "ask");
  assert.equal(route.classifyManagerAssistant("Which songs are missing lyrics?").route, "ask");
  assert.equal(route.classifyManagerAssistant("Who hasn't replied in 7 days?").route, "ask");
  assert.equal(route.classifyManagerAssistant("Who hasn't replied in 7 days?").suggestGrokBot, false);
  const draft = route.classifyManagerAssistant("Draft a venue follow-up");
  assert.equal(draft.route, "command");
  assert.equal(draft.commandIntent, "draft_venue_outreach");
  assert.equal(route.classifyManagerAssistant("show pending approvals").commandIntent, "list_pending_approvals");
  assert.equal(route.classifyManagerAssistant("Add a rehearsal Thursday").route, "chat");
  const outside = route.classifyManagerAssistant("Look up the venue website");
  assert.equal(outside.route, "outside");
  assert.equal(outside.suggestGrokBot, true);
  assert.equal(outside.grokKind, "research");
  const call = route.classifyManagerAssistant("Call the venue about Friday");
  assert.equal(call.route, "outside");
  assert.equal(call.grokKind, "other");
  const stale = route.classifyManagerAssistant("stale follow-ups after 14 days");
  assert.equal(stale.commandIntent, "list_stale_followups");
  assert.equal(stale.commandPayload.days, 14);
  assert.equal(route.classifyManagerAssistant("What's in the booking pipeline?").route, "ask");
  assert.equal(route.classifyManagerAssistant("What's in the booking pipeline?").commandIntent, null);
  assert.equal(route.classifyManagerAssistant("summarize booking").route, "ask");
  assert.equal(route.classifyManagerAssistant("What holds do we have?").route, "ask");
  assert.equal(route.classifyManagerAssistant("Add a deal to the pipeline").route, "chat");
  assert.equal(route.classifyManagerAssistant("Add a deal to the pipeline").commandIntent, null);
  assert.equal(route.classifyManagerAssistant("Release the hold").route, "chat");
  assert.equal(route.classifyManagerAssistant("What's overdue?").route, "ask");
  assert.equal(route.classifyManagerAssistant("What tasks are open?").route, "ask");
  assert.equal(route.classifyManagerAssistant("What do we still need to do?").route, "ask");
  assert.equal(route.classifyManagerAssistant("open tasks").route, "ask");
  assert.equal(route.classifyManagerAssistant("Delete the overdue task").route, "chat");
  assert.equal(route.classifyManagerAssistant("Could you please mark the overdue tasks done").route, "chat");
  assert.equal(route.classifyManagerAssistant("What's overdue on invoices?").route, "ask");
  assert.equal(route.classifyManagerAssistant("What's overdue on invoices?").commandIntent, null);
  assert.equal(route.classifyManagerAssistant("Cancel the next rehearsal").route, "chat");
  assert.equal(route.classifyManagerAssistant("overdue").commandIntent, "list_overdue_tasks");
  assert.equal(route.classifyManagerAssistant("what's on for the next show").route, "ask");
  assert.equal(route.classifyManagerAssistant("social status").route, "ask");
  assert.equal(route.classifyManagerAssistant("social status").commandIntent, null);
  assert.equal(route.classifyManagerAssistant("what social posts need approval").route, "ask");
  assert.equal(route.classifyManagerAssistant("what social posts need approval").commandIntent, null);
  assert.equal(route.classifyManagerAssistant("post the Manic clip").route, "ask");
  assert.equal(route.classifyManagerAssistant("post the Manic clip").commandIntent, null);
  assert.equal(route.classifyManagerAssistant("show pending approvals").commandIntent, "list_pending_approvals");
});

test("assistant replies stay deterministic when the model is off and do not execute drafts", async () => {
  const calls = [];
  const service = new serviceMod.ManagerAssistantService(
    { ask: async (_artistId, _operator, question) => {
      calls.push(["ask", question]);
      return {
        bandName: "Rad Dad",
        answer: "Next show is Friday at Example Hall.",
        citations: [{ id: "show-1", label: "Friday at Example Hall", href: "/operations/events/show-1" }],
        proposal: null,
        mode: "deterministic"
      };
    } },
    { execute: async (_artistId, body) => {
      calls.push(["execute", body.intent]);
      return { intent: body.intent, dryRun: true, result: { count: 0, pendingApprovals: [] }, commandRunId: "run-1" };
    } },
    { chat: async (_artistId, input) => {
      calls.push(["chat", input.message]);
      return {
        conversationId: "conv-1",
        message: {
          content: "I can add that rehearsal after you confirm the date and time.",
          evidenceLinks: [{ id: "rehearsals", label: "Rehearsals", href: "/rehearsals" }],
          proposedActions: [{ recommendationId: "rec-1", nextAction: "Add the rehearsal" }]
        }
      };
    } }
  );

  const show = await service.reply("band-1", operator, { message: "What's our next show?" }, false);
  assert.equal(show.mode, "deterministic");
  assert.match(show.answer, /Friday at Example Hall/);
  assert.equal(show.records[0].href, "/operations/events/show-1");
  assert.equal(show.suggestGrokBot, false);

  const draft = await service.reply("band-1", operator, { message: "Draft a venue follow-up" }, false);
  assert.equal(draft.proposals[0].kind, "command");
  assert.equal(draft.proposals[0].intent, "draft_venue_outreach");
  assert.doesNotMatch(JSON.stringify(calls), /execute/);

  const approvals = await service.reply("band-1", operator, { message: "show pending approvals" }, false);
  assert.equal(approvals.mode, "command");
  assert.match(approvals.answer, /Nothing is waiting/);

  const rehearsal = await service.reply("band-1", operator, { message: "Add a rehearsal Thursday" }, true);
  assert.equal(rehearsal.mode, "chat");
  assert.equal(rehearsal.conversationId, "conv-1");
  assert.equal(rehearsal.proposals[0].recommendationId, "rec-1");

  const web = await service.reply("band-1", operator, { message: "Look up the venue website" }, false);
  assert.equal(web.suggestGrokBot, true);
  assert.equal(web.grokKind, "research");
  assert.match(web.answer, /owner approves/);

  await assert.rejects(
    () => service.reply("band-1", operator, { message: "api_key=sk-live-secret" }, false),
    /credentials/
  );
});

test("POST /manager/assistant stays owner and member only", () => {
  assert.match(controllerSrc, /@Controller\("manager\/assistant"\)/);
  assert.match(controllerSrc, /assertCanMutateWorkflow/);
  assert.match(controllerSrc, /x-artist-id/);
  assert.match(controllerSrc, /managerAssistantSchema/);
});

test("POST /manager/assistant returns 429 once the operator rate limit is exceeded", async () => {
  const FixedWindowRateLimiter = limiterMod.FixedWindowRateLimiter ?? limiterMod.default.FixedWindowRateLimiter;
  const limiter = new FixedWindowRateLimiter({ limit: 2, windowMs: 60_000, maxKeys: 10 });
  let replies = 0;
  const controller = new controllerMod.ManagerAssistantController(
    { resolveArtistId: async () => "band-a" },
    { assertCanMutateWorkflow: async () => {}, getRole: async () => "member" },
    { reply: async () => { replies += 1; return { answer: "Next show is Friday." }; } },
    limiter
  );
  const headers = {};
  const reply = { header(name, value) { headers[name] = value; return this; } };
  const call = (id) => controller.reply(
    { message: "What's our next show?" },
    { id, email: `${id}@example.test`, name: null },
    { storyboardSession: { currentArtistId: "band-a" } },
    "band-a",
    reply
  );
  assert.equal((await call("op-1")).answer, "Next show is Friday.");
  assert.equal((await call("op-1")).answer, "Next show is Friday.");
  await assert.rejects(call("op-1"), (error) => {
    assert.ok(error instanceof HttpException);
    assert.equal(error.getStatus(), 429);
    assert.match(error.message, /Too Many Requests/);
    return true;
  });
  assert.equal(replies, 2);
  assert.equal(headers["Access-Control-Expose-Headers"], "Retry-After");
  assert.ok(Number(headers["Retry-After"]) >= 1);
  assert.equal((await call("op-2")).answer, "Next show is Friday.");
  assert.equal(replies, 3);
});

test("asking Duder for the weekly plan reads the open band and offers review links without executing", async () => {
  const service = new serviceMod.ManagerAssistantService({}, {}, {
    weeklyPlan: async (artistId) => {
      assert.equal(artistId, "band-1");
      return {
        headline: "Post this one.",
        sections: [{ label: "Posts", items: [{ approvalId: "post-1", title: "Friday show", ownerOnly: true }] }],
        focusTasks: [{ title: "Confirm the venue" }]
      };
    }
  });
  const reply = await service.reply("band-1", operator, { message: "What is the plan for this week?" }, false);
  assert.equal(reply.mode, "deterministic");
  assert.match(reply.answer, /Post this one\.\nDo next: Confirm the venue/);
  assert.deepEqual(reply.records, [{ id: "post-1", label: "Posts: Friday show (owner approves)", href: "/approvals#approval-post-1" }]);
  assert.deepEqual(reply.proposals, []);
  assert.equal(route.classifyManagerAssistant("Remember that our weekly plan starts Monday").route, "chat");
});

test("the drawer keeps a private booking plan, including the verified band, without a handoff", async () => {
  const bookingPlan = { request:{ city:"",month:"",year:"",slot:"",days:[] }, today:"2027-01-04", signOff:"Thanks," };
  const service = new serviceMod.ManagerAssistantService({
    ask:async () => ({bookingPlan, bandName:"Example Act",answer:"Check your plan.", mode:"deterministic",citations:[]})
  }, {}, {});
  for (const message of ["Book a show", "Find us an opening slot in Tulsa and draft a venue email"]) {
    const reply = await service.reply("a1",operator,{message},true);
    assert.deepEqual(reply.bookingPlan,{...bookingPlan,bandName:"Example Act"});
    assert.deepEqual(reply.proposals,[]);
    assert.equal(reply.suggestGrokBot,false);
  }
});

test("show calendar requests keep the booking research command", () => {
  for (const text of ["Find the show calendar","Find a show calendar","Find a gig on Ticketmaster"]) {
    assert.equal(route.classifyManagerAssistant(text).commandIntent, "research_booking_intel", text);
  }
});

test("transport and cancellation requests stay in chat", () => {
  for (const message of ["I need to cancel Friday's show", "Book a hotel near Friday's show"]) {
    assert.equal(route.classifyManagerAssistant(message).route, "chat", message);
  }
});

test("finding someone else to open for the band stays in chat", () => {
  for (const message of ["Find us an opener in Tulsa on a Friday in March 2027", "We need an opener for our Friday show"]) {
    assert.equal(route.classifyManagerAssistant(message).route,"chat",message);
  }
});

test("the manager drawer preserves the original chat route for schedule lookups", () => {
  for (const text of ["Find a show on our schedule", "Find a gig on our calendar"]) {
    assert.equal(route.classifyManagerAssistant(text).route, "chat", text);
  }
});

test("a search for a show from a date stays out of the booking editor", () => {
  assert.equal(route.classifyManagerAssistant("Find a show from March 2025").route,"chat");
});

test("the drawer keeps city punctuation in a search and nights in a booking question", () => {
  for (const city of ["Tulsa, OK", "St. Louis"]) {
    assert.equal(route.classifyManagerAssistant("Find a show in " + city + " from 2025").route,"chat");
    assert.equal(route.classifyManagerAssistant("Find us a Friday and Saturday opening slot in " + city + ". Check our next show.").route,"ask");
  }
});

test("an abbreviated region followed by a history filter stays in chat", () => {
  for (const city of ["Washington, D.C.", "Tulsa, Okla."]) {
    assert.equal(route.classifyManagerAssistant("Find a show in " + city + " from 2025").route,"chat",city);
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
    assert.equal(route.classifyManagerAssistant(message).route,"ask",message);
  }
});

test("a second request about the booking contact or holds never starts a command", () => {
  for (const message of [
    "Book us a Friday opening slot in Tulsa in March 2027. Check any holds.",
    "Find us a Friday opening slot in Tulsa in March 2027 and draft an email to the booking contact."
  ]) {
    const result = route.classifyManagerAssistant(message);
    assert.equal(result.route,"ask",message);
    assert.equal(result.commandIntent,null);
    assert.equal(result.suggestGrokBot,false);
  }
});

test("the drawer keeps last summer and last March in chat", () => {
  for (const when of ["summer","March"]) {
    assert.equal(route.classifyManagerAssistant("Find a show in Tulsa last " + when).route,"chat",when);
  }
});

test("past actions keep the original chat route", () => {
  for (const action of ["did","headlined"]) {
    assert.equal(route.classifyManagerAssistant("Find a show that we " + action + " in Tulsa in 2025").route,"chat",action);
  }
});

test("passive history queries in the drawer stay in chat", () => {
  for (const detail of ["that sold out in Tulsa in 2025","that was cancelled"]) {
    assert.equal(route.classifyManagerAssistant("Find a show " + detail).route,"chat",detail);
  }
});

test("the drawer keeps payment history out of private booking plans", () => {
  for (const clause of ["that paid $500 in Tulsa in 2025", "where we made $500 in 2025"]) {
    assert.equal(route.classifyManagerAssistant("Find a show " + clause).route,"chat",clause);
  }
});
