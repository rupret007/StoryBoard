import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);
const {
  FILTERED,
  scrubAnalyticsProperties,
  scrubHeaders,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
  scrubText,
  scrubUrl,
  scrubValue,
  sentryReleaseName
} = shared;

const FEED_TOKEN = "f3Kq9ZpX2mN7vB4cR8tY1wL6hJ0sD5gA3eU9iO2pQ7xC";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJvcGVyYXRvci0xIn0.c2lnbmF0dXJlLXZhbHVlLWhlcmU";

test("a Sentry release keeps package@version and drops credentials, paths, and hidden characters", () => {
  assert.equal(sentryReleaseName("  storyboard@abc123  "), "storyboard@abc123");
  assert.equal(sentryReleaseName("web@sha"), "web@sha");
  assert.equal(sentryReleaseName("storyboard@1.2.3"), "storyboard@1.2.3");
  assert.equal(sentryReleaseName("abc123def"), "abc123def");
  assert.equal(sentryReleaseName("   "), undefined);
  assert.equal(sentryReleaseName(null), undefined);
  for (const unsafe of [
    "user:pass@host",
    "user:pass@",
    "storyboard:secret@sha",
    "https://publickey@o11.ingest.sentry.io/22",
    "release/sha",
    "../sha",
    "sha/../name",
    "release name",
    "abc\u200bdef",
    "\u202eabc123",
    "\ufeffabc123",
    "sha\u200edef",
    "a".repeat(201)
  ]) {
    assert.equal(sentryReleaseName(unsafe), undefined, unsafe);
  }
});

test("calendar feed links keep their shape but never their token", () => {
  assert.equal(scrubUrl(`https://api.storyboard.test/calendar-feed/${FEED_TOKEN}.ics`), "https://api.storyboard.test/calendar-feed/[Filtered].ics");
  assert.equal(scrubUrl(`/calendar-feed/${FEED_TOKEN}.ics`), "/calendar-feed/[Filtered].ics");
  assert.equal(scrubUrl(`webcal-proxy/feeds/${FEED_TOKEN}.ics`), "/webcal-proxy/feeds/[Filtered].ics");
  assert.equal(
    scrubText(`GET /calendar-feed/${FEED_TOKEN}.ics failed with 404`),
    "GET /calendar-feed/[Filtered].ics failed with 404"
  );
  assert.equal(scrubUrl(`https://api.storyboard.test/social-media/post_1/public/${FEED_TOKEN}`), "https://api.storyboard.test/social-media/post_1/public/[Filtered]");
});

test("route patterns name their parameters, so they are kept", () => {
  assert.equal(scrubText("GET /calendar-feed/:token.ics"), "GET /calendar-feed/:token.ics");
  assert.equal(scrubUrl("/calendar-feed/:token.ics"), "/calendar-feed/:token.ics");
  assert.equal(scrubUrl("/social-media/:id/public/:token"), "/social-media/:id/public/:token");
  assert.equal(scrubText("render /(app)/shows/[id]/day and /public/[token]"), "render /(app)/shows/[id]/day and /public/[token]");
});

test("secret query values, credentials in the authority, and fragments are dropped", () => {
  const scrubbed = scrubUrl(
    "https://operator:hunter2@web.storyboard.test/onboarding?invite=abc123&code=4/0Adeu5&state=xyz&next=%2Fdashboard&access_token=t0k#id_token=secret"
  );
  assert.equal(scrubbed, "https://web.storyboard.test/onboarding?invite=[Filtered]&code=[Filtered]&state=[Filtered]&next=%2Fdashboard&access_token=[Filtered]");
  assert.doesNotMatch(scrubbed, /hunter2|operator|abc123|4\/0Adeu5|xyz|t0k|id_token/);
  assert.equal(scrubUrl("/booking-inbox?tab=offers&venue=Example%20Hall"), "/booking-inbox?tab=offers&venue=Example%20Hall");
});

