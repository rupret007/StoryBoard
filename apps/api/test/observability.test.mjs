import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { createTransport, getClient } = require("@sentry/core");
const { BadRequestException, HttpException, NotFoundException, ServiceUnavailableException } = require("@nestjs/common");
const sentry = require("../dist/observability/sentry.js");
const { ReportExceptionsFilter, exceptionStatus } = require("../dist/observability/report-exceptions.filter.js");

const DSN = "https://publickey@o11.ingest.sentry.io/22";
const sent = [];
const recordingTransport = (options) =>
  createTransport(options, async (request) => {
    sent.push(typeof request.body === "string" ? request.body : Buffer.from(request.body).toString("utf8"));
    return { statusCode: 200 };
  });

function sentEvents() {
  return sent.flatMap((body) => {
    const lines = body.split("\n").filter(Boolean);
    const events = [];
    for (let index = 1; index < lines.length; index += 2) {
      if (JSON.parse(lines[index]).type === "event") events.push(JSON.parse(lines[index + 1]));
    }
    return events;
  });
}

test("nothing starts and nothing is reported without SENTRY_DSN", async () => {
  assert.equal(sentry.startApiObservability({}, recordingTransport), false);
  assert.equal(sentry.startApiObservability({ SENTRY_DSN: "   ", NODE_ENV: "production" }, recordingTransport), false);
  assert.equal(getClient(), undefined);
  assert.equal(sentry.apiObservabilityEnabled(), false);
  sentry.captureApiError(new Error("boom"), { kind: "request", method: "GET" });
  sentry.reportFailedJob({ name: "invite.send", attemptsMade: 1 }, new Error("boom"));
  assert.equal(await sentry.flushApiObservability(), true);
  assert.deepEqual(sent, []);
});

test("an invalid DSN leaves reporting off instead of crashing the API", async () => {
  assert.equal(sentry.startApiObservability({ SENTRY_DSN: "not-a-dsn" }, recordingTransport), false);
  assert.equal(sentry.apiObservabilityEnabled(), false);
  sentry.captureApiError(new Error("boom"), { kind: "request" });
  assert.deepEqual(sent, []);
});

test("a failed job is reported by name and attempt, scrubbed, with no job data and nothing collected", async () => {
  assert.equal(sentry.startApiObservability({ SENTRY_DSN: ` ${DSN} `, NODE_ENV: "production" }, recordingTransport), true);
  const options = getClient().getOptions();
  assert.deepEqual(options.dataCollection, {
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
  assert.equal(options.tracesSampleRate, 0);
  assert.equal(options.sendClientReports, false);

  const job = { name: "invite.send", attemptsMade: 2, data: { inviteeEmail: "booker@venue.example", acceptUrl: "https://web.storyboard.test/onboarding?invite=abc123" } };
  sentry.reportFailedJob(job, new Error("Invite to booker@venue.example failed: https://web.storyboard.test/onboarding?invite=abc123"));
  assert.equal(await sentry.flushApiObservability(), true);

  const [event] = sentEvents();
  assert.equal(event.exception.values[0].value, "Invite to [email] failed: https://web.storyboard.test/onboarding?invite=[Filtered]");
  assert.deepEqual(event.exception.values[0].mechanism, { type: "bullmq.worker", handled: false });
  assert.ok(event.exception.values[0].stacktrace.frames.length > 0, "Node stack frames are parsed");
  assert.deepEqual(event.tags, { kind: "job", job: "invite.send", attempt: "2" });
  assert.equal(event.platform, "node");
  assert.equal(event.environment, "production");
  assert.equal(event.release, undefined);
  assert.equal(event.user, undefined);
  const serialized = sent.join("\n");
  for (const secret of ["booker@venue.example", "abc123", "inviteeEmail", "acceptUrl"]) {
    assert.equal(serialized.includes(secret), false, `${secret} leaked`);
  }
});

test("a configured Sentry release is attached and a blank release is omitted", () => {
  assert.equal(sentry.startApiObservability({ SENTRY_DSN: DSN, SENTRY_RELEASE: "   " }, recordingTransport), true);
  assert.equal(getClient().getOptions().release, undefined);
  assert.equal(sentry.startApiObservability({ SENTRY_DSN: DSN, SENTRY_RELEASE: "  storyboard@abc123  " }, recordingTransport), true);
  assert.equal(getClient().getOptions().release, "storyboard@abc123");
  assert.equal(sentry.startApiObservability({ SENTRY_DSN: DSN, SENTRY_RELEASE: "user:pass@host" }, recordingTransport), true);
  assert.equal(getClient().getOptions().release, undefined);
  assert.equal(sentry.startApiObservability({ SENTRY_DSN: DSN, SENTRY_RELEASE: "sha/../name" }, recordingTransport), true);
  assert.equal(getClient().getOptions().release, undefined);
  assert.equal(sentry.startApiObservability({ SENTRY_DSN: DSN, SENTRY_RELEASE: "abc\u200bdef" }, recordingTransport), true);
  assert.equal(getClient().getOptions().release, undefined);
  assert.equal(sentry.startApiObservability({ SENTRY_DSN: DSN, NODE_ENV: "production" }, recordingTransport), true);
  assert.equal(getClient().getOptions().release, undefined);
  assert.equal(getClient().getOptions().environment, "production");
});

test("the reporting filter answers like Nest and reports only failures that were not the caller's fault", async () => {
  sent.length = 0;
  const replies = [];
  const adapter = {
    isHeadersSent: () => false,
    reply: (_response, body, status) => replies.push({ body, status }),
    end: () => undefined
  };
  const filter = new ReportExceptionsFilter(adapter);
  const request = { method: "GET", url: "/calendar-feed/tok123secret.ics?token=t0k", routeOptions: { url: "/calendar-feed/:token.ics" } };
  const host = {
    getType: () => "http",
    getArgByIndex: (index) => (index === 0 ? request : {}),
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({}) })
  };

  filter.catch(new NotFoundException("Feed not found"), host);
  filter.catch(new BadRequestException("Bad token"), host);
  filter.catch(Object.assign(new Error("Payload too large"), { statusCode: 413 }), host);
  filter.catch(new ServiceUnavailableException("Calendar is unavailable"), host);
  filter.catch(new TypeError("Cannot read properties of undefined for booker@venue.example"), host);
  assert.deepEqual(replies.map((reply) => reply.status), [404, 400, 413, 503, 500]);
  assert.deepEqual(replies[4].body, { statusCode: 500, message: "Internal server error" });

  await sentry.flushApiObservability();
  const events = sentEvents();
  assert.deepEqual(events.map((event) => event.exception.values[0].value), ["Calendar is unavailable", "Cannot read properties of undefined for [email]"]);
  for (const event of events) {
    assert.deepEqual(event.tags, { kind: "request", method: "GET", route: "/calendar-feed/:token.ics" });
    assert.equal(event.request, undefined);
  }
  assert.equal(sent.join("\n").includes("tok123secret"), false);
});

