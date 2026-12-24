import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createLaunchState, draftLaunchCopy, editLaunch, editLaunchCopy, launchBrief, launchKeys, launchPreflight, rememberLaunchWording
} from "../dist/index.js";

const now = Date.parse("2032-12-20T22:59:59Z");
const idea = { title: "Back Steps", hook: "They’re playing on the stairs!", local: "2032-12-20T17:00", watch: "@ExampleAct" };

function ready(personal = false) {
  const state = editLaunch(createLaunchState("America/Chicago"), { ...idea, personal });
  const profiles = { youtube: "@ExampleAct", instagram: "@example.act", facebook: "Example Act", personal: "One member" };
  for (const key of launchKeys(state.fields)) {
    const profile = profiles[key];
    state.targets[key] = { intended: profile, observed: profile.toLowerCase(), clear: true };
  }
  return { ...state, sharingChecked: true, teaserChecked: true };
}
const ids = state => launchPreflight(state, now).issues.map(i => i.id);

test("one idea yields distinct editable launch drafts without a show, accounts or a model", () => {
  const state = ready();
  assert.deepEqual(launchKeys(state.fields), ["youtube", "instagram", "facebook"]);
  assert.equal(new Set(Object.values(state.copy)).size, 4);
  assert.deepEqual(state.copy, draftLaunchCopy(state.fields));
  assert.deepEqual(ids(state), []);
  const brief = launchBrief(state, "owner", now);
  assert.match(brief, /5:00 PM CST \(America\/Chicago\)/);
  assert.match(brief, /Full video/);
  assert.match(brief, /Vertical teaser/);
  assert.doesNotMatch(brief, /member share|posted|scheduled successfully/i);
  const extended = launchBrief(ready(true), "owner", now);
  assert.match(extended, /Optional member share/);
  assert.match(extended, /I wanted to share/);
});

test("a hook change refreshes untouched text, preserves edits, and clears all confirmations", () => {
  const state = ready(true);
  const custom = "They'Re playing   on the STAIRS. A different edit.";
  state.copy.facebook = custom;
  state.fields.external = "They’re playing on the stairs!";
  state.externalChecked = true;
  const started = editLaunch(rememberLaunchWording(state), { hook: "On the roof" });
  const revised = editLaunch(started, { hook: "On the roof this time." });
  assert.equal(revised.fields.retired, "");
  assert.ok(revised.reviewedWords.includes(idea.hook));
  assert.equal(revised.copy.facebook, custom);
  for (const k of ["youtube", "instagram", "personal"]) assert.match(revised.copy[k], /On the roof/);
  assert.ok(ids(revised).includes("retired-facebook"));
  assert.ok(ids(revised).includes("retired-external"));
  assert.ok(Object.values(revised.targets).every(row => !row.clear));
  for (const field of ["teaserChecked", "externalChecked", "sharingChecked"]) assert.equal(revised[field], false);
  const manual = editLaunchCopy(ready(), "youtube", "A second take.");
  assert.equal(launchBrief(manual, "owner", now), "");
  assert.equal(manual.teaserChecked, false);
  assert.ok(Object.values(manual.targets).every(row => !row.clear));
});

test("an unrelated linked profile, duplicate member, stale handle, empty queue check or extra story blocks the handoff", () => {
  for (const [id, mutate] of [
    ["profile-facebook", s => { s.targets.facebook.observed = "Member page"; }],
    ["profile-facebook", s => { s.targets.facebook.observed = ""; }],
    ["profile-youtube", s => { s.targets.youtube.observed = "@Examp\u200BleAct"; }],
    ["duplicate", s => { s.targets.personal = { ...s.targets.instagram }; }],
    ["channel", s => { s.fields.watch = "@DifferentGroup"; }],
    ["queue-instagram", s => { s.targets.instagram.clear = false; }],
    ["sharing", s => { s.sharingChecked = false; }],
    ["teaser", s => { s.teaserChecked = false; }],
    ["external", s => { s.fields.external = "Recheck this version"; }],
    ["watch", s => { s.fields.watch = "https://example.invalid/private"; }],
    ["link-facebook", s => { s.copy.facebook = "Watch youtu.be/nonpublic"; }],
    ["description", s => { s.copy.youtube = "🎸".repeat(1251); }]
  ]) {
    const state = ready(true);
    mutate(state);
    assert.ok(ids(state).includes(id), id);
    assert.equal(launchBrief(state, "owner", now), "");
  }
});

