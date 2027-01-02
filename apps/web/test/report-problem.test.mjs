import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { URL } from "node:url";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const lib = loadWebModule("../src/lib/report-problem.ts");
const { buildReportProblemText, reportProblemMailto, reportProblemPath, SUPPORT_EMAIL } = lib;

test("the ready text holds the page path and the app version", () => {
  const text = buildReportProblemText({ pathname: "/booking-inbox", version: "0.1.0" });
  assert.equal(
    text,
    ["Problem report", "Page: /booking-inbox", "Version: 0.1.0", "", "What went wrong?"].join("\n")
  );
});

test("the ready text holds no band name, contact, or message content", () => {
  // A query string can hold a search, and a hash can hold a note someone typed.
  const text = buildReportProblemText({
    pathname: "/venues?q=Blue+Ridge+Tavern&contact=dana@venue.example#message+from+the+booker",
    version: "0.1.0"
  });
  assert.match(text, /^Page: \/venues$/m);
  for (const privateValue of ["Blue", "Ridge", "Tavern", "dana", "venue.example", "booker", "message"]) {
    assert.equal(text.toLowerCase().includes(privateValue.toLowerCase()), false, `text must not include ${privateValue}`);
  }
});

test("every signed-in page reports its route template without record IDs", () => {
  const pages = readdirSync(new URL("../src/app/(app)/", import.meta.url), { recursive: true });
  for (const file of pages) {
    const page = file.replaceAll("\\", "/");
    if (!page.endsWith("/page.tsx")) continue;
    const route = `/${page.slice(0, -"/page.tsx".length)}`;
    const pathname = route.replace(/\[\w+\]/g, "private-record-123");
    assert.equal(reportProblemPath(pathname), route, page);
  }
});

test("contacts, band names and message text in path segments never reach the report or draft", () => {
  for (const [pathname, route] of [
    ["/social/review/dana@venue.example", "/social/review/[draftId]"],
    ["/social/review/dana%40venue.example?token=secret#hello", "/social/review/[draftId]"],
    ["/operations/events/Blue-Ridge/invoice", "/operations/events/[id]/invoice"],
    ["/operations/events/send%20the%20offer/promotion", "/operations/events/[id]/promotion"],
    ["/operations/projects/private-project/", "/operations/projects/[id]"],
    ["/setlists/private-set/stage#2", "/setlists/[id]/stage"],
    ["/unknown/dana@venue.example", "/"]
  ]) {
    const text = buildReportProblemText({ pathname, version: "0.1.0" });
    assert.equal(text, `Problem report\nPage: ${route}\nVersion: 0.1.0\n\nWhat went wrong?`);
    const draft = reportProblemMailto(text, "help@bandduder.test");
    assert.equal(new URL(draft).searchParams.get("body"), text);
  }
});

test("a path with unexpected characters and a version with a line break stay on one line each", () => {
  assert.equal(reportProblemPath("/band/epk\"><script>"), "/");
  assert.equal(reportProblemPath(null), "/");
  assert.equal(reportProblemPath("dashboard?x=1"), "/dashboard");
  const text = buildReportProblemText({ pathname: "/dashboard", version: "0.1.0\nPage: /money" });
  assert.match(text, /^Version: 0.1.0Page: \/money$/m);
  assert.equal(text.split("\n").length, 5);
});

test("no published support address means copy only, and an address means a draft the mail app opens", () => {
  const text = buildReportProblemText({ pathname: "/dashboard", version: "0.1.0" });
  assert.equal(SUPPORT_EMAIL, "");
  assert.equal(reportProblemMailto(text), null);

  const mailto = reportProblemMailto(text, "help@bandduder.test");
  assert.ok(mailto.startsWith("mailto:help@bandduder.test?subject=Problem%20report&body="));
  assert.equal(decodeURIComponent(mailto.split("&body=")[1]), text);
});

test("the signed-in shell shows the control and the control makes no request", () => {
  const shell = readFileSync(new URL("../src/components/app-shell.tsx", import.meta.url), "utf8");
  assert.match(shell, /<ReportProblem version=\{appVersion\} \/>/);
  assert.match(shell, /data-app-chrome/);

  const control = readFileSync(new URL("../src/components/report-problem.tsx", import.meta.url), "utf8");
  for (const networkCall of ["fetch(", "apiFetch", "XMLHttpRequest", "sendBeacon", "captureBandEvent", "track("]) {
    assert.equal(control.includes(networkCall), false, `control must not call ${networkCall}`);
  }
});

// Signed-in people who never reach the app shell: the standalone invite page and
// the no-membership gate. Each mounts the same control, so every signed-in page has it.
const flowsOutsideTheShell = [
  {
    name: "the standalone onboarding page",
    client: "../src/app/(standalone)/onboarding/invite-client.tsx",
    entry: "../src/app/(standalone)/onboarding/page.tsx",
    clientName: "InviteClient"
  },
  {
    name: "the onboarding gate for a signed-in person with no band",
    client: "../src/components/onboarding-gate.tsx",
    entry: "../src/app/(app)/layout.tsx",
    clientName: "OnboardingGate"
  }
];