test("compose passes SENTRY_RELEASE into the API runtime environment", () => {
  const app = readFileSync(new URL("../../../docker-compose.app.yml", import.meta.url), "utf8");
  const production = readFileSync(new URL("../../../docker-compose.production.yml", import.meta.url), "utf8");
  const appApi = app.split("\n  api:\n")[1]?.split("\n  web:\n")[0] ?? "";
  const prodApi = production.split("\n  api:\n")[1]?.split("\n  web:\n")[0] ?? "";
  assert.match(appApi, /args:\n\s+SENTRY_RELEASE: \$\{SENTRY_RELEASE:-\}/);
  assert.match(appApi, /environment:[\s\S]*SENTRY_RELEASE: \$\{SENTRY_RELEASE:-\}/);
  assert.match(prodApi, /SENTRY_RELEASE: \$\{SENTRY_RELEASE:-\}/);
  assert.doesNotMatch(prodApi, /^\s+build:/m);
});

test("the API image accepts an optional Sentry release build arg", () => {
  const dockerfile = readFileSync(new URL("../../../Dockerfile.api", import.meta.url), "utf8");
  const runtimeAt = dockerfile.indexOf("FROM build AS runtime");
  const argAt = dockerfile.indexOf("ARG SENTRY_RELEASE=");
  assert.ok(runtimeAt > -1 && argAt > runtimeAt, "SENTRY_RELEASE is a runtime build arg");
  assert.match(dockerfile, /ENV SENTRY_RELEASE=\$SENTRY_RELEASE/);
});

test("sampled Sentry events carry a hashed band id and never leak band names, emails, or raw ids", async () => {
  const previous = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = "round9-band-hash-secret-value";
  try {
    assert.equal(sentry.startApiObservability({ SENTRY_DSN: DSN, NODE_ENV: "production" }, recordingTransport), true);
    const samples = Array.from({ length: 40 }, (_, index) => ({
      artistId: `artist_${index}_cuidvalue`,
      bandName: `Secret Band ${index} Rad Dad`,
      email: `owner${index}@band.example`
    }));
    for (const sample of samples) {
      sent.length = 0;
      sentry.captureApiError(
        new Error(`Failure for ${sample.email} ${sample.artistId}`),
        { kind: "request", method: "GET", route: "/events", artistId: sample.artistId }
      );
      sentry.reportFailedJob(
        { name: "showday.telegram.scan", attemptsMade: 1, data: { artistId: sample.artistId } },
        new Error(`Job failed for ${sample.artistId} ${sample.email}`)
      );
      assert.equal(await sentry.flushApiObservability(), true);
      const events = sentEvents();
      assert.equal(events.length, 2);
      const expected = sentry.hashBandId(sample.artistId, process.env.SESSION_SECRET);
      for (const event of events) {
        assert.equal(event.tags.band, expected);
        const serialized = JSON.stringify(event);
        for (const secret of [sample.bandName, sample.email, sample.artistId]) {
          assert.equal(serialized.includes(secret), false, `${secret} leaked`);
        }
        assert.equal(Object.values(event.tags).includes(sample.bandName), false);
      }
    }
  } finally {
    if (previous === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previous;
  }
});

test("the reported status matches the status Nest answers with", () => {
  assert.equal(exceptionStatus(new HttpException("Bad gateway", 502)), 502);
  assert.equal(exceptionStatus(new NotFoundException()), 404);
  assert.equal(exceptionStatus(Object.assign(new Error("Too large"), { statusCode: 413 })), 413);
  assert.equal(exceptionStatus({ statusCode: 404 }), 500);
  assert.equal(exceptionStatus(new Error("boom")), 500);
  assert.equal(exceptionStatus(null), 500);
  assert.equal(exceptionStatus("boom"), 500);
});