test("emails and phone numbers are removed from URLs", () => {
  assert.equal(scrubUrl("https://web.storyboard.test/contacts/booker%40venue.example/edit"), "https://web.storyboard.test/contacts/[email]/edit");
  assert.equal(scrubUrl("/search?q=booker@venue.example&to=%2B15125550123"), "/search?q=[email]&to=[phone]");
  assert.equal(scrubUrl("/contacts/+1 (512) 555-0123"), "/contacts/[phone]");
  assert.equal(scrubUrl("/search?phone=512-555-0123&page=2"), "/search?phone=[Filtered]&page=2");
});

test("long opaque tokens and Telegram bot tokens are filtered from paths", () => {
  assert.equal(
    scrubUrl("https://api.telegram.org/bot123456789:AAEhBP0av28dEXAMPLEtokenvalue-abcdefghijk/sendMessage"),
    "https://api.telegram.org/bot[Filtered]/sendMessage"
  );
  assert.equal(scrubUrl(`/unsubscribe/${FEED_TOKEN}`), "/unsubscribe/[Filtered]");
  assert.equal(scrubUrl(`/things/${FEED_TOKEN}abcdef`), "/things/[Filtered]");
  assert.equal(scrubUrl("/shows/cm9x1y2z3000008l4abcd1234/day"), "/shows/cm9x1y2z3000008l4abcd1234/day");
  assert.equal(scrubUrl("/_next/static/chunks/app/layout-5f0e1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f.js"), "/_next/static/chunks/app/layout-5f0e1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f.js");
});

test("free text loses credentials, emails and phone numbers but keeps dates, money and ids", () => {
  const text = [
    "Authorization: Bearer abcdefghijklmnop",
    `jwt ${JWT}`,
    "mail booker@venue.example or Booker.Name+gigs@sub.venue.co.uk",
    "call +1 (512) 555-0123, (512) 555-0123, 512.555.0123, +44 20 7946 0958 or tel:+15125550123",
    "bot 123456789:AAEhBP0av28dEXAMPLEtokenvalue-abcdefghijk",
    "key sk-proj-abcdefghijklmnopqrstuvwx",
    "show on 2027-03-13T20:00:00+00:00 pays $400.00 for 90 minutes, id cm9x1y2z3000008l4abcd1234, port 5432"
  ].join("\n");
  const scrubbed = scrubText(text);
  assert.match(scrubbed, /Bearer \[Filtered\]/);
  assert.doesNotMatch(scrubbed, /abcdefghijklmnop|eyJ|booker|Booker|venue\.example|555|7946|AAEh|sk-proj/);
  assert.equal((scrubbed.match(/\[email\]/g) ?? []).length, 2);
  assert.equal((scrubbed.match(/\[phone\]/g) ?? []).length, 5);
  assert.match(scrubbed, /show on 2027-03-13T20:00:00\+00:00 pays \$400\.00 for 90 minutes, id cm9x1y2z3000008l4abcd1234, port 5432/);
});

test("bare US numbers are phones, but timestamps, amounts and ports are not", () => {
  assert.equal(scrubText("text 5125550123 or 15125550123"), "text [phone] or [phone]");
  assert.equal(
    scrubText("at 1765461802 (1765461802123 ms), fee 30000, ECONNREFUSED 10.0.0.5:5432, on 2026-12-11 14:03:22"),
    "at 1765461802 (1765461802123 ms), fee 30000, ECONNREFUSED 10.0.0.5:5432, on 2026-12-11 14:03:22"
  );
});

test("scrubbing twice changes nothing more", () => {
  for (const input of [
    "opened https://web.storyboard.test/onboarding?invite=abc123",
    `GET /calendar-feed/${FEED_TOKEN}.ics?token=t0k`,
    "mail booker@venue.example, call (512) 555-0123.",
    "see /public/abc?state=s1&page=2 (Bearer abcdefghijkl)"
  ]) {
    const once = scrubText(input);
    assert.equal(scrubText(once), once, input);
  }
  for (const input of [
    "https://web.storyboard.test/onboarding?invite=abc123&step=2",
    `https://api.storyboard.test/calendar-feed/${FEED_TOKEN}.ics?token=t0k`,
    "/contacts/booker%40venue.example/edit?phone=%2B15125550123"
  ]) {
    const once = scrubUrl(input);
    assert.equal(scrubUrl(once), once, input);
  }
});

