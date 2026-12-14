import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { loadWebModule } from "./component-harness.mjs";

const require = createRequire(import.meta.url);
const { createTransport } = require("@sentry/core");

const DSN = "https://publickey@o11.ingest.sentry.io/22";
const plain = (value) => JSON.parse(JSON.stringify(value));
const settle = () => new Promise((resolve) => setImmediate(resolve));
const ALL_OFF = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0
};

function loadClient(warnings = []) {
  return loadWebModule("../src/lib/observability/client.ts", { globals: { console: { warn: (message) => warnings.push(message) } } });
}

function countingLoaders() {
  const loads = { sentry: 0, posthog: 0 };
  const inits = { sentry: [], posthog: [] };
  const loaders = {
    sentry: async () => {
      loads.sentry += 1;
      return {
        init: (options) => inits.sentry.push(options),
        getDefaultIntegrations: () =>
          ["EventFilters", "FunctionToString", "ConversationId", "BrowserApiErrors", "Breadcrumbs", "Console", "GlobalHandlers", "LinkedErrors", "Dedupe", "HttpContext", "CultureContext", "BrowserSession"].map((name) => ({ name })),
        breadcrumbsIntegration: (options) => ({ name: "Breadcrumbs", options })
      };
    },
    posthog: async () => {
      loads.posthog += 1;
      return { default: { init: (key, config) => inits.posthog.push({ key, config }) } };
    }
  };
  return { loads, inits, loaders };
}

test("without keys nothing is loaded, started, or sent", async () => {
  const client = loadClient();
  for (const env of [{}, { sentryDsn: "", posthogKey: "   ", posthogHost: "https://eu.i.posthog.com", sentryEnvironment: "production" }]) {
    const { loads, loaders } = countingLoaders();
    assert.deepEqual([...(await client.startClientObservability(env, loaders))], []);
    assert.deepEqual(loads, { sentry: 0, posthog: 0 });
  }
});

test("the browser entry only fetches the observability chunk when a key is set", async () => {
  const load = (env) => {
    const calls = { modules: 0, starts: [] };
    loadWebModule("../src/instrumentation-client.ts", {
      imports: {
        get "./lib/observability/client"() {
          calls.modules += 1;
          return { startClientObservability: async (started) => calls.starts.push(started) };
        }
      },
      globals: { process: { env }, console }
    });
    return calls;
  };

  for (const env of [{}, { NEXT_PUBLIC_SENTRY_DSN: " ", NEXT_PUBLIC_POSTHOG_KEY: "", NEXT_PUBLIC_POSTHOG_HOST: "https://eu.i.posthog.com" }]) {
    const calls = load(env);
    await settle();
    assert.equal(calls.modules, 0);
  }

  const calls = load({ NEXT_PUBLIC_SENTRY_DSN: DSN, NEXT_PUBLIC_SENTRY_ENVIRONMENT: "staging" });
  await settle();
  assert.equal(calls.modules, 1);
  assert.deepEqual(plain(calls.starts), [{ sentryDsn: DSN, sentryEnvironment: "staging" }]);

  const released = load({ NEXT_PUBLIC_SENTRY_DSN: DSN, NEXT_PUBLIC_SENTRY_RELEASE: "  web@sha  " });
  await settle();
  assert.deepEqual(plain(released.starts), [{ sentryDsn: DSN, sentryRelease: "  web@sha  " }]);
});

