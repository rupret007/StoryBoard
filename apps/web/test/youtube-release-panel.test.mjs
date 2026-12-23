import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const future = { visibility: "schedule", local: "2040-12-23T17:00", timeZone: "America/Chicago" };
const target = { id: "t", platform: "youtube", enabled: true, caption: "Draft words", title: "Draft title", tags: [], accountLabel: "Test Channel", accountExternalId: "my-channel",
  status: "pending", externalPostId: null, youtubeRelease: null, youtube: null };
const post = { id: "post", media: { kind: "video", filename: "clip.mp4", publicUrl: "/social/media/id/file" }, targets: [target], sendLogs: [] };
const upload = { targetId: "source", postId: "old", needsCheck: true, channel: "Test Channel", channelId: "my-channel", title: "Rehearsal", caption: "Room take",
  tags: ["live"], madeForKids: null, metadataHash: null, uploadedAt: "2030-01-01T00:00:00Z", restrictions: [] };

function mount(props, api = async () => { throw new Error("unused"); }) {
  let component;
  const panel = loadWebModule("../src/app/(app)/social/youtube-release-panel.tsx", {
    imports: { react: { useState: (initial) => component.useState(initial) } },
    // The harness runs in its own realm. Share Error so instanceof matches the page.
    globals: { Error, TextEncoder }
  });
  component = mountComponent(panel.YouTubeReleasePanel);
  const changes = [];
  const all = { api, post, target, original: target, editable: true, live: true, canManageVideos: true, connectHref: "/connect",
    canCheck: false, onChange: (patch) => { changes.push(patch); Object.assign(all, { target: { ...all.target, ...patch } }); }, onChecked: (value) => changes.push(value), ...props };
  return { panel, changes, all, tree: () => elements(component.render(all)) };
}

const flat = (nodes) => nodes.flatMap((node) => [node.props?.children].flat()).filter((child) => typeof child === "string").join(" ");
const summary = (nodes) => Object.fromEntries(nodes.filter((node) => node.props?.label && node.props?.value !== undefined).map(({ props }) => [props.label, props.value]));
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("an untouched draft shows every fact and stays private", () => {
  const view = mount({});
  assert.deepEqual(summary(view.tree()), { Channel: "Test Channel", Video: "New upload: clip.mp4", Audience: "Not made for kids",
    Action: "Keep private", "Date, time and zone": "No public release" });
  const checked = view.tree().filter((node) => node.type === "input" && node.props.name === "youtube-release-t" && node.props.checked);
  assert.equal(checked.length, 1);
  assert.equal(view.panel.youtubeDecisionLine(target), null);
  assert.equal(view.panel.youtubeReleaseProblem(target, post.media), null);
  for (const label of view.tree().filter((node) => node.type === "label" && node.props.className?.includes("flex"))) {
    assert.match(label.props.className, /min-h-11/);
  }
});

test("a schedule shows its local time and zone, and blocks approval while incomplete or past", () => {
  const view = mount({ target: { ...target, youtubeRelease: future } });
  assert.match(summary(view.tree())["Date, time and zone"], /Dec 23, 2040, 5:00 PM CST \(America\/Chicago\)/);
  assert.match(view.panel.youtubeDecisionLine({ ...target, youtubeRelease: future }), /Test Channel · Schedule a public release · .*CST/);
  for (const youtubeRelease of [{ ...future, local: "" }, { ...future, local: "2020-01-01T10:00" }, { ...future, local: "2040-11-04T01:30" }]) {
    assert.ok(view.panel.youtubeReleaseProblem({ ...target, youtubeRelease }, post.media));
  }
  assert.match(view.panel.youtubeReleaseProblem({ ...target, youtubeRelease: { visibility: "public" } }, null), /Attach a finished video/);
});

test("choosing an existing upload checks it first, then locks in YouTube's own details", async () => {
  const calls = [];
  let checked = false;
  const view = mount({}, async (path, init) => {
    calls.push([init?.method ?? "GET", path, init?.json]);
    if (init?.method === "POST") { checked = true; return post; }
    return { uploads: [checked ? { ...upload, needsCheck: false, madeForKids: true, metadataHash: "a".repeat(64) } : upload] };
  });
  view.tree().find((node) => node.type === "input" && node.props.name === "youtube-release-t-video" && !node.props.checked).props.onChange();
  await settle();
  view.tree().find((node) => node.type === "select").props.onChange({ target: { value: "source" } });
  await settle(); await settle();
  assert.deepEqual(calls.map(([method, path]) => `${method} ${path}`),
    ["GET /social/youtube/uploads", "POST /social/posts/old/youtube-check", "GET /social/youtube/uploads"]);
  assert.deepEqual({ ...calls[1][2] }, { targetId: "source" });
  const change = view.changes.at(-1);
  assert.equal(change.youtubeRelease.sourceTargetId, "source");
  assert.equal(change.youtubeMetadataHash, "a".repeat(64));
  assert.equal(change.caption, "Room take");
  const facts = summary(view.tree());
  assert.equal(facts.Video, "Existing upload: Rehearsal");
  assert.equal(facts.Audience, "Made for kids");
  assert.match(flat(view.tree()), /Nothing is uploaded again/);
});

