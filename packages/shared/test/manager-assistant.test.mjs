import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

const shared = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "../dist/index.js")).href);

test("command results are sentences and links, never provider mode labels", () => {
  const pending = shared.presentCommandResult({
    intent: "list_pending_approvals",
    result: {
      count: 1,
      pendingApprovals: [{ id: "ap1", title: "Draft outreach" }],
      providerModes: { gmail: "mock", calendar: "mock" }
    }
  });
  assert.equal(pending.answer, "1 approval waiting for a person.");
  assert.equal(pending.records[0].href, "/approvals#approval-ap1");
  assert.doesNotMatch(JSON.stringify(pending), /gmail:|mock|providerModes/);

  const pipeline = shared.presentCommandResult({
    intent: "booking_pipeline_health",
    result: { stageCounts: { offer: 2, hold: 1 }, total: 3, providerModes: { gmail: "mock" } }
  });
  assert.match(pipeline.answer, /Offer 2/);
  assert.match(pipeline.answer, /On hold 1/);
  assert.doesNotMatch(pipeline.answer, /(?:^|[,:] )offer 2\b|(?:^|[,:] )hold 1\b/);
  assert.equal(pipeline.records[0].href, "/booking");

  const ranked = shared.presentCommandResult({
    intent: "rank_venues_by_fit",
    result: { rankedVenues: [{ id: "v1", name: "Example Hall" }], providerModes: { ticketmaster: "mock" } }
  });
  assert.match(ranked.answer, /Example Hall/);
  assert.equal(ranked.records[0].href, "/venues?venue=v1");

  const unknown = shared.presentCommandResult({ intent: "unknown", result: { message: "No matching intent.", providerModes: { gmail: "mock" } } });
  assert.match(unknown.answer, /Nothing is sent/);
  assert.equal(unknown.records.length, 0);
});

test("draft commands stay confirmation cards until a person confirms", () => {
  assert.equal(shared.commandNeedsConfirmation("draft_venue_outreach"), true);
  assert.equal(shared.commandNeedsConfirmation("list_pending_approvals"), false);
  const copy = shared.commandConfirmationCopy("draft_venue_outreach");
  assert.match(copy.answer, /Nothing is emailed/);
  assert.match(copy.label, /Prepare venue follow-up drafts/);
});

test("social status reads stay off next-show and rehearsal writes", () => {
  assert.equal(shared.asksAboutSocialStatus("When did we last post?"), true);
  assert.equal(shared.asksAboutSocialStatus("social status"), true);
  assert.equal(shared.asksAboutSocialStatus("what social posts need approval"), true);
  assert.equal(shared.asksAboutSocialStatus("promotion kit"), true);
  assert.equal(shared.asksAboutSocialStatus("did it post"), true);
  assert.equal(shared.asksAboutSocialStatus("what's on for the next show"), false);
  assert.equal(shared.asksAboutSocialStatus("What's our next show?"), false);
  assert.equal(shared.asksAboutSocialStatus("Schedule a rehearsal Thursday"), false);
  assert.equal(shared.asksToPublishOrSchedule("post the Manic clip"), true);
  assert.equal(shared.asksToPublishOrSchedule("please publish the reel"), true);
  assert.equal(shared.asksToPublishOrSchedule("schedule the instagram post"), true);
  assert.equal(shared.asksToPublishOrSchedule("when did we last post"), false);
  assert.equal(shared.asksToPublishOrSchedule("what's on for the next show"), false);
  assert.equal(shared.asksToPublishOrSchedule("Schedule a rehearsal Thursday"), false);
});

test("Grok handoff summaries carry the question and stay bounded", () => {
  const summary = shared.grokHandoffSummary("Who books Friday?", "x".repeat(3000));
  assert.match(summary, /^Question: Who books Friday\?/);
  assert.ok(summary.length <= 2000);
});

