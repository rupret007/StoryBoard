import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href);
  return module.default ?? module;
};
const [serviceMod, controllerMod, signatureMod] = await Promise.all([
  load("grokbot/grokbot-escalations.service.js"),
  load("grokbot/grokbot-escalations.controller.js"),
  load("grokbot/grokbot-signature.js")
]);

const SECRET = "s".repeat(40);
const BEARER = "retry-bearer-token-1";
const URL = "https://bot.example.test/hooks/storyboard";
const statusOf = (error) => error?.getStatus?.();

function configOf(values) {
  return { get: (key) => values[key] };
}

function memory(seed = {}, extras = {}) {
  let row = {
    id: "esc-1",
    artistId: "band-1",
    kind: "research",
    status: "failed",
    summary: "Who books Example Hall? booker@venue.example +1 512 555 0100",
    lastError: "webhook responded 502",
    approvedAt: new Date("2026-12-03T12:00:00Z"),
    dispatchedAt: null,
    payload: { escalationId: "esc-1", version: 1, event: "storyboard.grokbot.escalation", type: "research" },
    ...seed
  };
  const audits = [];
  const claims = [];
  const matches = (where) => {
    if (!where || typeof where !== "object") return true;
    if (Array.isArray(where.AND) && where.AND.some((part) => !matches(part))) return false;
    if (Array.isArray(where.OR) && where.OR.length > 0 && !where.OR.some((part) => matches(part))) return false;
    if (where.id && where.id !== row.id) return false;
    if (where.artistId && where.artistId !== row.artistId) return false;
    if (where.status?.in && !where.status.in.includes(row.status)) return false;
    if (typeof where.status === "string" && where.status !== row.status) return false;
    if (where.approvedAt?.not === null && row.approvedAt == null) return false;
    if (where.updatedAt?.lt instanceof Date) {
      const at = row.updatedAt instanceof Date ? row.updatedAt.getTime() : Number.NaN;
      if (!Number.isFinite(at) || at >= where.updatedAt.lt.getTime()) return false;
    }
    if (where.lastError && typeof where.lastError === "object" && "not" in where.lastError) {
      if (row.lastError === where.lastError.not) return false;
    } else if (Object.prototype.hasOwnProperty.call(where, "lastError") && where.lastError !== row.lastError) {
      return false;
    }
    return true;
  };
  return {
    audits,
    claims,
    current: () => row,
    service: new serviceMod.GrokBotEscalationsService({
      client: {
        grokBotEscalation: {
          findFirst: async ({ where }) => (matches(where) ? { ...row } : null),
          updateMany: async ({ where, data }) => {
            claims.push(where);
            if (!matches(where)) return { count: 0 };
            row = { ...row, ...data, updatedAt: new Date() };
            return { count: 1 };
          }
        },
        venue: {
          findFirst: async ({ where } = {}) => {
            const venue = extras.venue ?? null;
            if (!venue) return null;
            if (where?.id && where.id !== venue.id) return null;
            if (where?.artistId && where.artistId !== venue.artistId) return null;
            return venue;
          }
        }
      }
    }, configOf({
      GROKBOT_WEBHOOK_URL: URL,
      GROKBOT_WEBHOOK_SECRET: SECRET,
      GROKBOT_WEBHOOK_BEARER_TOKEN: `  ${BEARER}  `
    }), { log: async (entry) => { audits.push(entry); } }, {}, {}, {})
  };
}

const operator = { id: "owner", email: "owner@example.com" };

test("dispatch headers keep the signatures and add a trimmed bearer only when it is long enough", () => {
  const body = JSON.stringify({ escalationId: "esc-1" });
  const headers = signatureMod.grokBotDispatchHeaders({ secret: SECRET, timestamp: 1_800_000_000, body, bearerToken: `  ${BEARER}  ` });
  assert.equal(headers.Authorization, `Bearer ${BEARER}`);
  assert.equal(headers["x-storyboard-event"], "storyboard.grokbot.escalation");
  assert.equal(headers["x-storyboard-timestamp"], "1800000000");
  assert.equal(headers["x-storyboard-signature"], signatureMod.signGrokBotBody(SECRET, 1_800_000_000, body));
  assert.equal(headers["X-Hub-Signature-256"], signatureMod.signGrokBotHubBody(SECRET, body));
  assert.equal("Authorization" in signatureMod.grokBotDispatchHeaders({ secret: SECRET, timestamp: 1, body, bearerToken: "short" }), false);
  assert.equal("Authorization" in signatureMod.grokBotDispatchHeaders({ secret: SECRET, timestamp: 1, body, bearerToken: "   " }), false);
  assert.equal("Authorization" in signatureMod.grokBotDispatchHeaders({ secret: SECRET, timestamp: 1, body }), false);
  assert.equal(JSON.stringify(headers).includes(SECRET), false);
});