test("an upload-only login gets a reconnect step, and members get no release controls", () => {
  const view = mount({ canManageVideos: false, target: { ...target, youtubeRelease: { visibility: "public" } } });
  assert.equal(view.tree().find((node) => node.type === "a").props.href, "/connect");
  const member = mount({ editable: false });
  assert.equal(member.tree().some((node) => node.type === "input"), false);
  assert.equal(summary(member.tree()).Action, "Keep private");
});

test("a reopened release shows confirmed time and limits, and a failed check keeps them", async () => {
  const receipt = { state: "scheduled", checkedAt: "2040-12-01T18:00:00.000Z", publishAt: "2040-12-23T23:00:00.000Z", publishedAt: null,
    processing: false, madeForKids: false, title: "Rehearsal", restrictions: ["Age restricted"], watchPage: "not_checked" };
  const view = mount({ editable: false, canCheck: true, target: { ...target, youtubeRelease: future, youtube: receipt } },
    async () => { throw new Error("YouTube could not be reached."); });
  assert.match(flat(view.tree()), /YouTube has the release set for .*5:00 PM CST/);
  assert.match(flat(view.tree()), /Age restricted/);
  view.tree().find((node) => node.props?.["data-testid"] === "youtube-check").props.onClick();
  await settle();
  assert.match(flat(view.tree()), /could not be reached/);
  assert.match(flat(view.tree()), /YouTube has the release set for/);
  assert.equal(view.changes.length, 0);
});

test("Approvals shows the release before Execute and the provider result after it", () => {
  const { SocialReleasePreview } = loadWebModule("../src/app/(app)/approvals/social-release-preview.tsx");
  const payload = { targets: [{ platform: "youtube", enabled: true, accountLabel: "Test Channel", title: "Rehearsal",
    youtubeRelease: { ...future, sourceTargetId: "source" }, youtubeMadeForKids: true }] };
  const text = (tree) => elements(tree).flatMap((node) => [node.props?.children].flat()).filter((child) => typeof child === "string").join(" ");
  const before = text(SocialReleasePreview({ payload, waiting: true }));
  for (const fact of [/Test Channel/, /Existing upload: Rehearsal/, /Made for kids/, /Schedule a public release/, /5:00 PM CST/]) assert.match(before, fact);
  const stale = structuredClone(payload);
  stale.targets[0].youtubeRelease.local = "2020-01-01T10:00";
  assert.match(text(SocialReleasePreview({ payload: stale, waiting: true })), /will refuse this release/);
  const after = text(SocialReleasePreview({ waiting: false, payload: { ...payload, executionResult: { socialMode: "real", results: [
    { platform: "youtube", deliveryState: "private_upload", youtubeState: "scheduled", youtubePublishAt: "2040-12-23T23:00:00.000Z", youtubeCheckedAt: "2040-12-01T18:00:00.000Z" }] } } }));
  assert.match(after, /Scheduled on YouTube - confirmed, not public yet/);
  assert.equal(SocialReleasePreview({ payload: { targets: [{ platform: "facebook", enabled: true }] }, waiting: true }), null);
});

test("only the current YouTube account can release, and a schedule never approves another destination", () => {
  const options = { live: true, canManageVideos: true, otherDestinations: ["Facebook", "Instagram"] };
  const view = mount({ ...options, target: { ...target, youtubeRelease: future } });
  const problem = (patch, mode = options) => view.panel.youtubeReleaseProblem({ ...target, ...patch }, post.media, mode);
  assert.equal(problem({}), null);
  assert.match(problem({ youtubeRelease: future }), /separately/);
  assert.equal(problem({ youtubeRelease: future }, { ...options, otherDestinations: [] }), null);
  assert.match(flat(view.tree()), /Use YouTube only/);
  for (const visibility of ["public", "unlisted", "schedule"]) {
    assert.match(problem({ youtubeRelease: visibility === "schedule" ? future : { visibility } },
      { ...options, canManageVideos: false }), /Reconnect/);
  }
  assert.match(problem({}, { ...options, canManageVideos: false }), /Reconnect/);
  assert.match(view.panel.youtubeReleaseProblem(target, { ...post.media, publicUrl: "https://example.test/movie.mp4" }, options), /Attach/);
});