test("free text with relative links keeps the path but filters secret query values", () => {
  assert.equal(
    scrubText("redirected to /onboarding?invite=abc123&step=2 then /calendar-feed/tok.ics?token=t0k"),
    "redirected to /onboarding?invite=[Filtered]&step=2 then /calendar-feed/[Filtered].ics?token=[Filtered]"
  );
  assert.equal(scrubText("opened https://web.storyboard.test/onboarding?invite=abc123."), "opened https://web.storyboard.test/onboarding?invite=[Filtered].");
});

test("headers lose authorization, cookies, API keys and client IPs", () => {
  const scrubbed = scrubHeaders({
    Authorization: "Bearer abc.def.ghi",
    cookie: "sb_session=s3cr3t; theme=dark",
    "Set-Cookie": ["sb_session=s3cr3t; HttpOnly"],
    "x-api-key": "k-123",
    "x-telegram-bot-api-secret-token": "telegram-secret",
    "x-forwarded-for": "203.0.113.7",
    "x-real-ip": "203.0.113.7",
    referer: `https://web.storyboard.test/onboarding?invite=abc123`,
    "user-agent": "Mozilla/5.0",
    "x-artist-id": "artist_1",
    from: "booker@venue.example"
  });
  assert.deepEqual(scrubbed, {
    Authorization: FILTERED,
    cookie: FILTERED,
    "Set-Cookie": FILTERED,
    "x-api-key": FILTERED,
    "x-telegram-bot-api-secret-token": FILTERED,
    "x-forwarded-for": FILTERED,
    "x-real-ip": FILTERED,
    referer: "https://web.storyboard.test/onboarding?invite=[Filtered]",
    "user-agent": "Mozilla/5.0",
    "x-artist-id": "artist_1",
    from: "[email]"
  });
});

test("nested values are scrubbed by key and by content, and cycles do not hang", () => {
  const cyclic = { name: "loop" };
  cyclic.self = cyclic;
  const scrubbed = scrubValue({
    password: "hunter2",
    sessionId: "abc",
    nested: { apiKey: "k", contact: "booker@venue.example", url: `/calendar-feed/${FEED_TOKEN}.ics`, list: ["+1 512 555 0123", 42, null] },
    cyclic
  });
  assert.deepEqual(scrubbed, {
    password: FILTERED,
    sessionId: FILTERED,
    nested: { apiKey: FILTERED, contact: "[email]", url: "/calendar-feed/[Filtered].ics", list: ["[phone]", 42, null] },
    cyclic: { name: "loop", self: FILTERED }
  });
});