test("Sentry in the browser collects nothing extra, samples no traces or replays, and scrubs every event", async () => {
  const client = loadClient();
  const { loads, inits, loaders } = countingLoaders();
  assert.deepEqual([...(await client.startClientObservability({ sentryDsn: ` ${DSN} `, sentryEnvironment: " staging " }, loaders))], ["sentry"]);
  assert.deepEqual(loads, { sentry: 1, posthog: 0 });

  const [options] = inits.sentry;
  assert.equal(options.dsn, DSN);
  assert.equal(options.environment, "staging");
  assert.equal(options.release, undefined);
  assert.deepEqual(plain(options.dataCollection), ALL_OFF);
  assert.equal(options.tracesSampleRate, 0);
  assert.equal(options.replaysSessionSampleRate, 0);
  assert.equal(options.replaysOnErrorSampleRate, 0);
  assert.equal(options.sendClientReports, false);
  assert.equal(options.defaultIntegrations, false);
  assert.deepEqual(plain(options.integrations.map((integration) => integration.name)), [
    "EventFilters", "FunctionToString", "ConversationId", "BrowserApiErrors", "GlobalHandlers", "LinkedErrors", "Dedupe", "HttpContext", "CultureContext", "Breadcrumbs"
  ]);
  assert.deepEqual(plain(options.integrations.at(-1).options), { dom: false });

  const event = options.beforeSend({
    message: "Invite for booker@venue.example failed",
    user: { ip_address: "{{auto}}" },
    request: {
      url: "https://web.storyboard.test/onboarding?invite=abc123",
      headers: { Cookie: "sb_session=s3cr3t", Referer: "https://web.storyboard.test/calendar-feed/tok123.ics", "User-Agent": "UA" }
    },
    breadcrumbs: [{ category: "fetch", data: { url: "https://api.storyboard.test/calendar-feed/tok123.ics?token=t0k" } }]
  }, {});
  assert.equal(event.user, undefined);
  assert.equal(event.message, "Invite for [email] failed");
  assert.deepEqual(plain(event.request), {
    url: "https://web.storyboard.test/onboarding?invite=[Filtered]",
    headers: { Cookie: "[Filtered]", Referer: "https://web.storyboard.test/calendar-feed/[Filtered].ics", "User-Agent": "UA" }
  });
  assert.equal(event.breadcrumbs[0].data.url, "https://api.storyboard.test/calendar-feed/[Filtered].ics?token=[Filtered]");
  assert.equal(options.beforeBreadcrumb({ category: "navigation", data: { from: "/onboarding?invite=abc123", to: "/dashboard" } }).data.from, "/onboarding?invite=[Filtered]");
});

test("PostHog records catalog events only, kept in memory, with no page views or person properties", async () => {
  const client = loadClient();
  const { loads, inits, loaders } = countingLoaders();
  assert.deepEqual([...(await client.startClientObservability({ posthogKey: " phc_projectkey ", posthogHost: " https://eu.i.posthog.com " }, loaders))], ["posthog"]);
  assert.deepEqual(loads, { sentry: 0, posthog: 1 });

  const [{ key, config }] = inits.posthog;
  assert.equal(key, "phc_projectkey");
  const { before_send: beforeSend, ...settings } = config;
  assert.deepEqual(plain(settings), {
    api_host: "https://eu.i.posthog.com",
    autocapture: false,
    rageclick: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_dead_clicks: false,
    capture_heatmaps: false,
    capture_exceptions: false,
    capture_performance: false,
    disable_scroll_properties: true,
    disable_session_recording: true,
    session_recording: { maskAllInputs: true },
    disable_surveys: true,
    disable_product_tours: true,
    disable_conversations: true,
    disable_web_experiments: true,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,
    person_profiles: "identified_only",
    persistence: "memory",
    save_referrer: false,
    respect_dnt: true,
    mask_all_text: true,
    mask_all_element_attributes: true
  });
  assert.equal(client.posthogOptions().api_host, "https://us.i.posthog.com");

  const incoming = {
    token: "phc_projectkey",
    $session_id: "0190f2a4-7c1e-7d2b-9a3f-abcdefabcdef",
    $current_url: "https://web.storyboard.test/onboarding?invite=abc123#top",
    $pathname: "/calendar-feed/tok123.ics",
    $referrer: "https://mail.example.com/thread/booker@venue.example",
    $ip: "203.0.113.7",
    gclid: "ad-click"
  };
  const person = { $initial_current_url: "https://web.storyboard.test/x?token=t0k", email: "booker@venue.example" };
  for (const event of ["$pageview", "$autocapture", "made_up"]) {
    assert.equal(beforeSend({ uuid: "u1", event, properties: { ...incoming, is_demo: false }, $set: person }), null, event);
  }
  const scrubbed = beforeSend({
    uuid: "u1",
    event: "today_opened",
    properties: { ...incoming, band_id: "cm4qz8k2b0000abcd1234efgh", is_demo: false, venue: "Example Hall" },
    $set: person,
    $set_once: person
  });
  assert.deepEqual(plain(scrubbed), {
    uuid: "u1",
    event: "today_opened",
    properties: {
      token: "phc_projectkey",
      $session_id: "0190f2a4-7c1e-7d2b-9a3f-abcdefabcdef",
      band_id: "cm4qz8k2b0000abcd1234efgh",
      is_demo: false,
      $geoip_disable: true
    }
  });
  assert.equal(beforeSend(null), null);
});