test("retry sends the signed webhook with a bearer token and records the dispatch", async () => {
  const mem = memory();
  const calls = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: 204 });
  };
  try {
    const updated = await mem.service.retry("band-1", "esc-1", operator);
    assert.equal(updated.status, "sent");
    assert.equal(updated.lastError, null);
    assert.ok(updated.dispatchedAt instanceof Date);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, URL);
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${BEARER}`);
    assert.equal(calls[0].init.headers["x-storyboard-signature"], signatureMod.signGrokBotBody(SECRET, Number(calls[0].init.headers["x-storyboard-timestamp"]), calls[0].init.body));
    assert.equal(calls[0].init.headers["X-Hub-Signature-256"], signatureMod.signGrokBotHubBody(SECRET, calls[0].init.body));
    assert.equal(JSON.stringify(calls[0].init.body).includes(BEARER), false);
    assert.deepEqual(mem.audits[0].metadata, { kind: "research", dispatchStatus: "sent", httpStatus: 204 });
    const leaked = JSON.stringify(mem.audits);
    for (const secret of [BEARER, SECRET, "booker@venue.example", "512", "Example Hall"]) {
      assert.equal(leaked.includes(secret), false, secret);
    }
  } finally {
    globalThis.fetch = previous;
  }
});

test("retry refuses unapproved, answered, sent, and in-progress handoffs", async () => {
  const previous = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async () => {
    calls.push("fetch");
    return new Response(null, { status: 204 });
  };
  try {
    for (const seed of [
      { status: "awaiting_approval", approvedAt: null },
      { status: "failed", approvedAt: null },
      { status: "answered", approvedAt: new Date() },
      { status: "sent", approvedAt: new Date() },
      { status: "in_progress", approvedAt: new Date() },
      { status: "cancelled", approvedAt: null },
      { status: "declined", approvedAt: new Date() }
    ]) {
      const mem = memory(seed);
      await assert.rejects(() => mem.service.retry("band-1", "esc-1", operator), (error) => statusOf(error) === 409);
      assert.equal(mem.audits.length, 0);
    }
    await assert.rejects(() => memory().service.retry("band-1", "missing", operator), (error) => statusOf(error) === 404);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = previous;
  }
});

test("a failed webhook retry stays failed without leaking the bearer or the transport error", async () => {
  const mem = memory();
  const previous = globalThis.fetch;
  globalThis.fetch = async () => {
    const error = new Error(`connect failed ${BEARER}`);
    error.name = "TypeError";
    throw error;
  };
  try {
    const updated = await mem.service.retry("band-1", "esc-1", operator);
    assert.equal(updated.status, "failed");
    assert.equal(updated.lastError, "webhook unreachable");
    assert.equal(updated.dispatchedAt, null);
    assert.equal(mem.audits[0].metadata.error, "webhook unreachable");
    assert.equal(JSON.stringify(updated).includes(BEARER), false);
    assert.equal(JSON.stringify(mem.audits).includes(BEARER), false);
  } finally {
    globalThis.fetch = previous;
  }
});

test("an unconfigured retry does not dispatch", async () => {
  let row = {
    id: "esc-1", artistId: "band-1", kind: "call", status: "not_configured", lastError: null,
    approvedAt: new Date(), dispatchedAt: null,
    payload: { escalationId: "esc-1", type: "call" }
  };
  const audits = [];
  const service = new serviceMod.GrokBotEscalationsService({
    client: {
      grokBotEscalation: {
        findFirst: async () => ({ ...row }),
        updateMany: async ({ data }) => { row = { ...row, ...data }; return { count: 1 }; }
      }
    }
  }, configOf({}), { log: async (entry) => { audits.push(entry); } }, {}, {}, {});
  const calls = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async () => { calls.push("fetch"); return new Response(null, { status: 204 }); };
  try {
    const updated = await service.retry("band-1", "esc-1", operator);
    assert.equal(updated.status, "not_configured");
    assert.equal(updated.lastError, null);
    assert.equal(calls.length, 0);
    assert.deepEqual(audits[0].metadata, { kind: "call", dispatchStatus: "not_configured" });
  } finally {
    globalThis.fetch = previous;
  }
});

test("a retry during an in-flight dispatch returns 409 and does not send a second webhook", async () => {
  const mem = memory();
  let fetches = 0;
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  const previous = globalThis.fetch;
  globalThis.fetch = async () => {
    fetches += 1;
    await gate;
    return new Response(null, { status: 204 });
  };
  try {
    const first = mem.service.retry("band-1", "esc-1", operator);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fetches, 1);
    assert.equal(mem.current().lastError, "dispatch pending");
    await assert.rejects(() => mem.service.retry("band-1", "esc-1", operator), (error) => statusOf(error) === 409);
    assert.equal(fetches, 1);
    assert.equal(mem.audits.length, 0);
    release();
    const updated = await first;
    assert.equal(updated.status, "sent");
    assert.equal(fetches, 1);
  } finally {
    release();
    globalThis.fetch = previous;
  }
});

test("a fresh dispatch pending retry returns 409 and does not send", async () => {
  const mem = memory({
    status: "failed",
    lastError: "dispatch pending",
    updatedAt: new Date(Date.now() - 30_000)
  });
  let fetches = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = async () => {
    fetches += 1;
    return new Response(null, { status: 204 });
  };
  try {
    await assert.rejects(() => mem.service.retry("band-1", "esc-1", operator), (error) => statusOf(error) === 409);
    assert.equal(fetches, 0);
    assert.equal(mem.current().lastError, "dispatch pending");
    assert.equal(mem.current().status, "failed");
    assert.equal(mem.audits.length, 0);
    const claim = mem.claims[0];
    assert.equal(claim.lastError, "dispatch pending");
    assert.ok(claim.updatedAt.lt instanceof Date);
    const ttl = Date.now() - claim.updatedAt.lt.getTime();
    assert.ok(ttl >= 119_000 && ttl <= 121_000, `stale cutoff was ${ttl}ms`);
  } finally {
    globalThis.fetch = previous;
  }
});

test("a stale dispatch pending retry is reclaimed and sends once", async () => {
  const mem = memory({
    status: "failed",
    lastError: "dispatch pending",
    updatedAt: new Date(Date.now() - 180_000)
  });
  let fetches = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = async () => {
    fetches += 1;
    return new Response(null, { status: 204 });
  };
  try {
    const updated = await mem.service.retry("band-1", "esc-1", operator);
    assert.equal(updated.status, "sent");
    assert.equal(updated.lastError, null);
    assert.equal(fetches, 1);
    assert.equal(mem.audits[0].metadata.dispatchStatus, "sent");
    const claim = mem.claims[0];
    assert.equal(claim.lastError, "dispatch pending");
    assert.ok(claim.updatedAt.lt instanceof Date);
    assert.ok(mem.claims[0].updatedAt.lt.getTime() > new Date(Date.now() - 180_000).getTime());
  } finally {
    globalThis.fetch = previous;
  }
});

test("only one of two overlapping stale dispatch pending retries sends", async () => {
  const mem = memory({
    status: "failed",
    lastError: "dispatch pending",
    updatedAt: new Date(Date.now() - 180_000)
  });
  let fetches = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = async () => {
    fetches += 1;
    return new Response(null, { status: 204 });
  };
  try {
    const [first, second] = await Promise.allSettled([
      mem.service.retry("band-1", "esc-1", operator),
      mem.service.retry("band-1", "esc-1", operator)
    ]);
    const fulfilled = [first, second].filter((item) => item.status === "fulfilled");
    const rejected = [first, second].filter((item) => item.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(statusOf(rejected[0].reason), 409);
    assert.equal(fulfilled[0].value.status, "sent");
    assert.equal(fetches, 1);
    assert.ok(mem.claims.some((where) => where.lastError === "dispatch pending" && where.updatedAt?.lt instanceof Date));
  } finally {
    globalThis.fetch = previous;
  }
});

test("retry while approval is still sending returns 409 and does not dispatch", async () => {
  const mem = memory({ status: "failed", lastError: "dispatch pending" });
  let fetches = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = async () => {
    fetches += 1;
    return new Response(null, { status: 204 });
  };
  try {
    await assert.rejects(() => mem.service.retry("band-1", "esc-1", operator), (error) => statusOf(error) === 409);
    assert.equal(fetches, 0);
    assert.equal(mem.current().lastError, "dispatch pending");
    assert.equal(mem.audits.length, 0);
  } finally {
    globalThis.fetch = previous;
  }
});

test("retry refuses a call after the venue is marked do not contact", async () => {
  const mem = memory({
    kind: "call",
    venueId: "venue-1",
    lastError: "webhook unreachable",
    briefing: { text: "Call notes", kind: "call" }
  }, {
    venue: { id: "venue-1", artistId: "band-1", name: "Example Hall", city: "Austin", doNotContact: true }
  });
  let fetches = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = async () => {
    fetches += 1;
    return new Response(null, { status: 204 });
  };
  try {
    await assert.rejects(() => mem.service.retry("band-1", "esc-1", operator), (error) => {
      assert.equal(statusOf(error), 409);
      assert.match(error.message, /do not contact/);
      return true;
    });
    assert.equal(fetches, 0);
    assert.equal(mem.current().status, "failed");
    assert.equal(mem.audits.length, 0);
  } finally {
    globalThis.fetch = previous;
  }
});

test("retry still sends research when a venue is marked do not contact", async () => {
  const mem = memory({
    kind: "research",
    venueId: "venue-1",
    briefing: { text: "Research notes", kind: "research" }
  }, {
    venue: { id: "venue-1", artistId: "band-1", name: "Example Hall", city: "Austin", doNotContact: true }
  });
  let fetches = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = async () => {
    fetches += 1;
    return new Response(null, { status: 204 });
  };
  try {
    const updated = await mem.service.retry("band-1", "esc-1", operator);
    assert.equal(updated.status, "sent");
    assert.equal(fetches, 1);
  } finally {
    globalThis.fetch = previous;
  }
});

test("only one of two overlapping retries dispatches", async () => {
  const mem = memory();
  let fetches = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = async () => {
    fetches += 1;
    return new Response(null, { status: 204 });
  };
  try {
    const [first, second] = await Promise.allSettled([
      mem.service.retry("band-1", "esc-1", operator),
      mem.service.retry("band-1", "esc-1", operator)
    ]);
    const fulfilled = [first, second].filter((item) => item.status === "fulfilled");
    const rejected = [first, second].filter((item) => item.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(statusOf(rejected[0].reason), 409);
    assert.equal(fetches, 1);
    assert.equal(fulfilled[0].value.status, "sent");
  } finally {
    globalThis.fetch = previous;
  }
});

test("retry uses the same owner, origin, and rate-limit guards as approve", async () => {
  const calls = [];
  const roles = {
    assertOwner: async (operatorId) => {
      if (operatorId !== "owner") {
        const error = new Error("Owner only");
        error.getStatus = () => 403;
        throw error;
      }
    }
  };
  const controller = new controllerMod.GrokBotEscalationsController(
    { retry: async (...args) => { calls.push(args); return { id: "esc-1", status: "sent" }; } },
    { resolveArtistId: async (_operatorId, _session, header) => header },
    roles
  );
  const req = {};
  await assert.rejects(
    () => controller.retry("esc-1", { id: "member", email: "member@example.com" }, req, "band-1"),
    (error) => statusOf(error) === 403
  );
  assert.equal(calls.length, 0);
  const updated = await controller.retry("esc-1", { id: "owner", email: "owner@example.com" }, req, "band-1");
  assert.equal(updated.status, "sent");
  assert.deepEqual(calls[0].slice(0, 2), ["band-1", "esc-1"]);

  const controllerSrc = readFileSync(join(dir, "..", "src", "grokbot", "grokbot-escalations.controller.ts"), "utf8");
  const retryAt = controllerSrc.indexOf('@Post(":id/retry")');
  const approveAt = controllerSrc.indexOf('@Post(":id/approve")');
  assert.ok(retryAt > approveAt);
  assert.match(controllerSrc.slice(retryAt, retryAt + 420), /assertOwner\(op\.id, artistId\)/);
  const csrf = readFileSync(join(dir, "..", "src", "auth", "csrf-origin.guard.ts"), "utf8");
  assert.doesNotMatch(csrf, /grokbot\/escalations/);
  const limit = readFileSync(join(dir, "..", "src", "auth", "auth-integration-rate-limit.ts"), "utf8");
  assert.doesNotMatch(limit, /grokbot\/escalations/);
});
