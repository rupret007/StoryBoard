import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadWebModule } from "./component-harness.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const USER = "cm4qz8k2b0000abcd1234user";
const BAND = "cm4qz8k2b0000abcd1234band";

/** A browser with spies on every way out. */
function browser(env = {}) {
  const network = [];
  const record = (kind) => (...args) => network.push({ kind, args });
  const stored = [];
  const storage = { getItem: () => null, setItem: record("storage"), removeItem: record("storage") };
  class XHR { open(...args) { network.push({ kind: "xhr", args }); } send() {} }
  return {
    network,
    stored,
    globals: {
      window: { localStorage: storage },
      process: { env },
      fetch: record("fetch"),
      XMLHttpRequest: XHR,
      navigator: { sendBeacon: record("beacon") },
      localStorage: storage,
      console
    }
  };
}

function loadAnalytics(env) {
  const page = browser(env);
  return { ...page, analytics: loadWebModule("../src/lib/observability/analytics.ts", { globals: page.globals }) };
}

function fakeTransport() {
  const calls = [];
  return {
    calls,
    transport: {
      capture: (event, properties) => calls.push(["capture", event, { ...properties }]),
      identify: (...args) => calls.push(["identify", ...args]),
      reset: (...args) => calls.push(["reset", ...args])
    }
  };
}

test("without a key nothing is sent, stored, queued or loaded", async () => {
  const { analytics, network } = loadAnalytics({});
  analytics.identifyUser(USER, false);
  analytics.track("today_opened", { band_id: BAND });
  analytics.resetAnalytics();
  assert.deepEqual(network, []);
  // Nothing was held back to be sent if a transport appeared later.
  const { calls, transport } = fakeTransport();
  analytics.bindAnalyticsTransport(transport);
  assert.deepEqual(calls, []);

  const page = browser({});
  const client = loadWebModule("../src/lib/observability/client.ts", { globals: page.globals });
  let loads = 0;
  const loader = async () => { loads += 1; throw new Error("should stay unloaded"); };
  assert.deepEqual([...(await client.startClientObservability({ posthogKey: "  " }, { sentry: loader, posthog: loader }))], []);
  assert.equal(loads, 0);
  assert.deepEqual(page.network, []);
});