test("the browser client passes a trimmed release and omits a blank one", async () => {
  const client = loadClient();
  const blank = countingLoaders();
  await client.startClientObservability({ sentryDsn: DSN, sentryRelease: "   " }, blank.loaders);
  assert.equal(blank.inits.sentry[0].release, undefined);
  const named = countingLoaders();
  await client.startClientObservability({ sentryDsn: DSN, sentryRelease: "  web@sha  " }, named.loaders);
  assert.equal(named.inits.sentry[0].release, "web@sha");
  for (const unsafe of ["https://publickey@o11.ingest.sentry.io/23", "release name", `sha\n${"a".repeat(8)}`, "a".repeat(201), "user:pass@host", "release/sha", "sha/../name", "abc\u200bdef", "\u202eabc"]) {
    const dropped = countingLoaders();
    await client.startClientObservability({ sentryDsn: DSN, sentryRelease: unsafe }, dropped.loaders);
    assert.equal(dropped.inits.sentry[0].release, undefined, unsafe);
  }
});

test("a service that fails to load is skipped without breaking the page or the other service", async () => {
  const warnings = [];
  const client = loadClient(warnings);
  const { inits, loaders } = countingLoaders();
  loaders.sentry = async () => {
    throw new Error("ChunkLoadError");
  };
  assert.deepEqual([...(await client.startClientObservability({ sentryDsn: DSN, posthogKey: "phc_projectkey" }, loaders))], ["posthog"]);
  assert.equal(inits.posthog.length, 1);
  assert.deepEqual(warnings, ["StoryBoard error reporting did not start."]);
});

test("server request errors are reported only on Node with a DSN set", async () => {
  const load = (env) => {
    const calls = { modules: 0, reports: [] };
    const instrumentation = loadWebModule("../src/instrumentation.ts", {
      imports: {
        get "./lib/observability/server"() {
          calls.modules += 1;
          return { reportRequestError: async (...args) => calls.reports.push(args) };
        }
      },
      globals: { process: { env } }
    });
    return { calls, onRequestError: instrumentation.onRequestError };
  };
  const args = [new Error("boom"), { path: "/shows/s1", method: "GET", headers: {} }, { routerKind: "App Router", routePath: "/shows/[id]", routeType: "render" }];

  for (const env of [{ NEXT_RUNTIME: "nodejs" }, { NEXT_RUNTIME: "nodejs", NEXT_PUBLIC_SENTRY_DSN: "  " }, { NEXT_RUNTIME: "edge", NEXT_PUBLIC_SENTRY_DSN: DSN }]) {
    const { calls, onRequestError } = load(env);
    await onRequestError(...args);
    assert.equal(calls.modules, 0);
  }

  const { calls, onRequestError } = load({ NEXT_RUNTIME: "nodejs", NEXT_PUBLIC_SENTRY_DSN: ` ${DSN} ` });
  await onRequestError(...args);
  assert.equal(calls.reports.length, 1);
  assert.equal(calls.reports[0][0], DSN);
  assert.equal(calls.reports[0][1][0], args[0]);
  assert.equal(calls.reports[0][1][2], args[2]);
});