test("OpenAI-compatible settings fall back without changing the default client", () => {
  assert.deepEqual(shared.openAiCompatibleClientOptions({}), { apiKey: null });
  assert.deepEqual(
    shared.openAiCompatibleClientOptions({ OPENAI_API_KEY: "sk-existing", LLM_API_KEY: "replace-me", LLM_BASE_URL: "  " }),
    { apiKey: "sk-existing" }
  );
  assert.deepEqual(
    shared.openAiCompatibleClientOptions({ OPENAI_API_KEY: "sk-existing", LLM_API_KEY: "xai-key", LLM_BASE_URL: "https://api.x.ai/v1" }),
    { apiKey: "xai-key", baseURL: "https://api.x.ai/v1" }
  );
  assert.equal(shared.managerLlmModel({}), "gpt-5.6-terra");
  assert.equal(shared.managerLlmModel({ OPENAI_MODEL: "gpt-5.4", OPENAI_MANAGER_MODEL: "gpt-5.6-terra" }), "gpt-5.6-terra");
  assert.equal(shared.managerLlmModel({ LLM_MODEL: "grok-4", OPENAI_MANAGER_MODEL: "gpt-5.6-terra" }), "grok-4");
  assert.equal(shared.scopedLlmModel({}, "gpt-5.4", "gpt-5-mini"), "gpt-5.4");
  assert.equal(shared.scopedLlmModel({ LLM_MODEL: "grok-4" }, "gpt-5.4", "gpt-5-mini"), "grok-4");
  assert.equal(shared.scopedLlmModel({}, undefined, "gpt-5-mini"), "gpt-5-mini");
});

test("a custom LLM base URL never receives the OpenAI API key", () => {
  const secret = "sk-existing";
  for (const llmKey of [undefined, null, "", "   ", "replace-me"]) {
    const options = shared.openAiCompatibleClientOptions({
      OPENAI_API_KEY: secret,
      LLM_BASE_URL: "https://api.x.ai/v1",
      LLM_API_KEY: llmKey
    });
    assert.equal(options.apiKey, null);
    assert.equal(options.baseURL, "https://api.x.ai/v1");
    assert.equal(JSON.stringify(options).includes(secret), false);
  }
});

test("next rehearsal questions stay off show, deal, lyric, and money routes", () => {
  assert.deepEqual(shared.ASK_MANAGER_INTENTS_BEFORE_REHEARSAL, ["money", "missing_lyrics", "next_show_deal", "next_show"]);
  assert.equal(shared.asksAboutNextRehearsal("When is our next rehearsal?"), true);
  assert.equal(shared.asksAboutNextRehearsal("When is next practice?"), true);
  assert.equal(shared.asksAboutNextRehearsal("next rehearsal"), true);
  assert.equal(shared.asksAboutNextRehearsal("rehearsal schedule"), true);
  assert.equal(shared.asksAboutNextRehearsal("What's our next show?"), false);
  assert.equal(shared.asksAboutNextRehearsal("What's our next show and the rehearsal schedule?"), false);
  assert.equal(shared.asksAboutNextRehearsal("What do we make on the next show?"), false);
  assert.equal(shared.asksAboutNextRehearsal("Which songs are missing lyrics?"), false);
  assert.equal(shared.asksAboutNextRehearsal("Which songs are missing lyrics before the next rehearsal?"), false);
  assert.equal(shared.asksAboutNextRehearsal("What do we make on average per show?"), false);
  assert.equal(shared.asksAboutNextRehearsal("Add a rehearsal Thursday"), false);
  assert.equal(shared.asksAboutNextRehearsal("Schedule a rehearsal Friday"), false);
  assert.equal(shared.asksAboutNextRehearsal("Cancel the next rehearsal"), false);
  assert.equal(shared.asksAboutNextRehearsal("Move the next rehearsal"), false);
  assert.equal(shared.asksAboutNextRehearsal("Reschedule next rehearsal"), false);
  assert.equal(shared.asksAboutNextRehearsal("When should we practice scales?"), false);
  assert.equal(shared.asksAboutNextRehearsal("Who hasn't replied about the next rehearsal?"), false);
  assert.equal(shared.asksToChangeRecords("Cancel the next rehearsal"), true);
  assert.equal(shared.asksToChangeRecords("When is our next rehearsal?"), false);
});

test("open task questions stay reads and writes stay out of the list", () => {
  assert.equal(shared.asksAboutOpenTasks("What tasks are open?"), true);
  assert.equal(shared.asksAboutOpenTasks("What's overdue?"), true);
  assert.equal(shared.asksAboutOpenTasks("What do we still need to do?"), true);
  assert.equal(shared.asksAboutOpenTasks("open tasks"), true);
  assert.equal(shared.asksAboutOpenTasks("band tasks"), true);
  assert.equal(shared.asksAboutOpenTasks("Create a task to call the venue"), false);
  assert.equal(shared.asksAboutOpenTasks("Complete the task"), false);
  assert.equal(shared.asksAboutOpenTasks("Delete the task"), false);
  assert.equal(shared.asksAboutOpenTasks("Mark the task done"), false);
  assert.equal(shared.asksAboutOpenTasks("Could you please mark the overdue tasks done"), false);
  assert.equal(shared.asksToChangeRecords("Could you please mark the overdue tasks done"), true);
  assert.equal(shared.asksAboutOpenTasks("What's overdue on invoices?"), false);
  assert.equal(shared.asksAboutOpenTasks("What's our next show?"), false);
  assert.equal(shared.asksAboutOpenTasks("When is our next rehearsal?"), false);
  assert.equal(shared.asksAboutOpenTasks("Cancel the next rehearsal"), false);
});