test("the clock is checked at handoff, including daylight-saving gaps and overlaps", () => {
  assert.equal(launchBrief(ready(), "owner", now + 1000), "");
  for (const patch of [{ timeZone: "" }, { timeZone: "Never/Here" }, { local: "2033-03-13T02:30" },
    { local: "2033-11-06T01:30" }, { local: "2032-12-20T16:59" }]) {
    const state = ready();
    Object.assign(state.fields, patch);
    assert.ok(ids(state).includes("time"));
    assert.equal(launchBrief(state, "owner", now), "");
  }
});

test("assistant prompts omit profiles, schedules, pasted drafts, sensitive links and contact details", () => {
  const state = ready();
  state.fields.hook = "One more take! write@example.invalid 202-555-0123 @stagecrew https://example.invalid/secret?x=test " +
    ["sk", "proj", "fakeCredential0001"].join("-") + " Bearer fakeCredential0002 token=fakeCredential0003";
  state.fields.external = "External private copy";
  state.copy.facebook = "Private caption";
  const prompt = launchBrief(state, "assistant", now);
  assert.match(prompt, /One more take!/);
  assert.match(prompt, /Do not post/);
  assert.match(prompt, /\[redacted\]/);
  assert.doesNotMatch(prompt, /stagecrew|write@|555|example|secret|fakeCredential|external private|private caption|2032|Chicago/i);
});

test("successive revisions catch both superseded hooks without retiring typed fragments", () => {
  let state = editLaunch(createLaunchState("America/Chicago"), { external: "Earlier outside draft." });
  for (const hook of ["A", "A q", "A quiet take"]) state = editLaunch(state, { hook });
  assert.deepEqual(state.reviewedWords, []);
  assert.ok(!ids(state).some(id => id.startsWith("retired-")));
  state = editLaunch(state, { external: "A quiet take." });
  state = editLaunch(state, { hook: "Try it louder." });
  assert.ok(ids(state).includes("retired-external"));
  state = editLaunch(state, { external: "Try it louder!" });
  state = editLaunch(state, { hook: "Last take." });
  assert.ok(ids(state).includes("retired-external"));
  state = editLaunch(state, { external: "A quiet take." });
  assert.ok(ids(state).includes("retired-external"));
  state = editLaunch(state, { external: "Last take." });
  assert.ok(!ids(state).includes("retired-external"));
});

test("custom copy cannot keep an earlier title, channel handle or shortened link", () => {
  const saved = editLaunchCopy(ready(), "facebook", "Edited. Back Steps at @ExampleAct");
  const next = editLaunch(saved, { title: "Back Steps Live", watch: "@OtherAct" });
  assert.ok(ids(next).includes("retired-facebook"));
  assert.ok(!ids(next).includes("retired-instagram"));
  assert.ok(ids(editLaunchCopy(next, "facebook", "Back Steps Live at @ExampleAct")).includes("retired-facebook"));
  assert.ok(ids(editLaunchCopy(next, "facebook", "Back Steps at @OtherAct")).includes("retired-facebook"));
  assert.ok(!ids(editLaunchCopy(next, "facebook", "Back Steps Live at @OtherAct")).includes("retired-facebook"));
  for (const url of ["bit.ly/watch", "dropbox.com/s/private"]) {
    assert.ok(ids(editLaunchCopy(next, "facebook", "Watch " + url)).includes("link-facebook"));
  }
});

test("shortening a title or opening does not hide stale copy in edits and outside drafts", () => {
  const long = editLaunch(ready(), { title: "Back Steps Live", hook: "Our amp took a snow day" });
  const cut = editLaunch(editLaunchCopy(long, "facebook", long.copy.facebook + "!"), {
    title: "Back Steps", hook: "snow day"
  });
  for (const oldText of ["Back Steps Live", "Our amp took a snow day"]) {
    const state = editLaunch(editLaunchCopy(cut, "facebook", oldText), { external: oldText });
    for (const key of ["facebook", "external"]) assert.ok(ids(state).includes("retired-" + key));
    assert.ok(!ids(state).includes("retired-instagram"));
  }
  const longer = editLaunch(rememberLaunchWording(ready()), { title: "Back Steps Live" });
  assert.ok(!ids(editLaunchCopy(longer, "facebook", "Back Steps Live! Back Steps Live!")).includes("retired-facebook"));
  assert.ok(ids(editLaunchCopy(longer, "facebook", "Back Steps Live! Back Steps!")).includes("retired-facebook"));
});