test("a Sentry event loses the user, cookies, request body and every secret it carried", () => {
  const event = {
    event_id: "e1",
    message: "Invite for booker@venue.example failed",
    user: { id: "operator_1", email: "operator@storyboard.test", ip_address: "203.0.113.7" },
    request: {
      method: "GET",
      url: `https://api.storyboard.test/calendar-feed/${FEED_TOKEN}.ics?token=t0k`,
      query_string: "token=t0k&view=month",
      headers: { authorization: "Bearer abcdefghijkl", Cookie: "sb_session=s3cr3t", Referer: "https://web.storyboard.test/x?code=c0de", "User-Agent": "UA" },
      cookies: { sb_session: "s3cr3t" },
      data: { email: "booker@venue.example", note: "hi" },
      env: { REMOTE_ADDR: "203.0.113.7" }
    },
    exception: {
      values: [
        {
          type: "Error",
          value: `Fetch https://api.storyboard.test/calendar-feed/${FEED_TOKEN}.ics failed for 512-555-0123`,
          stacktrace: { frames: [{ filename: "app.js", function: "load", vars: { token: "t0k", phone: "512-555-0123", count: 3 } }] }
        }
      ]
    },
    breadcrumbs: [
      { category: "fetch", data: { url: `/calendar-feed/${FEED_TOKEN}.ics?token=t0k`, method: "GET", status_code: 200 } },
      { category: "navigation", data: { from: "/onboarding?invite=abc123", to: "/dashboard" } },
      { category: "console", message: "sent to booker@venue.example" }
    ],
    extra: { authHeader: "Bearer abcdefghijkl", payload: { inviteeEmail: "x@y.example", acceptUrl: "https://web.storyboard.test/onboarding?invite=abc123" } },
    contexts: { job: { name: "invite_email", email: "x@y.example" } },
    tags: { route: `/calendar-feed/${FEED_TOKEN}.ics` }
  };
  const scrubbed = scrubSentryEvent(event);
  assert.equal(scrubbed.user, undefined);
  assert.deepEqual(scrubbed.request, {
    method: "GET",
    url: "https://api.storyboard.test/calendar-feed/[Filtered].ics?token=[Filtered]",
    query_string: "token=[Filtered]&view=month",
    headers: { authorization: FILTERED, Cookie: FILTERED, Referer: "https://web.storyboard.test/x?code=[Filtered]", "User-Agent": "UA" }
  });
  assert.equal(scrubbed.message, "Invite for [email] failed");
  assert.equal(scrubbed.exception.values[0].value, "Fetch https://api.storyboard.test/calendar-feed/[Filtered].ics failed for [phone]");
  assert.deepEqual(scrubbed.exception.values[0].stacktrace.frames[0].vars, { token: FILTERED, phone: FILTERED, count: 3 });
  assert.equal(scrubbed.exception.values[0].stacktrace.frames[0].function, "load");
  assert.equal(scrubbed.breadcrumbs[0].data.url, "/calendar-feed/[Filtered].ics?token=[Filtered]");
  assert.deepEqual(scrubbed.breadcrumbs[1].data, { from: "/onboarding?invite=[Filtered]", to: "/dashboard" });
  assert.equal(scrubbed.breadcrumbs[2].message, "sent to [email]");
  assert.deepEqual(scrubbed.extra, {
    authHeader: "Bearer [Filtered]",
    payload: { inviteeEmail: FILTERED, acceptUrl: "https://web.storyboard.test/onboarding?invite=[Filtered]" }
  });
  assert.deepEqual(scrubbed.contexts, { job: { name: "invite_email", email: FILTERED } });
  assert.deepEqual(scrubbed.tags, { route: "/calendar-feed/[Filtered].ics" });
  const serialized = JSON.stringify(scrubbed);
  for (const secret of [FEED_TOKEN, "t0k", "s3cr3t", "abc123", "c0de", "booker@", "x@y.example", "555-0123", "203.0.113.7", "operator@"]) {
    assert.equal(serialized.includes(secret), false, `${secret} leaked`);
  }
  assert.equal(event.user.email, "operator@storyboard.test", "the original event is not mutated");
});

test("a Sentry breadcrumb is scrubbed on its own", () => {
  assert.deepEqual(scrubSentryBreadcrumb({ category: "xhr", message: "GET /calendar-feed/abc.ics", data: { url: "https://api.storyboard.test/me?access_token=t0k" } }), {
    category: "xhr",
    message: "GET /calendar-feed/[Filtered].ics",
    data: { url: "https://api.storyboard.test/me?access_token=[Filtered]" }
  });
  assert.equal(scrubSentryBreadcrumb(null), null);
});