test("booking pipeline and hold questions stay reads and writes stay out", () => {
  assert.equal(shared.asksAboutBookingPipeline("What's in the booking pipeline?"), true);
  assert.equal(shared.asksAboutBookingPipeline("Show the pipeline"), true);
  assert.equal(shared.asksAboutBookingPipeline("booking health"), true);
  assert.equal(shared.asksAboutBookingPipeline("summarize booking"), true);
  assert.equal(shared.asksAboutBookingPipeline("What holds are in the pipeline?"), false);
  assert.equal(shared.asksAboutBookingPipeline("Add a deal"), false);
  assert.equal(shared.asksAboutBookingPipeline("Archive the deal"), false);
  assert.equal(shared.asksAboutBookingPipeline("Email a deal"), false);
  assert.equal(shared.asksAboutBookingPipeline("What's our next show?"), false);
  assert.equal(shared.asksToChangeDealOrHold("Release the hold"), true);
  assert.equal(shared.asksToChangeDealOrHold("Could you please archive the deal"), true);
  assert.equal(shared.asksToChangeDealOrHold("Text a hold"), true);
  assert.equal(shared.asksToChangeDealOrHold("What holds do we have?"), false);
  assert.equal(shared.asksAboutHolds("What holds do we have?"), true);
  assert.equal(shared.asksAboutHolds("What's on hold?"), true);
  assert.equal(shared.asksAboutHolds("Which holds need a decision?"), true);
  assert.equal(shared.asksAboutHolds("Release the hold"), false);
  assert.equal(shared.asksAboutHolds("Confirm the hold"), false);
  assert.equal(shared.asksAboutHolds("Send the hold"), false);
  assert.equal(shared.asksAboutHolds("Email a hold"), false);
  assert.equal(shared.asksAboutHolds("Text a hold"), false);
  assert.equal(shared.asksAboutHolds("What's our next show?"), false);
  assert.equal(shared.asksAboutHolds("What tasks are open?"), false);
  assert.equal(shared.asksToChangeDealOrHold("put a hold on the 20th"), true);
  assert.equal(shared.asksToChangeDealOrHold("hold the date Dec 20"), true);
  assert.equal(shared.asksToChangeDealOrHold("hold Dec 20 for Trees"), true);
  assert.equal(shared.asksToChangeDealOrHold("put the show on hold"), true);
  assert.equal(shared.asksToChangeDealOrHold("renew the hold"), true);
  assert.equal(shared.asksToChangeDealOrHold("would you mind confirming the hold"), true);
  assert.equal(shared.asksToChangeDealOrHold("reply to the hold"), true);
  assert.equal(shared.asksToChangeDealOrHold("reset the pipeline"), true);
  assert.equal(shared.asksToChangeDealOrHold("pipeline: add Example Hall"), true);
  assert.equal(shared.asksToChangeDealOrHold("How many deals did we drop this year?"), false);
  assert.equal(shared.asksToChangeDealOrHold("Which deals are we waiting to confirm?"), false);
  assert.equal(shared.asksToChangeDealOrHold("What holds should we release?"), false);
  assert.equal(shared.asksAboutHolds("What holds should we release?"), true);
  assert.equal(shared.asksAboutHolds("Who holds the keys?"), false);
  assert.equal(shared.asksAboutHolds("payout for the hold"), false);
  assert.equal(shared.asksAboutBookingPipeline("reset the pipeline"), false);
  assert.equal(shared.asksAboutBookingPipeline("pipeline: add Example Hall"), false);
});

test("Ask Manager starters stay short enough for a phone chip", () => {
  assert.equal(shared.ASK_MANAGER_STARTERS.length, 7);
  assert.equal(shared.ASK_MANAGER_STARTERS.includes("What do we make on the next show?"), true);
  assert.equal(shared.ASK_MANAGER_STARTERS.includes("Which songs are missing lyrics?"), true);
  assert.equal(shared.ASK_MANAGER_STARTERS.includes("What's in the booking pipeline?"), true);
  for (const prompt of shared.ASK_MANAGER_STARTERS) assert.ok(prompt.length < 80, prompt);
});