test("punctuation and invisible characters do not hide a link, dotted handles remain usable", () => {
  for (const url of ['Watch:bit.ly/private', '"youtu.be/abc"', "[youtu.be/abc]", "—bit.ly/watch", "Watch-bit.ly/watch", "bit.\u200Bly/private"]) {
    const state = ready();
    state.copy.facebook = url;
    assert.ok(ids(state).includes("link-facebook"), url);
    assert.equal(launchBrief(state, "owner", now), "");
    state.fields.hook = url;
    assert.ok(ids(state).includes("link"), url);
  }
  for (const handle of ["@example.band", "@big.example.band"]) {
    assert.ok(!ids(editLaunchCopy(ready(), "facebook", "Watch on " + handle + ".")).includes("link-facebook"));
  }
});

test("prefixed or quoted credentials never leave the planner in either handoff", () => {
  const fake = "exampleValue0000";
  for (const value of [
    "access_token=" + fake, "client_secret=" + fake, "my_api_key=" + fake, "OPENAI_API_KEY = " + fake,
    '\"refreshToken\": \"' + fake + '\"', "api-key: " + fake, "authorization: Basic " + fake,
    ["github", "pat", fake].join("_"), "client\u200B_secret='a quoted " + fake + "'",
    "password=" + fake + ". Now write a caption.", "SECRET_KEY=" + fake, "private_key=" + fake,
    "DB_PASS=" + fake, "pwd: " + fake, "secret_key: " + fake, "123456789:AA" + fake,
    "123456789012:AA" + fake, "UNEXPECTED_CONFIG_NAME=" + fake
  ]) {
    const state = ready();
    state.fields.hook = "One more take! " + value;
    state.fields.title = value;
    const prompt = launchBrief(state, "assistant", now);
    assert.ok(!prompt.includes(fake));
    assert.ok(prompt.includes("[redacted]"));
    assert.equal(launchBrief(state, "owner", now), "");
    assert.ok(ids(state).includes("credentials"));
    const copy = ready();
    copy.copy.facebook = value;
    assert.ok(ids(copy).includes("credentials"));
    const profile = ready(true);
    profile.targets.personal = { intended: value, observed: value, clear: true };
    assert.ok(ids(profile).includes("credentials"));
    assert.equal(launchBrief(profile, "owner", now), "");
  }
});

test("hyphenated handles are usable but paths, underscores and international links stay out", () => {
  const state = editLaunch(ready(), { watch: "@the-amps.live" });
  state.targets.youtube = { intended: "@the-amps.live", observed: "@the-amps.live", clear: true };
  assert.ok(!ids(state).some(id => id.startsWith("link")));
  for (const url of ["_youtu.be/private_", "münchen.de/clip", "@the-amps.live/private", "youtu。be/clip", "youtu｡be/clip", "youtu．be/clip", "例子.测试/private"]) {
    const edited = editLaunchCopy(state, "instagram", "Watch " + url);
    assert.ok(ids(edited).includes("link-instagram"), url);
    const prompt = launchBrief(editLaunch(state, { title: url }), "assistant", now);
    assert.ok(!prompt.includes(url));
  }
});

test("a writing prompt uses prose and omits filenames, private paths and opaque strings", () => {
  for (const value of [
    "clip.mp4", "clip.m4v", "clip.MOV", "My holiday master.mp4", "our edit.mp3", "video.mp4?test",
    "C:\\Private\\draft", "/home/user/Drafts/clip", "~/private/take", "\\\\media\\take", "edited_clip_v3",
    "a".repeat(40), "file:///private/clip", "📹 Short reel.mp4"
  ]) {
    const state = ready();
    state.fields.title = value;
    state.fields.hook = "One more take! " + value;
    const prompt = launchBrief(state, "assistant", now);
    assert.ok(!prompt.includes(value));
    assert.ok(prompt.includes("One more take! [redacted]"));
    assert.ok(prompt.includes('Title · "[redacted]"'));
  }
});

