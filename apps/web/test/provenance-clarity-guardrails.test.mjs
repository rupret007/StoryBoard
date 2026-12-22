import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

const read = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string")).join(" ");

const { ProvenanceBadge, SampleDataBadge } = loadWebModule("../src/components/provenance-badge.tsx", {
  imports: { "next/link": { __esModule: true, default: "next-link" }, "lucide-react": { ExternalLink: () => null } }
});
const { replyProvenance, opportunityProvenance, venueProvenance, socialSendProvenance } = loadWebModule("../src/lib/provenance.ts");

const HANGAR_NOTES = "Fictional demo venue. Booking email: booking@hangar-nine.example.test";

/** The real component tree ProvenanceBadge renders, with the nested SampleDataBadge expanded. */
function render(props) {
  const expand = (node) => {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== "object") return node;
    if (node.type === SampleDataBadge) return expand(SampleDataBadge(node.props));
    return { ...node, props: { ...node.props, children: expand(node.props?.children) } };
  };
  return expand(ProvenanceBadge(props));
}

test("Deals, Booking Inbox, Dashboard, Social, Calendar and Venues wire the shared provenance components", () => {
  const wiring = {
    "app/(app)/booking-inbox/deal-flow-panel.tsx": /<ProvenanceBadge provenance=\{deal\.provenance\}/,
    "app/(app)/booking/booking-client.tsx": /<ProvenanceBadge provenance=\{opportunityProvenance\(o, artistSlug\)\}/,
    "app/(app)/booking-inbox/booking-inbox-client.tsx": /const provenance = replyProvenance\(reply, artistSlug\);[\s\S]*?<ProvenanceBadge provenance=\{reply\.analysisMode === "logged" && !provenance\.actionHref\s*\? \{ \.\.\.provenance, noLinkExplanation: "No original link saved" \}\s*: provenance\}/,
    "app/(app)/booking-inbox/reply-triage-panel.tsx": /<ProvenanceBadge input=/,
    "app/(app)/dashboard/who-we-pitched.tsx": /<SampleDataBadge reason=\{row\.sampleReason\}/,
    "app/(app)/social/social-client.tsx": /<ProvenanceBadge provenance=\{socialSendProvenance\(log, workspace\.demoLocked\)\}/,
    "app/(app)/calendar/page.tsx": /<SampleDataBadge reason=\{sampleReason\}/,
    "app/(app)/venues/venues-client.tsx": /<ProvenanceBadge provenance=\{venueProvenance\(/
  };
  for (const [file, pattern] of Object.entries(wiring)) assert.match(read(file), pattern, file);
  assert.match(read("app/(app)/venues/venues-client.tsx"), /<SampleDataBadge reason=\{sample\.sampleReason\}/);
  // The deal list carries provenance computed on the server, so buyer emails never reach the browser.
  const api = readFileSync(new URL("../../api/src/booking/deal-flow.service.ts", import.meta.url), "utf8");
  assert.match(api, /provenance: resolveRecordProvenance\(\{/);
  assert.match(api, /hasBuyerEmail: Boolean/);
});

test("every section says what it shows in a page subtitle", () => {
  for (const file of ["app/(app)/booking/page.tsx", "app/(app)/booking-inbox/tab.tsx", "app/(app)/dashboard/page.tsx", "app/(app)/social/page.tsx",
    "app/(app)/calendar/page.tsx", "app/(app)/venues/page.tsx", "app/(app)/settings/page.tsx", "app/(app)/show-day/page.tsx"]) {
    assert.match(read(file), /<PageHeader[\s\S]*?description=/, file);
  }
});

test("external sources open in a new tab with rel=noopener noreferrer", () => {
  const tree = render({ input: { channel: "instagram", permalink: "https://www.instagram.com/p/abc123/" } });
  const link = elements(tree).find((node) => node.type === "a");
  assert.ok(link, "an external link renders");
  assert.equal(link.props.href, "https://www.instagram.com/p/abc123/");
  assert.equal(link.props.target, "_blank");
  assert.equal(link.props.rel, "noopener noreferrer");
  assert.match(link.props.className, /\bmin-h-11\b/);
  assert.match(text(tree), /Open on Instagram/);
  assert.match(text(tree), /Instagram DM/);
});

test("internal sources use the app router link, not a new tab", () => {
  const tree = render({ input: { channel: "email", internalHref: "/booking?tab=replies#reply-1", internalLabel: "Open in Inbox" } });
  const link = elements(tree).find((node) => node.type === "next-link");
  assert.equal(link.props.href, "/booking?tab=replies#reply-1");
  assert.equal(link.props.target, undefined);
  assert.equal(elements(tree).some((node) => node.type === "a"), false);
});

test("the Hangar 9 card is labeled Sample data and says why nothing opens", () => {
  const reply = {
    id: "r1", recipientId: "demo-rcpt-hangar-nine", providerThreadId: "logged:demo-rcpt-hangar-nine", fromEmail: "",
    snippet: "Love the demos! Could you play Thursday, January 14 for $250?", evidence: { channel: "instagram", loggedBy: "op" },
    recipient: { id: "demo-rcpt-hangar-nine", prospect: { name: "Hangar 9 Listening Room", notes: HANGAR_NOTES } }
  };
  const provenance = replyProvenance(reply, "stalemate");
  assert.equal(provenance.isSample, true);
  assert.equal(provenance.sourceLabel, "Instagram DM");
  const tree = render({ provenance });
  const all = text(tree);
  assert.match(all, /Sample data/);
  assert.match(all, /Fictional demo venue \(not a real offer\)/);
  assert.match(all, /Sample demo reply: no real Instagram message exists/);
  assert.equal(elements(tree).some((node) => node.type === "a"), false, "no dead link to a fictional post");
  const badge = elements(tree).find((node) => node.props?.title);
  assert.match(badge.props.className, /amber/);

  const opportunity = opportunityProvenance({ id: "o1", title: "Hangar 9 Listening Room - winter date", stage: "hold",
    venue: { id: "v1", name: "Hangar 9 Listening Room", city: "Dallas", notes: HANGAR_NOTES } }, "stalemate");
  assert.equal(opportunity.isSample, true);
  assert.equal(opportunity.actionHref, "/venues?venue=v1");
  assert.equal(venueProvenance({ notes: HANGAR_NOTES }, "stalemate").isSample, true);
});

test("records with no link explain that plainly instead of leaving a blank", () => {
  const all = text(render({ input: { channel: "instagram" } }));
  assert.match(all, /Logged from Instagram: no direct link saved yet/);
  assert.match(text(render({ input: {} })), /Manual entry: no external link/);
  const simulated = socialSendProvenance({ platform: "facebook", externalPostId: "mock-1", adapterMode: "mock" });
  assert.equal(simulated.isSample, false);
  assert.match(simulated.noLinkExplanation, /Simulation only/);
  assert.equal(simulated.actionHref, null);
  const demo = socialSendProvenance({ platform: "facebook", externalPostId: "12345", adapterMode: "mock" }, true);
  assert.equal(demo.isSample, true);
  assert.equal(demo.actionHref, null);
  for (const outcome of ["private_upload", "simulated", "processing", "unknown", "failed", undefined]) {
    const unknown = socialSendProvenance({ platform: "youtube", externalPostId: "abcdefghijk", adapterMode: "real", outcome });
    assert.equal(unknown.actionHref, null);
  }
  const real = socialSendProvenance({ platform: "youtube", externalPostId: "dQw4w9WgXcQ", adapterMode: "real", outcome: "sent" });
  assert.equal(real.actionHref, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(real.isSample, false);
});

test("unsafe source URLs never render as links", () => {
  const tree = render({ input: { channel: "instagram", sourceUrl: "javascript:alert(1)", internalHref: "//evil.example" } });
  assert.equal(elements(tree).some((node) => node.type === "a" || node.type === "next-link"), false);
  assert.match(text(tree), /no direct link saved yet/);
});