test("analytics properties keep page paths but lose queries, referrer paths, IPs, click IDs and contact details", () => {
  const scrubbed = scrubAnalyticsProperties({
    token: "phc_projectkey",
    distinct_id: "0190f2a4-7c1e-7d2b-9a3f-1234567890ab",
    $session_id: "0190f2a4-7c1e-7d2b-9a3f-abcdefabcdef",
    $current_url: `https://web.storyboard.test/onboarding?invite=abc123&gclid=ad#frag`,
    $pathname: `/calendar-feed/${FEED_TOKEN}.ics`,
    $referrer: "https://mail.example.com/inbox/thread/booker@venue.example?x=1",
    $initial_referrer: "$direct",
    $referring_domain: "mail.example.com",
    $ip: "203.0.113.7",
    gclid: "ad-click",
    $initial_fbclid: "fb-click",
    utm_source: "newsletter",
    note: "reach me at booker@venue.example",
    email: "booker@venue.example"
  });
  assert.deepEqual(scrubbed, {
    token: "phc_projectkey",
    distinct_id: "0190f2a4-7c1e-7d2b-9a3f-1234567890ab",
    $session_id: "0190f2a4-7c1e-7d2b-9a3f-abcdefabcdef",
    $current_url: "https://web.storyboard.test/onboarding",
    $pathname: "/calendar-feed/[Filtered].ics",
    $referrer: "https://mail.example.com",
    $initial_referrer: "$direct",
    $referring_domain: "mail.example.com",
    utm_source: "newsletter",
    note: "reach me at [email]",
    email: FILTERED,
    $geoip_disable: true
  });
});

test("PostHog page titles keep a section name and drop gig and venue names", () => {
  assert.equal(
    scrubAnalyticsProperties({
      $title: "Lincoln Hall — Saturday gig",
      $pathname: "/show-day",
      $current_url: "https://web.storyboard.test/show-day?event=secret"
    }).$title,
    "Show day"
  );
  assert.equal(
    scrubAnalyticsProperties({
      $title: "Rad Dad at The Empty Bottle",
      $current_url: "https://web.storyboard.test/setlists/cm9secret/stage"
    }).$title,
    "Stage"
  );
  assert.equal(scrubAnalyticsProperties({ $title: "StoryBoard", $pathname: "/" }).$title, "StoryBoard");
  assert.equal(scrubAnalyticsProperties({ $title: "Show day", $pathname: "/venues" }).$title, "Show day");
  assert.equal(
    scrubAnalyticsProperties({ $title: "booker@venue.example at a private house", $pathname: "/calendar-feed/tok.ics" }).$title,
    "StoryBoard"
  );
  const once = scrubAnalyticsProperties({ $title: "Example Hall hold", $pathname: "/booking" });
  assert.equal(once.$title, "Venue pipeline");
  assert.equal(scrubAnalyticsProperties(once).$title, "Venue pipeline");
});

test("PostHog session entry properties are read by what they hold, not by the word session", () => {
  assert.deepEqual(
    scrubAnalyticsProperties({
      $session_entry_url: "https://web.storyboard.test/onboarding?invite=abc123",
      $session_entry_pathname: "/onboarding",
      $session_entry_host: "web.storyboard.test",
      $session_entry_referrer: "https://mail.example.com/inbox/thread/booker@venue.example",
      $session_entry_referring_domain: "mail.example.com",
      $session_entry_gclid: "ad-click",
      $session_entry_utm_source: "newsletter",
      sessionToken: "s3cr3t-session-value"
    }),
    {
      $session_entry_url: "https://web.storyboard.test/onboarding",
      $session_entry_pathname: "/onboarding",
      $session_entry_host: "web.storyboard.test",
      $session_entry_referrer: "https://mail.example.com",
      $session_entry_referring_domain: "mail.example.com",
      $session_entry_utm_source: "newsletter",
      sessionToken: FILTERED,
      $geoip_disable: true
    }
  );
  assert.equal(scrubAnalyticsProperties({ $session_entry_referrer: "$direct" }).$session_entry_referrer, "$direct");
});

test("Sentry data collection is off in every category", () => {
  const collection = shared.sentryDataCollection();
  assert.deepEqual(collection, {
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
  });
  collection.httpBodies.push("incomingRequest");
  assert.deepEqual(shared.sentryDataCollection().httpBodies, [], "each caller gets its own copy");
});

test("empty, non-string and malformed input passes through safely", () => {
  assert.equal(scrubText(""), "");
  assert.equal(scrubUrl(""), "");
  assert.equal(scrubUrl("http://[bad"), "http://[bad");
  assert.equal(scrubUrl("mailto:booker@venue.example"), "mailto:[email]");
  assert.equal(scrubSentryEvent(undefined), undefined);
  assert.deepEqual(scrubValue([1, true, null, undefined]), [1, true, null, undefined]);
});