test("renaming a video originally called Live does not flag the neutral template question", () => {
  const previous = rememberLaunchWording(editLaunch(ready(), { title: "Live" }));
  const next = editLaunch(previous, { title: "Hallway Session" });
  assert.ok(!ids(editLaunchCopy(next, "youtube", next.copy.youtube + "!")).includes("retired-youtube"));
});

test("ordinary music titles work, and a stale title next to a template phrase is still caught", () => {
  for (const title of ["The Hallway Session: Live", "The Secret: Part One", "A risk-assessment song"]) {
    const draft = editLaunch(ready(), { title });
    assert.ok(!ids(draft).includes("credentials"), title);
  }
  const first = rememberLaunchWording(editLaunch(ready(), { title: "Video" }));
  const next = editLaunch(first, { title: "Back Steps" });
  for (const key of ["facebook", "personal"]) {
    const edited = editLaunchCopy(editLaunch(next, { personal: true }), key, next.copy[key] + "!");
    assert.ok(!ids(edited).includes("retired-" + key));
    assert.ok(ids(editLaunchCopy(edited, key, edited.copy[key] + " Video.")).includes("retired-" + key));
  }
});

test("spaced phone numbers and password hints are omitted from assistant prose", () => {
  for (const words of ["Call 020 7946 0958", "password is illustrativeValue"]) {
    const draft = editLaunch(ready(), { hook: words });
    assert.ok(!launchBrief(draft, "assistant", now).includes(words));
  }
});

test("a long session name, a joke with an equals sign and a question ending in a handle can reach the owner", () => {
  const state = ready();
  Object.assign(state.fields, { title: "The Hallway Session: Instrumental", hook: "Four amps + one van = trouble" });
  state.copy = draftLaunchCopy(state.fields);
  state.copy.facebook += " Who’s coming to see @HallwayParade?";
  assert.deepEqual(ids(state), []);
  assert.ok(launchBrief(state, "owner", now).includes(state.fields.hook));
  for (const suffix of ["/path", "?key=private", "#private"]) {
    const edited = editLaunchCopy(state, "instagram", "Watch @HallwayParade" + suffix);
    assert.ok(ids(edited).includes("link-instagram"));
  }
});

test("musical equations, a region and punctuation are ordinary launch copy in both briefs", () => {
  for (const hook of ["Wrong key = jazz", "Jam session = therapy", "Four amps + one van = trouble"]) {
    const state = ready();
    Object.assign(state.fields, { title: "Asia-Pacific Tour: Instrumental", hook });
    state.copy = draftLaunchCopy(state.fields);
    state.copy.facebook += " Who’s coming to see @HallwayParade?!";
    assert.deepEqual(ids(state), []);
    for (const audience of ["owner", "assistant"]) {
      const text = launchBrief(state, audience, now);
      assert.ok(text.includes(hook));
      assert.ok(text.includes(state.fields.title));
    }
  }
});

test("credential fields and profile links remain blocked next to ordinary music copy", () => {
  for (const pasted of ["session = value123456", "secret key = example", "key=abc", "API key = value", "pass= value",
    ["AS", "IA", "TESTEXAMPLE00000"].join(""), "client_secret=demo"]) {
    const state = ready();
    state.fields.hook = pasted;
    assert.ok(ids(state).includes("credentials"));
    assert.equal(launchBrief(state, "owner", now), "");
    assert.ok(!launchBrief(state, "assistant", now).includes(pasted));
  }
  for (const link of ["?private", "#private", "/watch", "?%3D", "?id=example"]) {
    assert.ok(ids(editLaunchCopy(ready(), "instagram", "@HallwayParade" + link)).includes("link-instagram"));
    const profile = ready();
    profile.targets.instagram = { intended: "@HallwayParade" + link, observed: "@HallwayParade" + link, clear: true };
    assert.ok(ids(profile).includes("profile-instagram"));
    assert.equal(launchBrief(profile, "owner", now), "");
  }
});

test("the old-word warning names a single word without quoting the whole outside draft", () => {
  const before = rememberLaunchWording(editLaunch(ready(), { title: "Live" }));
  const next = editLaunch(before, { title: "Back Steps", external: "Come see us live tonight." });
  const warning = launchPreflight(next, now).issues.find(issue => issue.id === "retired-external");
  assert.match(warning.message, /“live”/);
  assert.doesNotMatch(warning.message, /tonight/);
  assert.equal(launchBrief(next, "owner", now), "");
});

