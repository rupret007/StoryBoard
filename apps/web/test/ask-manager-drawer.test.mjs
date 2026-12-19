import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const drawer = readFileSync(join(root, "src/components/ask-manager-drawer.tsx"), "utf8");
const shell = readFileSync(join(root, "src/components/app-shell.tsx"), "utf8");
const bar = readFileSync(join(root, "src/components/command-bar.tsx"), "utf8");
const sidebar = readFileSync(join(root, "src/components/app-sidebar.tsx"), "utf8");
const manager = readFileSync(join(root, "src/app/(app)/manager/manager-client.tsx"), "utf8");

test("Ask Manager is a 44px control on every signed-in page and hides with stage chrome", () => {
  assert.match(drawer, /aria-label=\{DUDER_LABELS\.ask\}|aria-label="Ask Duder"/);
  assert.match(drawer, /min-h-11/);
  assert.match(drawer, /Send to Grok Bot/);
  assert.match(drawer, /aria-label="Send to the manager"/);
  assert.match(drawer, /Read only/);
  assert.match(shell, /<AskManagerDrawer/);
  assert.ok(shell.indexOf("<MobileChromeGate>") < shell.indexOf("<AskManagerDrawer"));
  assert.match(shell, /data-app-chrome/);
  assert.doesNotMatch(drawer, /<pre|JSON\.stringify|gmail:/);
  assert.doesNotMatch(bar, /<pre|JSON\.stringify|gmail:/);
  assert.match(bar, /presentCommandResult/);
  assert.match(bar, /aria-live="polite"/);
});

test("Ask Manager remounts on band switch so a stale conversation from another band is not shown", () => {
  assert.match(shell, /<AskManagerDrawer key=\{artistId \?\? "unverified"\} artistId=\{artistId \?\? null\} membershipRole=\{membershipRole\} \/>/);
});

test("the phone header shows the band switcher and the current band name", () => {
  const mobile = sidebar.slice(sidebar.indexOf("export function MobileAppNav"));
  assert.match(mobile, /title=\{bandName\}/);
  assert.match(mobile, /<BandSwitcher/);
  assert.match(sidebar, /showBandSwitcher=\{false\}/);
  const session = readFileSync(join(root, "src/components/operator-session.tsx"), "utf8");
  assert.match(session, /aria-label="Band"/);
  assert.doesNotMatch(session, /aria-label="Switch band"/);
  assert.match(session, /↔/);
  assert.match(session, /min-w-0/);
});

test("Ask Manager starter chips stay 44px and wrap inside a phone width", () => {
  const chip = (source, marker) => {
    const start = source.indexOf(marker);
    return source.slice(Math.max(0, start - 180), source.indexOf("</div>", start));
  };
  for (const source of [chip(drawer, "ASK_MANAGER_STARTERS.map"), chip(manager, "ASK_MANAGER_STARTERS.map")]) {
    assert.match(source, /min-h-11/);
    assert.match(source, /min-w-0/);
    assert.match(source, /max-w-full/);
    assert.match(source, /wrap-anywhere/);
    assert.match(source, /flex-wrap/);
  }
  assert.match(drawer, /data-testid="ask-manager-starters"/);
  assert.doesNotMatch(drawer, /turns\.length === 0 \? \(/);
});

test("Manager chat is available before intake, and setup stays visible under the chat", () => {
  const intake = manager.slice(manager.indexOf("if (!profile?.intakeCompletedAt)"), manager.indexOf("const firstPriorityFactors"));
  assert.match(intake, /Talk it through/);
  assert.match(intake, /<details open[\s\S]*<summary[^>]*>Band setup<\/summary>[\s\S]*<Intake /);
  assert.match(intake, /Read only/);
  const workspace = manager.slice(manager.indexOf("const firstPriorityFactors"));
  assert.ok(workspace.indexOf("Talk it through") < workspace.indexOf("90-day plan"));
});

test("Ask Manager shows the API retry delay and keeps the question ready for a manual retry", async () => {
  let retry = "37";
  const api = loadWebModule("../src/lib/api.ts", {
    globals: {
      process: { env: {} }, Headers, Error,
      fetch: async () => new Response(JSON.stringify({ statusCode: 429, message: "Too Many Requests" }), {
        status: 429, headers: retry ? { "Retry-After": retry } : {}
      })
    }
  });
  let mounted;
  const { AskManagerDrawer } = loadWebModule("../src/components/ask-manager-drawer.tsx", {
    globals: { Error, AbortSignal },
    imports: {
      "@/lib/api": api,
      react: {
        useState: (value) => mounted.useState(value),
        useRef: (value) => mounted.useRef(value),
        useEffect() {},
        useId: () => "test"
      }
    }
  });
  mounted = mountComponent(AskManagerDrawer);
  const nodes = () => elements(mounted.render({ artistId: "band-a", membershipRole: "member" }));
  const input = () => nodes().find((node) => node.type === "textarea");
  input().props.onChange({ target: { value: "When is load-in?" } });
  for (const [header, expected] of [["37", " Try again in 37 seconds."], ["1", " Try again in 1 second."], ["bad", ""], [null, ""]]) {
    retry = header;
    nodes().find((node) => node.type === "form").props.onSubmit({ preventDefault() {} });
    await new Promise(setImmediate);
    assert.equal(nodes().find((node) => node.props.role === "alert").props.children, "Too Many Requests" + expected);
    assert.equal(input().props.value, "When is load-in?");
    assert.equal(nodes().find((node) => node.props.type === "submit").props.disabled, false);
  }
});