for (const flow of flowsOutsideTheShell) {
  test(`${flow.name} shows the control and is given the app version`, () => {
    const client = readFileSync(new URL(flow.client, import.meta.url), "utf8");
    assert.match(client, /import \{ ReportProblem \} from "@\/components\/report-problem";/);
    assert.match(client, /<ReportProblem version=\{version\} \/>/);

    const entry = readFileSync(new URL(flow.entry, import.meta.url), "utf8");
    assert.match(entry, /import \{ appVersion \} from "@\/lib\/app-version";/);
    assert.match(entry, new RegExp(`<${flow.clientName}[^>]*version=\\{appVersion\\}`, "s"));
  });
}

test("the shared app version is the build id when one is baked in, otherwise the package version", () => {
  const source = readFileSync(new URL("../src/lib/app-version.ts", import.meta.url), "utf8");
  assert.match(source, /sentryReleaseName\(process\.env\.NEXT_PUBLIC_SENTRY_RELEASE\) \?\? pkg\.version/);
});

test("the onboarding path is reported without the invitation token", () => {
  const token = "a".repeat(43);
  const text = buildReportProblemText({ pathname: `/onboarding?invite=${token}`, version: "0.1.0" });
  assert.match(text, /^Page: \/onboarding$/m);
  assert.equal(text.includes(token), false);
});

// The module is loaded the way the other layout tests load it, so a regression in
// how the harness resolves a module's imports (the environment it runs in, the
// package.json it reads) fails here instead of in unrelated suites.
test("the shared app version loads with the environment a test gives it", () => {
  const withBuildId = loadWebModule("../src/lib/app-version.ts", {
    globals: { process: { env: { NEXT_PUBLIC_SENTRY_RELEASE: "web@abc123" } } }
  });
  assert.equal(withBuildId.appVersion, "web@abc123");

  const packaged = loadWebModule("../src/lib/app-version.ts", { globals: { process: { env: {} } } });
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(packaged.appVersion, version);
});

test("the signed-in layout hands the onboarding gate the loaded app version", async () => {
  const OnboardingGate = () => null;
  const { default: AppLayout } = loadWebModule("../src/app/(app)/layout.tsx", {
    imports: {
      "@/components/offline-session": {},
      "@/components/onboarding-gate": { OnboardingGate },
      "@/components/analytics-identity": {},
      "@/components/api-unreachable-card": {},
      "@/components/app-shell": {},
      "@/components/connect-gmail-banner": {},
      "@/components/google-connect-notice": {},
      "@/components/sign-in-gate": {},
      "@/lib/api-server": {
        serverSession: async () => ({ operator: { id: "new-person", email: "new@example.com" }, memberships: [], currentArtistId: null }),
        serverApiFetch: async () => ({ canCreateFirstWorkspace: true, signupMode: "open" })
      }
    },
    globals: { process: { env: { NEXT_PUBLIC_SENTRY_RELEASE: "web@abc123" } } }
  });

  const tree = await AppLayout({ children: null });
  const gate = [tree.props.children].flat().find((child) => child?.type === OnboardingGate);
  assert.ok(gate, "a signed-in person with no band gets the onboarding gate");
  assert.equal(gate.props.version, "web@abc123");
});

const recoveryGlobals = { process: { env: { NEXT_PUBLIC_SENTRY_RELEASE: "web@recovery" } } };
const ReportProblem = () => null;

function checkRecoveryReport(tree) {
  const reports = elements(tree).filter((node) => node.type === ReportProblem);
  assert.equal(reports.length, 1, "recovery offers one report control");
  assert.equal(reports[0].props.version, "web@recovery");
}

for (const [name, path, component] of [
  ["page error", "../src/app/error.tsx", "default"],
  ["session outage", "../src/components/api-unreachable-card.tsx", "ApiUnreachableCard"]
]) {
  test(name + " offers reporting without the app shell", () => {
    const Recovery = loadWebModule(path, {
      imports: { "@/components/report-problem": { ReportProblem } },
      globals: recoveryGlobals
    })[component];
    checkRecoveryReport(Recovery({ reset() {} }));
  });
}

test("offline recovery offers reporting while opening and when no snapshot matches", async () => {
  const view = mountComponent(() => OfflineShow());
  const { default: OfflineShow } = loadWebModule("../src/app/(standalone)/offline-show/page.tsx", {
    imports: {
      react: view,
      "@/components/report-problem": { ReportProblem },
      "@/lib/offline-show": { readOfflineShow: async () => null },
      "@/app/(app)/setlists/[id]/stage/stage-client": {},
      "@/app/(app)/show-day/show-day-client": {}
    },
    globals: recoveryGlobals
  });
  checkRecoveryReport(view.render());
  await setImmediate();
  const empty = view.render();
  assert.ok(elements(empty).some((node) => node.props?.children === "Retry"));
  checkRecoveryReport(empty);
});