test("a server render failure is sent with its route pattern and a scrubbed path, never cookies or headers", async () => {
  const sent = [];
  const transport = (options) =>
    createTransport(options, async (request) => {
      sent.push(typeof request.body === "string" ? request.body : Buffer.from(request.body).toString("utf8"));
      return { statusCode: 200 };
    });
  const server = loadWebModule("../src/lib/observability/server.ts", {
    globals: { process: { env: { NODE_ENV: "production" }, version: process.version }, console }
  });
  const error = new Error("Venue booker@venue.example rejected /calendar-feed/tok123secret.ics?token=t0k");
  await server.reportRequestError(DSN, [
    error,
    { path: "/onboarding?invite=abc123&step=2", method: "GET", headers: { cookie: "sb_session=s3cr3t", authorization: "Bearer abcdefghijkl" } },
    { routerKind: "App Router", routePath: "/(standalone)/onboarding", routeType: "render", revalidateReason: undefined }
  ], transport);

  const lines = sent.join("\n").split("\n").filter(Boolean);
  const eventIndex = lines.findIndex((line) => line.startsWith("{") && JSON.parse(line).type === "event");
  const event = JSON.parse(lines[eventIndex + 1]);
  assert.equal(event.exception.values[0].value, "Venue [email] rejected /calendar-feed/[Filtered].ics?token=[Filtered]");
  assert.deepEqual(event.exception.values[0].mechanism, { type: "next.onRequestError", handled: false });
  assert.ok(event.exception.values[0].stacktrace.frames.length > 0, "Node stack frames are parsed");
  assert.deepEqual(event.request, { method: "GET", url: "/onboarding?invite=[Filtered]&step=2" });
  assert.deepEqual(event.tags, { routerKind: "App Router", routePath: "/(standalone)/onboarding", routeType: "render" });
  assert.equal(event.platform, "node");
  assert.equal(event.environment, "production");
  assert.equal(event.release, undefined);
  assert.equal(event.user, undefined);
  for (const secret of ["s3cr3t", "abcdefghijkl", "booker@", "tok123secret", "t0k", "abc123"]) {
    assert.equal(sent.join("\n").includes(secret), false, `${secret} leaked`);
  }

  sent.length = 0;
  const tagged = loadWebModule("../src/lib/observability/server.ts", {
    globals: { process: { env: { NODE_ENV: "production", NEXT_PUBLIC_SENTRY_RELEASE: "  web@sha  " }, version: process.version }, console }
  });
  await tagged.reportRequestError("https://publickey@o11.ingest.sentry.io/23", [
    new Error("tagged"),
    { path: "/shows", method: "GET", headers: {} },
    { routerKind: "App Router", routePath: "/shows", routeType: "render" }
  ], transport);
  const taggedLines = sent.join("\n").split("\n").filter(Boolean);
  const taggedIndex = taggedLines.findIndex((line) => line.startsWith("{") && JSON.parse(line).type === "event");
  assert.equal(JSON.parse(taggedLines[taggedIndex + 1]).release, "web@sha");

  sent.length = 0;
  const dropped = loadWebModule("../src/lib/observability/server.ts", {
    globals: { process: { env: { NODE_ENV: "production", NEXT_PUBLIC_SENTRY_RELEASE: "https://publickey@o11.ingest.sentry.io/23" }, version: process.version }, console }
  });
  await dropped.reportRequestError("https://publickey@o11.ingest.sentry.io/24", [
    new Error("untagged"),
    { path: "/shows", method: "GET", headers: {} },
    { routerKind: "App Router", routePath: "/shows", routeType: "render" }
  ], transport);
  const droppedLines = sent.join("\n").split("\n").filter(Boolean);
  const droppedIndex = droppedLines.findIndex((line) => line.startsWith("{") && JSON.parse(line).type === "event");
  assert.equal(JSON.parse(droppedLines[droppedIndex + 1]).release, undefined);
});