test("posthog-js is only ever reached through a dynamic import behind the key check", () => {
  for (const file of sources()) {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, /^import (?!type )[^;]*from "posthog-js/m, file);
  }
  const client = readFileSync(new URL("../src/lib/observability/client.ts", import.meta.url), "utf8");
  assert.match(client, /posthog: \(\) => import\("posthog-js"\)/);
  assert.match(client, /if \(posthogKey\) \{[\s\S]*?await loaders\.posthog\(\)/);
});

test("identify gets the internal user id and nothing else, and sign-out resets", () => {
  const { analytics } = loadAnalytics({ NEXT_PUBLIC_POSTHOG_KEY: "phc_placeholder" });
  const { calls, transport } = fakeTransport();
  analytics.bindAnalyticsTransport(transport);
  analytics.identifyUser("booker@venue.example", false);
  analytics.identifyUser("Travis Worsham", false);
  assert.deepEqual(calls, []);
  analytics.identifyUser(USER, false);
  analytics.identifyUser(USER, false);
  assert.deepEqual(calls, [["identify", USER]]);
  analytics.resetAnalytics();
  assert.deepEqual(calls.at(-1), ["reset"]);
  analytics.identifyUser(USER, false);
  assert.deepEqual(calls.at(-1), ["identify", USER], "identified again after a reset");
});

test("events raised before PostHog and the user are ready are sent once both are", () => {
  const { analytics, network } = loadAnalytics({ NEXT_PUBLIC_POSTHOG_KEY: "phc_placeholder" });
  analytics.track("today_opened", { band_id: BAND });
  const { calls, transport } = fakeTransport();
  analytics.bindAnalyticsTransport(transport);
  assert.deepEqual(calls, [], "nothing leaves before demo status is known");
  analytics.identifyUser(USER, true);
  assert.deepEqual(plain(calls), [["identify", USER], ["capture", "today_opened", { band_id: BAND, is_demo: true }]]);
  assert.deepEqual(network, []);
});

test("every event is tagged demo or not from the signed-in workspace, and extras are stripped", () => {
  const { analytics } = loadAnalytics({ NEXT_PUBLIC_POSTHOG_KEY: "phc_placeholder" });
  const { calls, transport } = fakeTransport();
  analytics.bindAnalyticsTransport(transport);
  analytics.identifyUser(USER, false);
  analytics.track("manager_suggestion_feedback", { band_id: BAND, helpful: false, note: "Call Example Hall", reason: "wrong" });
  analytics.identifyUser(USER, true);
  analytics.track("money_page_viewed", { band_id: BAND, amount_minor: 40000 });
  analytics.track("made_up", { band_id: BAND });
  assert.deepEqual(plain(calls.filter(([kind]) => kind === "capture")), [
    ["capture", "manager_suggestion_feedback", { band_id: BAND, helpful: false, is_demo: false }],
    ["capture", "money_page_viewed", { band_id: BAND, is_demo: true }]
  ]);
});

test("a throwing transport never reaches the page", () => {
  const { analytics } = loadAnalytics({ NEXT_PUBLIC_POSTHOG_KEY: "phc_placeholder" });
  const boom = () => { throw new Error("posthog down"); };
  analytics.bindAnalyticsTransport({ capture: boom, identify: boom, reset: boom });
  assert.doesNotThrow(() => {
    analytics.identifyUser(USER, false);
    analytics.track("today_opened", { band_id: BAND });
    analytics.resetAnalytics();
  });
});

test("the signed-in layout identifies demo workspaces and dev logins as demo", async () => {
  const render = async (slug, devLogin) => {
    const AnalyticsIdentity = () => null;
    const { default: AppLayout } = loadWebModule("../src/app/(app)/layout.tsx", {
      imports: {
        "@/components/analytics-identity": { AnalyticsIdentity },
        "@/components/api-unreachable-card": {},
        "@/components/app-shell": { AppShell: "div" },
        "@/components/connect-gmail-banner": {},
        "@/components/google-connect-notice": {},
        "@/components/onboarding-gate": {},
        "@/components/sign-in-gate": {},
        "@/lib/api-server": {
          serverApiFetch: async (path) => path === "/auth/me"
            ? { operator: { id: USER, email: "booker@venue.example", name: "Travis" }, memberships: [{ artistId: BAND, role: "member", artistName: "Example", artistSlug: slug }], currentArtistId: BAND, devLogin }
            : { approvalAttention: null }
        }
      },
      globals: { process: { env: {} } }
    });
    const tree = await AppLayout({ children: null });
    const identity = [tree.props.children].flat().find((child) => child?.type === AnalyticsIdentity);
    return plain(identity.props);
  };
  assert.deepEqual(await render("demo-band", false), { userId: USER, isDemo: true });
  assert.deepEqual(await render("real-band", true), { userId: USER, isDemo: true });
  assert.deepEqual(await render("real-band", false), { userId: USER, isDemo: false });
});

test("both sign-out paths reset analytics", () => {
  for (const path of ["../src/components/operator-session.tsx", "../src/app/(standalone)/onboarding/invite-client.tsx"]) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    assert.match(source, /apiFetch\("\/auth\/logout", \{ method: "POST" \}\);\s*\n\s*resetAnalytics\(\);/, path);
  }
});

function sources(root = fileURLToPath(new URL("../src/", import.meta.url))) {
  return readdirSync(root, { recursive: true })
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => `${root}${name}`);
}

test("no call site talks to PostHog directly: everything goes through the typed builder", () => {
  const offenders = sources()
    .filter((file) => !file.includes("/lib/observability/"))
    .filter((file) => /posthog\.|\.capture\(|\bidentify\(|bindAnalyticsTransport/.test(readFileSync(file, "utf8")));
  assert.deepEqual(offenders, []);
  const analytics = readFileSync(new URL("../src/lib/observability/analytics.ts", import.meta.url), "utf8");
  assert.match(analytics, /buildAnalyticsEvent\(name, \{ \.\.\.props, is_demo: identity\.isDemo \}/);
  assert.equal(analytics.match(/transport\.capture\(/g).length, 1, "one way out, after the builder");
});
