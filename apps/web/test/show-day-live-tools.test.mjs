import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

const text = (node) => elements(node).flatMap(({ props }) => [props?.children].flat()).filter((child) => typeof child === "string").join(" ");

function Link() {
  return null;
}

const { ShowDayLiveTools } = loadWebModule("../src/components/show-day-live-tools.tsx", {
  imports: { "next/link": { default: Link } }
});

test("show day offers stage mode and calendar subscribe without sending", () => {
  const stageHref = "/setlists/example-set/stage";
  const attachHref = "/operations?tab=events&event=show-1&focus=details";
  const tree = ShowDayLiveTools({ stageHref, attachHref });
  const links = elements(tree).filter((node) => node.type === Link);
  assert.deepEqual(links.map((node) => [text(node), node.props.href]), [
    ["Open Stage mode", stageHref],
    ["Subscribe to calendar (.ics)", "/calendar#subscribe-calendar"]
  ]);
  assert.match(links[0].props.className, /sb-btn-primary/);
  assert.match(text(tree), /Nothing is sent\./);

  const missing = ShowDayLiveTools({ stageHref: null, attachHref });
  const attach = elements(missing).find((node) => text(node) === "Attach a setlist for Stage mode");
  assert.equal(attach.props.href, attachHref);
  assert.match(attach.props.className, /sb-btn-secondary/, "without a set list there is no primary Stage action");
  assert.equal(elements(missing).some((node) => /mailto:|sms:/.test(node.props?.href ?? "")), false);
});

test("a 390px phone gets one path to each show action: full-width 44px links and no repeat sheet", () => {
  const tree = ShowDayLiveTools({ stageHref: "/setlists/example-set/stage", attachHref: "/operations" });
  const nodes = elements(tree);
  const links = nodes.filter((node) => node.type === Link);
  assert.equal(links.length, 2);
  for (const link of links) {
    assert.match(link.props.className, /\bmin-h-11\b/);
    assert.match(link.props.className, /\bw-full\b/);
  }
  assert.equal(nodes.some((node) => node.type === "button"), false, "no Show actions button repeats the links");
  assert.equal(new Set(links.map((node) => node.props.href)).size, links.length, "each destination appears once");
  assert.match(nodes[0].props.className, /\bmin-w-0\b/);

  const source = readFileSync(new URL("../src/components/show-day-live-tools.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /BottomSheet|Show actions|lg:hidden/);
});