test("an empty source list cannot fall through to uploading the attached file", async () => {
  const view = mount({}, async () => ({ uploads: [{ ...upload, channelId: "other-channel" }] }));
  const radio = (checked) => view.tree().find((node) => node.type === "input" && node.props.name === "youtube-release-t-video" && node.props.checked === checked);
  radio(false).props.onChange();
  assert.match(view.panel.youtubeReleaseProblem(view.all.target, post.media), /Choose a private/);
  await settle();
  assert.match(flat(view.tree()), /No private upload/);
  assert.match(view.panel.youtubeReleaseProblem(view.all.target, post.media), /Choose a private/);
  radio(false).props.onChange();
  assert.equal(view.panel.youtubeReleaseProblem(view.all.target, post.media), null);
  assert.equal(view.all.target.youtubeRelease.visibility, "private");
});

test("YouTube metadata limits count bytes and quoted tags without truncating approved text", () => {
  const { panel } = mount({});
  const problem = (patch) => panel.youtubeReleaseProblem({ ...target, ...patch }, post.media);
  assert.equal(problem({ title: "t".repeat(100), caption: "é".repeat(2500) }), null);
  assert.match(problem({ title: "t".repeat(101) }), /100/);
  assert.match(problem({ title: "Bad <title>" }), /angle brackets/);
  assert.match(problem({ caption: "é".repeat(2501) }), /bytes/);
  assert.match(problem({ caption: "No <links>" }), /angle brackets/);
  assert.match(problem({ tags: Array(12).fill("a " + "b".repeat(38)) }), /500/);
  assert.equal(problem({ tags: Array(12).fill("b".repeat(40)) }), null);
  assert.equal(problem({ tags: Array(20).fill("hello"), youtubeRelease: { visibility: "public", sourceTargetId: "prior" },
    youtubeMetadataHash: "a".repeat(64) }), null);
});

test("mixed or expired YouTube schedules also block Approvals, and ambiguous readback cannot claim a release", () => {
  const { SocialReleasePreview, youtubeApprovalProblem } = loadWebModule("../src/app/(app)/approvals/social-release-preview.tsx");
  const row = { ...target, youtubeRelease: future, accountAdapterMode: "real" };
  assert.match(youtubeApprovalProblem({ targets: [row, { platform: "facebook", enabled: true }] }), /separately/);
  assert.equal(youtubeApprovalProblem({ targets: [row, { platform: "facebook", enabled: false }] }), null);
  assert.match(youtubeApprovalProblem({ targets: [{ ...row, youtubeRelease: { ...future, local: "2020-01-01T00:00" } }] }), /future/);
  const observed = { platform: "youtube", deliveryState: "published", youtubeState: "public", posted: true,
    youtubeCheckedAt: "2040-12-23T23:05:00.000Z", externalPostId: "example" };
  const approval = (patch, accountAdapterMode = "real") => flat(elements(SocialReleasePreview({
    payload: { targets: [{ ...row, accountAdapterMode }], executionResult: { socialMode: "real", results: [{ ...observed, ...patch }] } },
    waiting: false
  })));
  assert.match(approval({}), /Public post confirmed/);
  assert.match(approval({ deliveryState: "unknown" }), /unconfirmed/);
  assert.match(approval({ youtubeApprovalMismatch: true }), /differs from your approval/);
  assert.doesNotMatch(approval({}, "mock"), /Public post confirmed/);
  const receipt = { state: "public", publishedAt: "2040-12-23T22:00:00.000Z", approvalMismatch: true, restrictions: [] };
  const mismatch = mount({ editable: false, target: { ...row, status: "unknown", youtube: receipt } });
  assert.match(flat(mismatch.tree()), /differs from your approval/);
  assert.doesNotMatch(flat(mismatch.tree()), /Public since|watch link/);
});

test("a single safe watch link requires verified public playback status, never an arbitrary provider URL", () => {
  const receipt = { state: "public", processing: false, publishedAt: "2040-12-23T22:00:00.000Z", restrictions: [], watchPage: "reachable" };
  const row = { ...target, status: "posted", externalPostId: "test_video1", youtube: receipt, externalPostUrl: "https://elsewhere.invalid/" };
  const links = (patch, live = true) => mount({ live, editable: false, target: { ...row, ...patch } })
    .tree().filter(node => node.type === "a" && node.props.children === "Watch on YouTube");
  const [watch] = links({});
  assert.equal(watch.props.href, "https://www.youtube.com/watch?v=test_video1");
  assert.equal(watch.props.rel, "noopener noreferrer");
  assert.equal(links({}, false).length, 0);
  for (const patch of [
    { status: "simulated" }, { status: "unknown" }, { status: "pending" }, { externalPostId: null },
    { externalPostId: "test_video1&next=abc" }, { youtube: { ...receipt, approvalMismatch: true } },
    { youtube: { ...receipt, processing: true } }, { youtube: null },
    ...["private", "unlisted", "scheduled", "processing", "failed"].map(state => ({ youtube: { ...receipt, state } }))
  ]) assert.equal(links(patch).length, 0);
});