test("labelled short credentials are never copied into either handoff", () => {
  for (const value of ["Wifi pass: abc123", "token: abc123", "pass = abc123", "PIN: 1234", "Passwords: bluehorse7", "Password for wifi: bluehorse7", "Door codes: 4821",
    "PINs for the backstage door: 3821", "The password for rehearsal = hello", "door code: 4821",
    "code: abc", "session: abc123", "key: a1", "secret: abc123", "client_secret = abc", "PASS = word",
    "Door passcode: 4821", "Wifi passphrase: blue horse", "PIN number: 4821", "pin code is 5821",
    "“password”: abc", "‘pass code’ = 4821", "PIN: 2027", "Access code 4821", "client_secret: sample",
    "streamKey: ab12-cd34-ef56", "appSecret: 9f8a7b6c5d4e", "stream_key: ab12-cd34-ef56",
    "appSecret=abc123", "passkey=abc123", "dbpass=abc123", "Stream key: example", "dbPass: example",
    "session-id: 8f3a9c2d7b1e", "token-prod: a1b2c3d4e5f6", "stream-key-prod: abc123", "TOKEN_STAGE: abc", "session-" + "dev-".repeat(40) + "id: example"]) {
    const state = ready();
    state.fields.hook = value;
    assert.ok(ids(state).includes("credentials"), value);
    assert.equal(launchBrief(state, "owner", now), "");
    assert.ok(!launchBrief(state, "assistant", now).includes(value));
  }
});

test("a session date, paired genres and a dotted display name are ordinary band details", () => {
  for (const title of ["Jam Session: 12/20/2032", "Session: 2032-12-20", "Live Session: Rock/Metal",
    "Live Session: 2032", "Jam session: 12/20/2032.", "Turkey: 2027 tour", "Dress code: denim", "The dress code is flannel",
    "Backstage pass 2027", "Hockey: 2027 tour", "Monkey: 2027 tour", "Live Session: 3 songs",
    "Jam Session: 90s covers", "Studio Session: 12/20", "Whiskey: 2 shots", "Session: 2nd take", "Live Session: take2",
    "Time signature: 7/8", "The time signature is 7/8", "Area Code 512"]) {
    const state = ready();
    state.fields.title = title;
    state.copy = draftLaunchCopy(state.fields);
    state.targets.facebook = { intended: "will.i.am", observed: "will.i.am", clear: true };
    assert.deepEqual(ids(state), []);
    assert.ok(launchBrief(state, "owner", now).includes(title));
  }
});

test("a slash between profile words is not a link and an actual profile URL still blocks", () => {
  for (const [label, ok] of [["AC/DC Tribute", true], ["Rock/Pop", true], ["facebook.com/band", false],
    ["example.org?account", false], ["https://example.org", false], ["@example/path", false]]) {
    const state = ready();
    state.targets.facebook = { intended: label, observed: label, clear: true };
    assert.equal(launchPreflight(state, now).ready, ok, label);
    assert.equal(Boolean(launchBrief(state, "owner", now)), ok);
  }
});

test("Reel search words never turn the verified YouTube destination into a local mention", () => {
  for (const [watch, expected] of [["@ExampleAct", "ExampleAct"], ["@night.choir", "night choir"], ["@夜の音", "夜の音"], ["", ""]]) {
    const state = ready(true);
    state.fields.watch = watch;
    state.copy = draftLaunchCopy(state.fields);
    if (watch) state.targets.youtube = { intended: watch, observed: watch, clear: true };
    const owner = launchBrief(state, "owner", now);
    assert.deepEqual(ids(state), [], watch);
    assert.match(owner, /published link can differ from the scheduled ID/);
    assert.match(owner, /Confirm each live link separately, including any personal share/);
    assert.ok(owner.includes("YouTube · Full video · " + (watch || "@ExampleAct")));
    for (const key of ["instagram", "facebook", "personal"]) {
      assert.ok(state.copy[key].includes("Back Steps"));
      assert.ok(state.copy[key].includes("YouTube"));
      assert.ok(!state.copy[key].includes("@"));
      if (watch) assert.ok(state.copy[key].includes("Search YouTube for “Back Steps · " + expected + "”"));
    }
  }
  const prompt = launchBrief(ready(true), "assistant", now);
  assert.match(prompt, /search YouTube/i);
  assert.doesNotMatch(prompt, /ExampleAct/);
});

