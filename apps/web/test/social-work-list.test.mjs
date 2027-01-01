import assert from "node:assert/strict";
import test from "node:test";
import { buildSocialWeeklyPlan } from "@storyboard/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const source = "../src/app/(app)/social/social-client.tsx";
const imports = {
  "@/lib/api": { scopedApiFetch: () => assert.fail, publicApiBaseUrl: () => "https://api.example.test" },
  "@storyboard/ui": { EmptyState: () => null, SurfaceCard: ({ elevated, ...attrs }) => createElement("section", attrs) }
};
const { SocialClient } = loadWebModule(source, { imports });

function props(posts) {
  return {
    artistId: "band", canManage: true, isOwner: true, showAccounts: false,
    initial: {
      artist: { id: "band", name: "North Wind" }, adapterMode: "mock", posts,
      accounts: [], connections: [], events: [],
      captionDrafting: { llmReady: false, notice: "Template captions - no LLM key is set." }
    }
  };
}

function social(posts) {
  const html = renderToStaticMarkup(createElement(SocialClient, props(posts)));
  assert.doesNotMatch(html, /LLM|Recent sends|pending_approval|scheduled_in_metricool|platform IDs|No drop in review/);
  return html.split('data-testid="social-composer"')[0].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

test("an empty Social workspace points to the first draft before the form", () => {
  assert.match(social([]), /No drafts or posts yet.*note.*Draft captions/);
});

test("a post with an unconfirmed schedule is still listed when there are no drafts", () => {
  const list = social([{ id: "tour", note: "Winter tour dates", status: "scheduled_in_metricool", sendLogs: [],
    targets: [{ platform: "instagram", enabled: true, status: "scheduled_in_metricool" }] }]);
  assert.match(list, /No drafts to review.*Recent posts.*Winter tour dates.*Check the date in Metricool/);
  assert.doesNotMatch(list, /No drafts or posts yet/);
});

test("Social leads with named drafts, who needs to approve and what to check for each post", () => {
  const target = { platform: "instagram", enabled: true, status: "pending", externalPostId: null };
  const draft = { id: "one", note: "Maple Hall ticket giveaway", status: "pending_approval",
    targets: [target], approval: { status: "pending" }, sendLogs: [] };
  const list = social([
    { id: "reference", note: "Tour dates", status: "scheduled_in_metricool", sendLogs: [],
      targets: [{ ...target, status: "scheduled_in_metricool", externalPostId: "private-reference" }] },
    { id: "simulation", note: "Dress rehearsal", status: "simulated", sendLogs: [],
      targets: [{ ...target, status: "simulated" }] },
    draft,
    { ...draft, id: "two", note: "Acoustic encore", targets: [{ ...target, platform: "youtube" }] }
  ]);
  assert.match(list, /Drafts.*Maple Hall ticket giveaway.*Instagram.*owner approval.*Review.*Acoustic encore.*YouTube.*owner approval/);
  assert.match(list, /Recent posts.*Tour dates.*Check the date in Metricool.*Dress rehearsal.*Simulation/);
  assert.doesNotMatch(list, /private-reference|Public post confirmed/);
});

test("campaign drafts with the same goal name their shows and lead to editing, not approval", () => {
  const posts = ["New Year’s Eve at Maple Hall", "Friday at Cedar Theater"].map((showTitle, i) => ({
    id: String(i), showId: i === 0 ? "maple" : undefined, showTitle, note: "Show campaign · Tickets", status: "draft", approval: null, sendLogs: [],
    targets: [{ platform: "instagram", enabled: false, isDraftOnly: true, status: "draft", caption: "Get tickets today" }]
  }));
  const list = social(posts);
  assert.match(list, /New Year’s Eve at Maple Hall.*Instagram.*Tickets.*This week.*Friday at Cedar Theater.*Instagram.*Tickets.*This week/);
  assert.doesNotMatch(list, /owner approval/);

  let component;
  const react = { useState: value => component.useState(value), useRef: value => component.useRef(value), useEffect() {} };
  component = mountComponent(loadWebModule(source, { imports: { ...imports, react } }).SocialClient);
  const render = (canManage = true) => component.render({ ...props(posts), canManage, isOwner: canManage });
  elements(render()).find(node => node.props.id === "post-1").props.onClick();
  const preview = renderToStaticMarkup(render());
  assert.match(preview, /<h2[^>]*>Friday at Cedar Theater<\/h2>.*Get tickets today/s);
  assert.match(preview, /href="\/social\?tab=week"/);
  assert.doesNotMatch(preview, /Awaiting owner approval|social-approve-and-post/);
  assert.doesNotMatch(preview, /Refresh status|Show campaign · Tickets/);
  const viewer = renderToStaticMarkup(render(false));
  assert.match(viewer, /Friday at Cedar Theater.*Get tickets today/s);
  assert.doesNotMatch(viewer, /Edit in|Open show campaign|social-approve-and-post/);

  elements(render()).find(node => node.props.id === "post-0").props.onClick();
  const link = elements(render()).find(node => node.props.children === "Open show campaign");
  assert.equal(link.props.href, "/social?tab=week&show=maple&goal=tickets");
});

test("only campaign drafts point to This week", () => {
  const list = social([{ id: "note", note: "Studio outtakes", status: "draft", targets: [], sendLogs: [] }]);
  assert.match(list, /Studio outtakes.*Saved draft/);
  assert.doesNotMatch(list, /Edit in|Open in/);
});

test("a campaign link selects its show and goal or explains why the show is missing", async () => {
  for (const show of ["maple", "past"]) {
    let component;
    const { CampaignGuide } = loadWebModule("../src/app/(app)/social/campaign-guide.tsx", {
      globals: { AbortController },
      imports: {
        "next/navigation": { useSearchParams: () => new URLSearchParams({ show, goal: "tickets" }) },
        "next/image": {},
        "@/lib/api": { scopedApiFetch: () => async () => ({
          artistId: "band", shows: [{ id: "maple", title: "Maple Hall" }], assets: [], accountCount: 1
        }) },
        react: { useState: value => component.useState(value), useEffect: fn => fn() }
      }
    });
    component = mountComponent(CampaignGuide);
    component.render({ artistId: "band" });
    await new Promise(resolve => setImmediate(resolve));
    const guide = component.render({ artistId: "band" });
    assert.doesNotMatch(renderToStaticMarkup(guide), /Nothing here posts or schedules/);
    const [event, goal] = elements(guide).filter(node => node.type === "select");
    if (show === "maple") {
      assert.equal(event.props.value, "maple");
      assert.equal(goal.props.value, "tickets");
    } else {
      assert.equal(event.props.value, "");
      assert.match(renderToStaticMarkup(guide), /not in the upcoming show list.*Compose/);
    }
  }
});

async function weeklyPhotos(names = ["Encore at Cedar Hall.jpg", "Backstage at Maple Hall.jpg"]) {
  const draft = buildSocialWeeklyPlan({
    artistId: "band", now: new Date("2026-12-28T12:00:00Z"), timeZone: "America/Chicago", voiceKey: "unknown", shows: [],
    assets: names.map((filename, index) => ({ artistId: "band", id: `pic-${index}`, kind: "photo", uploadStatus: "ready", filename }))
  });
  const plan = { ...draft, artistId: "band", status: "drafted" };
  const workspace = props([{ id: "one", note: "Maple Hall ticket giveaway", status: "pending_approval",
    approval: { status: "pending" }, targets: [{ platform: "instagram", enabled: true }], sendLogs: [] }]);
  let component;
  const react = { useState: value => component.useState(value), useRef: value => component.useRef(value), useEffect: fn => fn() };
  const api = { ...imports["@/lib/api"], scopedApiFetch: () => async path => {
    assert.equal(path, "/manager/social-weekly-plans");
    return { artistId: "band", currentWeekStart: plan.weekStart, plans: [plan] };
  } };
  component = mountComponent(loadWebModule(source, {
    globals: { window: { location: { hash: "" } } },
    imports: { ...imports, react, "@/lib/api": api }
  }).SocialClient);
  component.render(workspace);
  await new Promise(resolve => setImmediate(resolve));
  return { photos: plan.items, render: () => component.render(workspace) };
}

test("Social shows one plan decision and distinguishes the saved photos before using a note", async () => {
  const { photos, render } = await weeklyPhotos();
  const tree = render();
  const html = renderToStaticMarkup(tree);
  assert.match(html, /Maple Hall ticket giveaway.*Review.*This week’s plan.*Review plan/s);
  assert.equal(html.match(/needs approval/gi)?.length, 1);
  const section = elements(tree).find(node => node.props["data-testid"] === "social-plan-seeds");
  const review = elements(section).find(node => node.props.children === "Review plan");
  assert.equal(review.props.href, "/social?tab=week#social-weekly-plan-heading");
  const rows = elements(section).filter(node => node.type === "li");
  assert.match(renderToStaticMarkup(rows[0]), /Encore at Cedar Hall\.jpg/);
  assert.match(renderToStaticMarkup(rows[1]), /Backstage at Maple Hall\.jpg/);
  elements(rows[1]).find(node => node.type === "button").props.onClick();
  assert.ok(elements(render()).some(node => node.type === "textarea" && node.props.value === photos[1].idea));
});

test("using a weekly idea keeps unfinished text until the writer chooses Replace note", async () => {
  const { render, photos } = await weeklyPhotos();
  const note = () => elements(render()).find(node => node.props.id === "social-note").props;
  const click = name => elements(render()).find(node => node.type === "button" &&
    (node.props["aria-label"] ?? node.props.children) === name).props.onClick();
  const unfinished = "Leave the lanterns on after our last song";
  note().onChange({ target: { value: unfinished } });
  click("Use note for Encore at Cedar Hall.jpg");
  assert.equal(note().value, unfinished);
  const dialog = elements(render()).find(node => node.type === "dialog");
  assert.match(renderToStaticMarkup(dialog), /Encore at Cedar Hall\.jpg/);
  dialog.props.ref.current = { showModal() {}, close: dialog.props.onClose };
  click("Keep my note");
  assert.ok(!elements(render()).some(node => node.type === "dialog"));
  assert.equal(note().value, unfinished);
  click("Use note for Backstage at Maple Hall.jpg");
  click("Replace note");
  assert.equal(note().value, photos[1].idea);
});

test("when the plan withholds filenames, Social distinguishes the photos and never offers boilerplate as a note", async () => {
  const { render } = await weeklyPhotos(["a".repeat(32) + ".jpg", "b".repeat(32) + ".jpg"]);
  const section = elements(render()).find(node => node.props["data-testid"] === "social-plan-seeds");
  const html = renderToStaticMarkup(section);
  assert.match(html, /Saved photo 1.*Saved photo 2/s);
  assert.doesNotMatch(html, /Use note|Nothing is posted|[ab]{32}/);
});
