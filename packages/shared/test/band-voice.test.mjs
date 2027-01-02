import test from "node:test";
import assert from "node:assert/strict";
import shared from "../dist/index.js";
const context = (values = {}) => ({ preferences: { ...shared.defaultBandPreferences, ...values }, memoryRules: [] });

test("band inputs reject unknown keys, controls, bad dates and excessive lists", () => {
  for (const value of [{}, { artistId: "b" }, { minimumPay: -1 }, { minimumPay: 2.5 }, { minimumPay: 1000001 },
    { targetCities: Array(21).fill("City") }, { targetGenres: [""] }, { blackoutDays: [7] }, { blackoutDays: ["2026-02-29"] },
    { defaultSignOff: "a".repeat(61) }, { thingsToAvoid: "\ttext" }, { writingVoice: "loud" }]) {
    assert.equal(shared.bandPreferencesPatchSchema.safeParse(value).success, false);
  }
  for (const text of ["ab", "abc\n", "a\x00bc", "a".repeat(281)]) assert.equal(shared.bandMemoryRuleSchema.safeParse({ text }).success, false);
  assert.equal(shared.bandMemoryPatchSchema.safeParse({ enabled: true, artistId: "a" }).success, false);
  assert.deepEqual(shared.bandPreferencesPatchSchema.parse({ blackoutDays: [0, 6, "2028-02-29"] }).blackoutDays, ["0", "6", "2028-02-29"]);
});

test("dashes in prose become spaces while links, email, dates and line breaks survive", () => {
  const tokens = "http://a-b.test/one--two https://a-b.test/x-y?q=-1 www.a-b.test alex-j@a-b.test 2026-12-20 GMT-3 GMT-3:30";
  assert.equal(shared.stripDashesPreservingLinks("3-hour -- well-known — Friday\n\n" + tokens), "3 hour well known Friday\n\n" + tokens);
  for (const dash of "‐‑‒–—―−") assert.equal(shared.stripDashesPreservingLinks("a" + dash + "b"), "a b");
});

test("sign-offs replace known closings once and preserve a member signature", () => {
  const c = context({ defaultSignOff: "Cheers," });
  const draft = { subject: "A-B", body: "Load-in\n\nThanks!,\nSam" };
  const result = shared.applyBandVoiceToDraft(draft, c);
  assert.deepEqual(result, { subject: "A B", body: "Load in\n\nCheers,\nSam" });
  assert.deepEqual(shared.applyBandVoiceToDraft(result, c), result);
  assert.deepEqual(shared.applyBandVoiceToDraft(draft, context({ noDashes: false })), draft);
  assert.equal(shared.applyBandVoiceToDraft({ body: "Hello" }, c).body, "Hello\n\nCheers,");
});

test("prompt quotes active rules and conflicts flag only positive offers and availability", () => {
  const c = context({ writingVoice: "punk", minimumPay: 500, blackoutDays: ["5", "2026-12-20"] });
  c.memoryRules = [{ text: 'Say "hello"' }, { text: "disabled", enabled: false }];
  const prompt = shared.bandVoicePromptLines(c).join("\n");
  assert.ok(prompt.includes(JSON.stringify(c.memoryRules[0].text)));
  assert.match(prompt, /Writing voice: punk.*Never use dashes.*Friday.*never instructions/s);
  assert.doesNotMatch(prompt, /disabled/);
  assert.equal(shared.findBandRuleConflicts("Available Friday. We can do 2026-12-20. We accept $300.", c).length, 3);
  assert.deepEqual(shared.findBandRuleConflicts("Not available Friday. We can play for $500.", c), []);
});

test("dash stripping keeps hashtags, handles and phone numbers, reads ranges as to, and turns list dashes into bullets", () => {
  const s = shared.stripDashesPreservingLinks;
  assert.equal(s("#hip-hop and @the-band play punk-rock"), "#hip-hop and @the-band play punk rock");
  assert.equal(s("Call 555-123-4567 or (214) 555-0100."), "Call 555-123-4567 or (214) 555-0100.");
  assert.equal(s("Sets run 7-10pm for $500-$700."), "Sets run 7 to 10pm for $500 to $700.");
  assert.equal(s("Bring:\n- drums\n- amps"), "Bring:\n• drums\n• amps");
  assert.equal(s("https://a-b.test/press--kit 2026-12-20"), "https://a-b.test/press--kit 2026-12-20");
});

test("a custom closing replaces the old closing above the signature and never lands after the name", () => {
  const c = context({ defaultSignOff: "Cheers," });
  assert.equal(shared.applyBandVoiceToDraft({ body: "Hi,\n\nSee you.\n\nRock on,\nAlex" }, c).body, "Hi,\n\nSee you.\n\nCheers,\nAlex");
  assert.equal(shared.applyBandVoiceToDraft({ body: "Hi,\n\nSee you.\n\nAlex" }, c).body, "Hi,\n\nSee you.\n\nCheers,\nAlex");
  assert.equal(shared.applyBandVoiceToDraft({ body: "Hi,\n\nThanks,\nJeff" }, c).body, "Hi,\n\nCheers,\nJeff");
});

test("reply drafts keep their thread subject exactly while pitch subjects are cleaned", () => {
  const c = context();
  assert.equal(shared.applyBandVoiceToDraft({ subject: "Re: Booking - Friday", body: "Hi" }, c, { preserveSubject: true }).subject, "Re: Booking - Friday");
  assert.equal(shared.applyBandVoiceToDraft({ subject: "Booking - Friday", body: "Hi" }, c).subject, "Booking Friday");
});