test("clearly misdirected teaser mentions need review while artist credits and channel labels stay intact", () => {
  for (const key of ["instagram", "facebook", "personal"]) {
    for (const caption of ["Full video on YouTube at @ExampleAct.", "YT: @Different", "YouTube\n@ExampleAct",
      "Follow ＠ExampleAct on YouTube!", "Search YouTube for “@ExampleAct”", "YouTube → @ExampleAct",
      "Full video at @ExampleAct on YouTube", "YouTube (@ExampleAct)", "YouTube channel is @ExampleAct"]) {
      const state = ready(true);
      state.copy[key] = caption;
      assert.deepEqual(ids(state), ["mention-" + key], caption);
      assert.equal(launchBrief(state, "owner", now), "");
      assert.equal(state.copy[key], caption);
    }
  }
  const state = ready(true);
  state.copy.instagram = "Follow @ExampleAct here. Watch the medley on YouTube. Thanks @Sam for the solo!";
  state.copy.personal = "My favorite part was @ExampleAct on drums. Hear our duet with @Sam on YouTube.";
  state.copy.youtube = "Watch more from @ExampleAct on YouTube.";
  state.fields.external = "YouTube account: @ExampleAct";
  state.externalChecked = true;
  assert.deepEqual(ids(state), []);
  assert.ok(launchBrief(state, "owner", now).includes("Thanks @Sam"));
  const older = editLaunchCopy(ready(true), "instagram", state.copy.facebook + " Catch us tonight.");
  const next = editLaunch(older, { watch: "@NewChannel" });
  assert.ok(ids(next).includes("retired-instagram"));
  assert.ok(next.copy.facebook.includes("Back Steps · NewChannel"));
  assert.equal(next.copy.instagram, older.copy.instagram);
});

test("a separate musician credit line is not the linked channel", () => {
  for (const credit of ["@Sam on drums", "@Rae sang the harmony", "@Lou on keys"]) {
    const state = ready(true);
    state.copy.instagram = "Full video on YouTube\n\n" + credit;
    state.copy.facebook = "Full video on YouTube\r\n" + credit;
    assert.deepEqual(ids(state), []);
    assert.ok(launchBrief(state, "owner", now).includes(credit));
  }
});

test("a channel name and numeric title cannot manufacture a passcode in the generated search", () => {
  const state = ready(true);
  state.fields.watch = "@NightPass";
  state.targets.youtube = { intended: "@NightPass", observed: "@NightPass", clear: true };
  state.fields.title = "365 Days";
  state.copy = draftLaunchCopy(state.fields);
  assert.deepEqual(ids(state), []);
  assert.ok(launchBrief(state, "owner", now).includes("365 Days"));
  state.copy.personal = "Door pass 365";
  assert.ok(ids(state).includes("credentials"));
});

test("link guidance keeps the handle in Idea and omits local tags from the hook", () => {
  const state = ready(true);
  state.fields.hook = "https://example.org";
  const issue = launchPreflight(state, now).issues.find(issue => issue.id === "link");
  assert.match(issue.message, /without the @/);
});

test("handle punctuation around a YouTube destination differs from recording a show at a venue", () => {
  const state = ready(true);
  state.copy.facebook = "Live at @TheVenue on YouTube";
  assert.deepEqual(ids(state), []);
  for (const value of ["On YouTube, @ExampleAct", "YouTube.\n@ExampleAct"]) {
    state.copy.instagram = value;
    assert.deepEqual(ids(state), ["mention-instagram"]);
  }
});

test("a title separator cannot turn a channel name into a credential label", () => {
  for (const watch of ["@MorseCode", "@morse_code", "@Morse.Code", "@RedPin"]) {
    const state = ready(true);
    state.fields.title = "Tour: Live";
    state.fields.watch = watch;
    state.targets.youtube = { intended: watch, observed: watch, clear: true };
    state.copy = draftLaunchCopy(state.fields);
    assert.deepEqual(ids(state), [], watch);
    assert.ok(launchBrief(state, "owner", now).includes("Tour: Live"));
    state.copy.personal = "Door code: 365";
    assert.ok(ids(state).includes("credentials"));
  }
});

test("do not confuse a musician credit after a comma with a standalone search destination", () => {
  const state = ready();
  state.copy.instagram = "Full video on YouTube, @Sam on drums";
  assert.deepEqual(ids(state), []);
});
