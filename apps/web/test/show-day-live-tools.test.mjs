import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const text = (node) => elements(node).flatMap(({ props }) => [props?.children].flat()).filter((child) => typeof child === "string").join(" ");

function Link() {
  return null;
}

function mountTools(navigatorStub = { clipboard: { writeText: async () => { throw new Error("clipboard unavailable"); } } }, windowStub) {
  let mounted;
  const { ShowDayLiveTools } = loadWebModule("../src/components/show-day-live-tools.tsx", {
    imports: {
      "next/link": { default: Link },
      react: { useState: (initial) => mounted.useState(initial) }
    },
    globals: { navigator: navigatorStub, ...(windowStub ? { window: windowStub } : {}) }
  });
  mounted = mountComponent(ShowDayLiveTools);
  return {
    render(props) { return mounted.render(props); }
  };
}

test("show day offers stage mode and calendar subscribe without sending", () => {
  const stageHref = "/setlists/example-set/stage";
  const attachHref = "/operations?tab=events&event=show-1&focus=details";
  const view = mountTools();
  const tree = view.render({ stageHref, attachHref, sheet: "Example Hall" });
  const links = elements(tree).filter((node) => node.type === Link);
  assert.deepEqual(links.map((node) => [text(node), node.props.href]), [
    ["Open Stage mode", stageHref],
    ["Subscribe to calendar (.ics)", "/calendar#subscribe-calendar"]
  ]);
  assert.match(links[0].props.className, /sb-btn-primary/);
  assert.match(text(tree), /Nothing is sent\./);

  const missing = view.render({ stageHref: null, attachHref, sheet: "" });
  const attach = elements(missing).find((node) => text(node) === "Attach a setlist for Stage mode");
  assert.equal(attach.props.href, attachHref);
  assert.match(attach.props.className, /sb-btn-secondary/, "without a set list there is no primary Stage action");
  assert.equal(elements(missing).some((node) => /mailto:|sms:/.test(node.props?.href ?? "")), false);
});

test("a 390px phone gets one path to each show action: full-width 44px links and a copy button", () => {
  const tree = mountTools().render({ stageHref: "/setlists/example-set/stage", attachHref: "/operations", sheet: "Example Hall" });
  const nodes = elements(tree);
  const links = nodes.filter((node) => node.type === Link);
  assert.equal(links.length, 2);
  for (const link of links) {
    assert.match(link.props.className, /\bmin-h-11\b/);
    assert.match(link.props.className, /\bw-full\b/);
  }
  const copy = nodes.find((node) => node.type === "button");
  assert.equal(text(copy), "Copy show sheet");
  assert.match(copy.props.className, /min-h-\[44px\]/);
  assert.match(copy.props.className, /\bw-full\b/);
  assert.equal(nodes.filter((node) => node.type === "button").length, 1);
  assert.equal(new Set(links.map((node) => node.props.href)).size, links.length, "each destination appears once");
  assert.match(nodes[0].props.className, /\bmin-w-0\b/);

  const source = readFileSync(new URL("../src/components/show-day-live-tools.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /BottomSheet|Show actions|lg:hidden|mailto:|sms:/);
});

test("copy show sheet writes the recorded text and falls back to a selectable box", async () => {
  let copied = "";
  const success = mountTools({ clipboard: { writeText: async (value) => { copied = value; } } });
  const sheet = "Example Hall\nSat, Dec 12";
  const ready = success.render({ stageHref: "/setlists/example-set/stage", attachHref: "/operations", sheet });
  await elements(ready).find((node) => node.props?.["data-testid"] === "copy-show-sheet").props.onClick();
  const copiedView = success.render({ stageHref: "/setlists/example-set/stage", attachHref: "/operations", sheet });
  assert.equal(copied, sheet);
  assert.match(text(copiedView), /Show sheet copied\. Nothing was sent\./);
  assert.equal(elements(copiedView).some((node) => node.type === "textarea"), false);

  const manual = mountTools();
  const blocked = manual.render({ stageHref: null, attachHref: "/operations", sheet });
  await elements(blocked).find((node) => node.props?.["data-testid"] === "copy-show-sheet").props.onClick();
  const fallback = manual.render({ stageHref: null, attachHref: "/operations", sheet });
  assert.match(text(fallback), /Select and copy the show sheet\. Nothing was sent\./);
  const box = elements(fallback).find((node) => node.type === "textarea");
  assert.equal(box.props.value, sheet);
  assert.match(box.props.className, /min-h-\[44px\]/);
  assert.equal(box.props.readOnly, true);
});

test("copy show sheet turns a relative stage path into this site's full URL", async () => {
  let copied = "";
  const sheet = "Trees\nStage mode: /setlists/set-1/stage";
  const view = mountTools(
    { clipboard: { writeText: async (value) => { copied = value; } } },
    { location: { origin: "https://storyboard.example" } }
  );
  const props = { stageHref: "/setlists/set-1/stage", attachHref: "/operations", sheet };
  await elements(view.render(props)).find((node) => node.props?.["data-testid"] === "copy-show-sheet").props.onClick();
  assert.equal(copied, "Trees\nStage mode: https://storyboard.example/setlists/set-1/stage");

  let blocked = "";
  const evil = mountTools(
    { clipboard: { writeText: async (value) => { blocked = value; } } },
    { location: { origin: "https://storyboard.example" } }
  );
  const poisoned = { stageHref: "//evil.example", attachHref: "/operations", sheet: "Trees\nStage mode: //evil.example" };
  await elements(evil.render(poisoned)).find((node) => node.props?.["data-testid"] === "copy-show-sheet").props.onClick();
  assert.equal(blocked.includes("evil.example"), false);
  assert.equal(blocked.includes("https://"), false);
});
