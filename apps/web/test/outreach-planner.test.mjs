import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const { outreachStages, planOutreachWaves } = createRequire(import.meta.url)("@storyboard/shared");
function mount(path, name, imports = {}) {
  let mounted;
  const components = loadWebModule("../src/app/(app)/" + path + ".tsx", {
    globals: { URL },
    imports: {
      react: {
        useState: (initial) => mounted.useState(initial),
        useRef: (initial) => mounted.useRef(initial)
      },
      "@storyboard/ui": { Badge: "span", SurfaceCard: "section" },
      "next/link": { default: "a" },
      ...imports
    }
  });
  mounted = mountComponent(components[name]);
  return (props) => elements(mounted.render(props));
}

test("activity filters preserve legacy events and show safe source links and reply details", () => {
  const timeline = mount("activity/timeline", "ActivityTimeline");
  const base = {
    action: "profile.saved",
    aggregateType: "Activity",
    aggregateId: "sample",
    createdAt: "2026-12-19"
  };
  const detail = {
    title: "New reply",
    category: "reply",
    summary: "Checking dates",
    providerThreadId: "sample-thread",
    wave: 2,
    externalUrl: "https://example.org"
  };
  const props = {
    events: [
      { ...base, id: "a", metadata: {} },
      { ...base, id: "b", metadata: detail },
      { ...base, id: "c", metadata: { ...detail, externalUrl: "javascript:bad()" } }
    ]
  };
  const rows = () => timeline(props);
  assert.equal(rows().filter((node) => node.type === "li").length, 3);
  assert.equal(rows().filter((node) => node.type === "a").length, 1);
  const visible = rows().map((node) => node.props.children).flat().filter((child) => typeof child === "string").join(" ");
  assert.match(visible, /Profile saved/);
  assert.doesNotMatch(visible, /profile\.saved|sample|Gmail thread/);
  rows()
    .find((node) => node.type === "select")
    .props.onChange({ target: { value: "Replies" } });
  assert.equal(rows().filter((node) => node.type === "li").length, 1);
  assert.ok(rows().some((node) => node.props.children === "Checking dates"));
  assert.ok(rows().some((node) => node.props.children === "Wave 2"));
});

test("planner offers a band-scoped draft only for eligible targets and editors", async () => {
  const calls = [];
  const planner = mount("booking-campaigns/outreach-planner", "OutreachPlanner", {
    "@/lib/api": {
      scopedApiFetch: (artistId) => async (path, init) => {
        calls.push([artistId, path, init.method, init.json.targetId]);
        return { subject: "Support slot", body: "Draft text" };
      }
    }
  });
  const profile = { bandName: "Example Band", targetCapacityMax: 150 };
  const plan = planOutreachWaves(
    [
      { id: "room", kind: "venue", name: "Hall", capacity: 125 },
      { id: "arena", kind: "venue", name: "Arena", capacity: 1000 }
    ],
    profile,
    { now: new Date("2026-12-19") }
  );
  const counts = Object.fromEntries(Object.keys(outreachStages).map((key) => [key, 0]));
  const render = (canManage) =>
    planner({ workspace: { plan, profile, counts }, artistId: "sample", canManage });
  const buttons = (canManage) =>
    render(canManage).filter((node) => node.props.children === "Review pitch draft");
  assert.equal(buttons(false).length, 0);
  assert.equal(buttons(true).length, 1);
  buttons(true)[0].props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(calls, [["sample", "/booking-outreach/pitch-draft", "POST", "room"]]);
  assert.ok(render(true).some((node) => node.props.children === "Draft text"));
});

