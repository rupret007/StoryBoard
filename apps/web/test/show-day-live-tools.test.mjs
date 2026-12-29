import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const text = (node) => elements(node).flatMap(({ props }) => [props?.children].flat()).filter((child) => typeof child === "string").join(" ");

function Link() {
  return null;
}

function mountTools(navigatorStub = { clipboard: { writeText: async () => { throw new Error("clipboard unavailable"); } } }, windowStub, extraGlobals = {}) {
  let mounted;
  const { ShowDayLiveTools } = loadWebModule("../src/components/show-day-live-tools.tsx", {
    imports: {
      "next/link": { default: Link },
      react: { useState: (initial) => mounted.useState(initial) }
    },
    globals: { navigator: navigatorStub, ...(windowStub ? { window: windowStub } : {}), ...extraGlobals }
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
  const elsewhere = view.render({ stageHref: null, attachHref: null, sheet: "" });
  assert.deepEqual(elements(elsewhere).filter((node) => node.type === Link).map(text), ["Subscribe to calendar (.ics)"]);
  const page = (path) => readFileSync(new URL(`../src/app/(app)/${path}`, import.meta.url), "utf8");
  assert.match(page("operations/events/[id]/page.tsx"), /attachHref=\{null\}/, "the running order on that page has the button");
  assert.match(page("show-day/page.tsx"), /attachHref: opsWorkspaceHref\(\{ eventId: picked\.id, focus: "setlist" \}\)/);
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

test("add to calendar downloads an ics file and directions stay a maps link", async () => {
  const created = [];
  const revoked = [];
  const clicked = [];
  const documentStub = {
    body: { appendChild() {} },
    createElement() {
      const node = {
        href: "",
        download: "",
        rel: "",
        click() { clicked.push({ href: node.href, download: node.download }); },
        remove() {}
      };
      return node;
    }
  };
  const timers = [];
  const view = mountTools(
    { clipboard: { writeText: async () => {} } },
    {
      location: { origin: "https://storyboard.example" },
      setTimeout(callback, delay) {
        timers.push({ callback, delay });
        return timers.length;
      }
    },
    {
      document: documentStub,
      URL: {
        createObjectURL(blob) {
          const url = `blob:calendar-${created.length}`;
          created.push(blob);
          return url;
        },
        revokeObjectURL(url) { revoked.push(url); }
      },
      Blob
    }
  );
  const calendar = {
    id: "show-1",
    title: "Trees",
    bandName: "Rad Dad",
    startsAt: "2026-12-13T01:00:00.000Z",
    timezone: "America/Chicago",
    setAt: "2026-12-13T01:00:00.000Z",
    stagePath: "/setlists/set-1/stage",
    venueName: "Trees",
    address: "2709 Elm St",
    city: "Dallas",
    state: "TX"
  };
  const tree = view.render({
    stageHref: "/setlists/set-1/stage",
    attachHref: "/operations",
    sheet: "Trees",
    calendar
  });
  const nodes = elements(tree);
  const copy = nodes.find((node) => node.props?.["data-testid"] === "copy-show-sheet");
  const add = nodes.find((node) => node.props?.["data-testid"] === "add-to-calendar");
  const directions = nodes.find((node) => node.props?.["data-testid"] === "show-directions");
  assert.equal(copy.type, "button");
  assert.equal(add.type, "button");
  assert.match(copy.props.className, /min-h-\[44px\]/);
  assert.match(add.props.className, /min-h-\[44px\]/);
  assert.match(copy.props.className, /min-w-0/);
  assert.match(add.props.className, /min-w-0/);
  assert.equal(directions.type, "a");
  assert.equal(directions.props.target, "_blank");
  assert.equal(directions.props.rel, "noopener noreferrer");
  assert.match(directions.props.className, /min-h-\[44px\]/);
  assert.equal(directions.props.href, `https://maps.google.com/?q=${encodeURIComponent("Trees, 2709 Elm St, Dallas, TX")}`);
  assert.equal(new URL(directions.props.href).hostname, "maps.google.com");
  const row = nodes.find((node) => typeof node.props?.className === "string" && node.props.className.includes("grid-cols-2") && node.props.className.includes("min-w-0"));
  assert.ok(row);

  add.props.onClick();
  assert.equal(created.length, 1);
  assert.equal(created[0].type, "text/calendar;charset=utf-8");
  assert.equal(clicked[0].download, "2026-12-12-trees.ics");
  assert.equal(revoked.length, 0);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 1000);
  timers[0].callback();
  assert.deepEqual(revoked, [clicked[0].href]);

  const createLink = documentStub.createElement;
  documentStub.createElement = () => ({
    href: "",
    download: "",
    rel: "",
    click() { throw new Error("click failed"); },
    remove() {}
  });
  add.props.onClick();
  assert.equal(timers.length, 1);
  assert.equal(revoked.length, 2);
  assert.equal(revoked[1], "blob:calendar-1");
  const renderAgain = () => view.render({ stageHref: null, attachHref: "/operations", calendar });
  assert.match(text(renderAgain()), /Could not download.*Subscribe to calendar/);
  documentStub.createElement = createLink;
  add.props.onClick();
  assert.equal(elements(renderAgain()).some((node) => node.props.role === "alert"), false);
  const body = await created[0].text();
  assert.match(body, /BEGIN:VCALENDAR\r\n/);
  assert.match(body.replace(/\r\n[ \t]/g, ""), /Stage mode: https:\/\/storyboard\.example\/setlists\/set-1\/stage/);
  assert.equal(body.includes("evil.example"), false);
  assert.equal(body.includes("mailto:"), false);

  const hidden = view.render({
    stageHref: null,
    attachHref: "/operations",
    sheet: "Trees",
    calendar: { ...calendar, startsAt: "not-a-date", venueName: " \n ", address: null, city: null, state: null }
  });
  assert.equal(elements(hidden).some((node) => node.props?.["data-testid"] === "add-to-calendar"), false);
  assert.equal(elements(hidden).some((node) => node.props?.["data-testid"] === "show-directions"), false);
});