test("low-ranked replies and follow-ups come first and closed conversations never offer a draft", () => {
  const planner = mount("booking-campaigns/outreach-planner", "OutreachPlanner");
  const profile = { bandName: "Example Band", targetCapacityMax: 100 };
  const lead = (name, status, extra = {}) => ({ id: name, kind: "venue", name, status, ...extra });
  const plan = planOutreachWaves([
    lead("Review now", "qualified", { capacity: 90, hasEmail: true }),
    lead("Review later", "qualified"),
    lead("Asked for dates", "replied", { providerThreadId: "private-thread-id" }),
    lead("Due today", "follow_up_due"),
    lead("Waiting Room", "sent"),
    lead("Draft ready", "drafted"),
    lead("Needs approval", "approval_requested"),
    lead("Sold out", "booked"),
    lead("No thanks", "declined"),
    lead("Huge hall", "qualified", { capacity: 1000 })
  ], profile, { now: new Date("2026-12-19") });
  assert.ok(plan.wave2.some((row) => row.name === "Asked for dates"));
  const nodes = planner({ workspace: { profile, plan }, artistId: "sample", canManage: true });
  const names = (tree) => elements(tree).filter((node) => node.type === "strong").map((node) => node.props.children);
  const order = nodes.filter((node) => node.type === "strong").map((node) => node.props.children);
  assert.deepEqual(order.slice(0, 2).sort(), ["Asked for dates", "Due today"]);
  assert.equal(order[2], "Review now");
  const groups = nodes.filter((node) => node.type === "details" && !node.props["data-testid"]);
  assert.equal(nodes.filter(node => node.props["data-testid"] === "outreach-profile").length, 10);
  assert.deepEqual(names(groups[0]), ["Review later"]);
  assert.deepEqual(names(groups[1]).sort(), ["Draft ready", "Needs approval", "Waiting Room"]);
  assert.deepEqual(names(groups[2]).sort(), ["Huge hall", "No thanks", "Sold out"]);
  assert.equal(new Set(order).size, 10);
  assert.deepEqual(nodes.filter((node) => node.props.children === "Review pitch draft")
    .map((node) => node.props["aria-label"]), ["Review pitch draft for Review now", "Review pitch draft for Review later"]);
  assert.ok(!nodes.some((node) => [node.props.children].flat().includes("private-thread-id")));
});

test("activity filters older booking and reply events by their action and orders recorded dates", () => {
  const timeline = mount("activity/timeline", "ActivityTimeline");
  const events = [
    { id: "one", action: "booking_profile.saved", createdAt: "2026-12-19" },
    { id: "two", action: "booking_reply.logged", createdAt: "2026-12-18" },
    { id: "three", action: "other", createdAt: "2026-12-20", metadata: {
      title: "Venue update", summary: "New contact", category: "booking", occurredAt: "2026-12-01T16:30:00Z"
    } }
  ];
  const rows = () => timeline({ events });
  const titles = () => rows().filter((node) => node.type === "h3").map((node) => node.props.children);
  assert.deepEqual(titles(), ["Booking profile saved", "Booking reply recorded", "Venue update"]);
  rows().find((node) => node.type === "button" && node.props.children === "Booking").props.onClick();
  assert.deepEqual(titles(), ["Booking profile saved", "Venue update"]);
  rows().find((node) => node.type === "button" && node.props.children === "Replies").props.onClick();
  assert.deepEqual(titles(), ["Booking reply recorded"]);
});

test("profile summaries keep links separate from editing, omit private notes and fail closed on bad links", () => {
  const planner = mount("booking-campaigns/outreach-planner", "OutreachPlanner");
  const profile = { bandName: "Example Band" };
  const plan = planOutreachWaves([
    { id: "staff", kind: "venue", name: "Room contact", venueStaff: true },
    { id: "fest", kind: "venue", name: "Park weekend", eventKind: "festival" },
    { id: "private", kind: "venue", name: "Party", eventKind: "private_event" },
    { id: "corp", kind: "venue", name: "Convention", eventKind: "corporate_event" },
    { id: "p", kind: "promoter", name: "P", savedLink: "javascript:alert(1)" },
    { id: "b", kind: "band", name: "B", possibleSource: { style: "Folk", url: "https://musicbrainz.org/artist", checked: "2026-12-21" } },
    { id: "v", kind: "venue", name: "V", notes: "private profile detail", savedLink: "https://bandcamp.com/" }
  ], profile, { now: new Date("2026-12-21") });
  const nodes = planner({ workspace: { plan, profile, counts: {} }, artistId: "sample", canManage: false });
  assert.equal(nodes.filter(n => n.props["data-testid"] === "outreach-profile").length, 7);
  for (const label of ["Festival", "Private event", "Corporate event"]) assert.ok(JSON.stringify(nodes).includes(label));
  assert.match(JSON.stringify(nodes), /Venue staff/);
  assert.equal(nodes.filter(n => n.type === "p" && n.props.children?.[0] === "Capacity \u00b7 ").length, 1);
  const links = nodes.filter(n => n.type === "a" && n.props.target === "_blank");
  assert.deepEqual(links.map(n => n.props.href).sort(), ["https://bandcamp.com/", "https://musicbrainz.org/artist"]);
  assert.ok(links.every(n => n.props.rel === "noopener noreferrer" && n.props.referrerPolicy === "no-referrer"));
  assert.ok(!nodes.some(n => n.props.children === "Review pitch draft"));
  assert.doesNotMatch(JSON.stringify(nodes), /private profile detail|javascript:alert/);
});
