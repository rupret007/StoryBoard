import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const { SystemMailService, createSystemMailAdapter } = require("../dist/system-mail/system-mail.service.js");
const { MockSystemMailAdapter } = require("../dist/system-mail/mock-system-mail.adapter.js");
const { HttpSystemMailAdapter } = require("../dist/system-mail/http-system-mail.adapter.js");
const { buildUnsubscribeHeaders } = require("../dist/system-mail/system-mail-headers.js");
const { NotificationPreferenceService } = require("../dist/system-mail/notification-preference.service.js");
const { NotificationPreferencesController, PublicUnsubscribeController } = require("../dist/system-mail/notification-preferences.controller.js");
const { hashUnsubscribeToken } = require("../dist/system-mail/notification-token.js");
const dir = dirname(fileURLToPath(import.meta.url));
const envImport = await import(pathToFileURL(join(dir, "..", "dist", "config", "env.validation.js")).href);
const { validateEnv } = envImport.default ?? envImport;

const SECRET = "test-session-secret-for-unsubscribe";
const config = (values = {}) => ({
  get: (key) => ({ NODE_ENV: "test", ...values })[key],
  getOrThrow: (key) => ({ SESSION_SECRET: SECRET, API_URL: "https://api.example.test", WEB_URL: "https://app.example.test", ...values })[key]
});

function fakePrisma() {
  const rows = [];
  return {
    rows,
    client: {
      notificationPreference: {
        findUnique: async ({ where }) => rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) ?? null,
        create: async ({ data }) => { const row = { productUpdates: true, weeklyDigest: true, unsubscribedAt: null, ...data }; rows.push(row); return row; },
        update: async ({ where, data }) => Object.assign(rows.find((r) => r.id === where.id), data)
      }
    }
  };
}
function build(values) {
  const prisma = fakePrisma();
  const preferences = new NotificationPreferenceService(prisma, config(values));
  return { prisma, preferences, mail: new SystemMailService(config(values), preferences) };
}

test("mock outbox records system mail and exposes it for tests", async () => {
  const { mail } = build();
  const result = await mail.send({ to: "player@example.test", subject: "Hello", text: "Body", category: "security" });
  assert.equal(result.status, "sent");
  assert.equal(result.adapter, "mock");
  assert.equal(mail.mockOutbox().length, 1);
  assert.equal(mail.mockOutbox()[0].to, "player@example.test");
  assert.equal(mail.mockOutbox()[0].from, "no-reply@bandduder.invalid");
});

test("mock outbox is bounded", async () => {
  const adapter = new MockSystemMailAdapter(2);
  for (let i = 0; i < 5; i += 1) await adapter.send({ from: "a@b.test", to: "c@d.test", subject: String(i), text: "", headers: {} });
  assert.deepEqual(adapter.outbox().map((m) => m.subject), ["3", "4"]);
});

test("production without configuration is a safe no-op", async () => {
  const { mail } = build({ NODE_ENV: "production" });
  assert.equal(mail.isEnabled(), false);
  assert.deepEqual(await mail.send({ to: "a@b.test", subject: "s", text: "t", category: "invite" }), { status: "disabled", reason: "not_configured" });
  assert.equal(createSystemMailAdapter({ nodeEnv: "production" }), null);
  assert.equal(createSystemMailAdapter({ nodeEnv: "production", url: "https://mail.example.test/send", token: "x".repeat(20), from: "hi@example.test" }).kind, "http");
});

test("development and tests never select a live system mail provider", () => {
  const live = { url: "https://mail.example.test/send", token: "x".repeat(20), from: "hi@example.test" };
  assert.equal(createSystemMailAdapter({ nodeEnv: "development", ...live }).kind, "mock");
  assert.equal(createSystemMailAdapter({ nodeEnv: "test", ...live }).kind, "mock");
  assert.equal(createSystemMailAdapter({ nodeEnv: "test", url: "http://127.0.0.1:9/mail", token: "x".repeat(20), from: "hi@example.test" }).kind, "http");
  assert.equal(createSystemMailAdapter({ nodeEnv: "development" }).kind, "mock");
});

test("non security mail carries List-Unsubscribe and List-Unsubscribe-Post, security mail carries neither", async () => {
  const { mail, preferences } = build();
  await mail.send({ to: "a@example.test", subject: "News", text: "t", category: "product_updates", operatorId: "op-1" });
  const headers = mail.mockOutbox()[0].headers;
  const token = await preferences.unsubscribeTokenFor("op-1");
  assert.match(headers["List-Unsubscribe"], new RegExp(`^<https://api\\.example\\.test/public/unsubscribe\\?token=${token}>, <mailto:no-reply@bandduder\\.invalid\\?subject=unsubscribe>$`));
  assert.equal(headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  await mail.send({ to: "a@example.test", subject: "Reset", text: "t", category: "security", operatorId: "op-1" });
  assert.deepEqual(mail.mockOutbox()[1].headers, {});
});

test("invite mail to someone without an account still gets a mailto List-Unsubscribe", async () => {
  const { mail } = build({ SYSTEM_MAIL_FROM: "hello@example.test" });
  await mail.send({ to: "new@example.test", subject: "Invite", text: "t", category: "invite" });
  const headers = mail.mockOutbox()[0].headers;
  assert.equal(headers["List-Unsubscribe"], "<mailto:hello@example.test?subject=unsubscribe>");
  assert.equal(headers["List-Unsubscribe-Post"], undefined);
});

test("header builder rejects injection and plain http", () => {
  assert.throws(() => buildUnsubscribeHeaders({ category: "weekly_digest", unsubscribeUrl: "http://evil.example.test/u" }));
  assert.throws(() => buildUnsubscribeHeaders({ category: "weekly_digest", fallbackMailto: "a@b.test\r\nBcc: x@y.test" }));
  assert.deepEqual(buildUnsubscribeHeaders({ category: "security", unsubscribeUrl: "https://x.test/u" }), {});
});

test("unsubscribe token is opaque, stable, and only its hash is stored", async () => {
  const { preferences, prisma } = build();
  const first = await preferences.unsubscribeTokenFor("op-1");
  assert.equal(await preferences.unsubscribeTokenFor("op-1"), first);
  assert.equal(prisma.rows.length, 1);
  assert.equal(prisma.rows[0].unsubscribeTokenHash, hashUnsubscribeToken(first));
  assert.ok(!JSON.stringify(prisma.rows).includes(first));
  assert.notEqual(await preferences.unsubscribeTokenFor("op-2"), first);
});

test("public unsubscribe turns off non security mail, is idempotent, and answers the same for unknown tokens", async () => {
  const { preferences, mail, prisma } = build();
  const token = await preferences.unsubscribeTokenFor("op-1");
  const pub = new PublicUnsubscribeController(preferences);
  assert.deepEqual(await pub.unsubscribeFromLink(token), { ok: true });
  const stamp = prisma.rows[0].unsubscribedAt;
  assert.ok(stamp instanceof Date);
  assert.deepEqual(await pub.unsubscribe(undefined, { token }), { ok: true });
  assert.equal(prisma.rows[0].unsubscribedAt, stamp);
  assert.deepEqual(await pub.unsubscribe("not-a-real-token-value-0000000", undefined), { ok: true });
  assert.equal((await mail.send({ to: "a@example.test", subject: "n", text: "t", category: "weekly_digest", operatorId: "op-1" })).status, "suppressed");
  assert.equal((await mail.send({ to: "a@example.test", subject: "n", text: "t", category: "security", operatorId: "op-1" })).status, "sent");
  assert.equal((await mail.send({ to: "a@example.test", subject: "n", text: "t", category: "invite", operatorId: "op-1" })).status, "sent");
  await assert.rejects(pub.unsubscribe(undefined, {}), (error) => error.getStatus() === 400);
});

test("authenticated preferences read, update, and re-subscribe", async () => {
  const { preferences } = build();
  const controller = new NotificationPreferencesController(preferences);
  const operator = { id: "op-9", email: "o@example.test" };
  assert.deepEqual(await controller.get(operator), { productUpdates: true, weeklyDigest: true, unsubscribedAt: null });
  const off = await controller.update({ productUpdates: false, weeklyDigest: false }, operator);
  assert.equal(off.productUpdates, false);
  assert.ok(off.unsubscribedAt);
  const back = await controller.update({ weeklyDigest: true }, operator);
  assert.deepEqual([back.weeklyDigest, back.unsubscribedAt], [true, null]);
  assert.throws(() => controller.update({}, operator), (error) => error.getStatus() === 400);
  assert.throws(() => controller.update({ other: true }, operator), (error) => error.getStatus() === 400);
});

test("http adapter posts JSON with a bearer token and never leaks it in errors", async () => {
  const calls = [];
  const ok = new HttpSystemMailAdapter({ url: "https://mail.example.test/send", token: "secret-token-value-123" }, async (url, init) => { calls.push([url, init]); return new Response(JSON.stringify({ id: "msg-1" }), { status: 200 }); });
  const sent = await ok.send({ from: "f@example.test", to: "t@example.test", subject: "s", text: "b", headers: { "List-Unsubscribe": "<mailto:f@example.test>" } });
  assert.deepEqual(sent, { providerMessageId: "msg-1" });
  assert.equal(calls[0][1].headers.authorization, "Bearer secret-token-value-123");
  assert.equal(JSON.parse(calls[0][1].body).headers["List-Unsubscribe"], "<mailto:f@example.test>");
  assert.equal(calls[0][1].redirect, "error");
  const bad = new HttpSystemMailAdapter({ url: "https://mail.example.test/send", token: "secret-token-value-123" }, async () => new Response("denied secret-token-value-123", { status: 401 }));
  await assert.rejects(bad.send({ from: "f@x.test", to: "t@x.test", subject: "s", text: "b", headers: {} }), (error) => !error.message.includes("secret-token") && error.statusCode === 401);
  const down = new HttpSystemMailAdapter({ url: "https://mail.example.test/send", token: "secret-token-value-123" }, async () => { throw new Error("connect ECONNREFUSED"); });
  await assert.rejects(down.send({ from: "f@x.test", to: "t@x.test", subject: "s", text: "b", headers: {} }), /unreachable/);
});

test("a delivery failure is reported, not thrown", async () => {
  const { preferences } = build();
  const mail = new SystemMailService(config({ NODE_ENV: "production", SYSTEM_MAIL_HTTP_URL: "https://mail.example.test/send", SYSTEM_MAIL_HTTP_TOKEN: "t".repeat(20), SYSTEM_MAIL_FROM: "hi@example.test" }), preferences);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("no", { status: 500 });
  try {
    const result = await mail.send({ to: "a@example.test", subject: "s", text: "t", category: "security" });
    assert.equal(result.status, "failed");
    assert.equal(result.adapter, "http");
  } finally { globalThis.fetch = originalFetch; }
  assert.equal((await mail.send({ to: "not an email", subject: "s", text: "t", category: "security" })).status, "failed");
});

test("environment validation for system mail", () => {
  const base = { DATABASE_URL: "postgresql://u:p@localhost:5432/x", REDIS_URL: "redis://localhost:6379", SESSION_SECRET: "local-session-secret" };
  assert.equal(validateEnv(base).SYSTEM_MAIL_HTTP_URL, undefined);
  assert.equal(validateEnv({ ...base, SYSTEM_MAIL_HTTP_URL: "", SYSTEM_MAIL_HTTP_TOKEN: "", SYSTEM_MAIL_FROM: "" }).SYSTEM_MAIL_FROM, undefined);
  const full = { SYSTEM_MAIL_HTTP_URL: "https://mail.example.test/send", SYSTEM_MAIL_HTTP_TOKEN: "t".repeat(24), SYSTEM_MAIL_FROM: "hi@example.test" };
  assert.equal(validateEnv({ ...base, ...full }).SYSTEM_MAIL_FROM, "hi@example.test");
  assert.throws(() => validateEnv({ ...base, SYSTEM_MAIL_HTTP_URL: full.SYSTEM_MAIL_HTTP_URL }), /must be set together/);
  assert.throws(() => validateEnv({ ...base, ...full, SYSTEM_MAIL_HTTP_URL: "http://10.0.0.5/send", NODE_ENV: "production", SESSION_SECRET: "p".repeat(40) }), /SYSTEM_MAIL_HTTP_URL/);
});

test("optional system mail fails closed without an operator or when preferences cannot be checked", async () => {
  const { mail, preferences } = build();
  const message = { to: "a@example.test", category: "weekly_digest", subject: "Week", text: "Body" };
  assert.equal((await mail.send(message)).status, "failed");
  preferences.allows = async () => { throw new Error("private connection detail"); };
  const failed = await mail.send({ ...message, operatorId: "op-1" });
  assert.equal(failed.status, "failed");
  assert.doesNotMatch(failed.reason, /private connection detail/);
  assert.equal(mail.mockOutbox().length, 0);
});

test("system mail source never imports a band Gmail adapter or constructs HTTP delivery outside the factory", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const src = join(dir, "..", "src", "system-mail");
  for (const file of readdirSync(src)) {
    const text = readFileSync(join(src, file), "utf8");
    const imports = text.split("\n").filter((line) => /^\s*import\b/.test(line)).join("\n");
    assert.doesNotMatch(imports, /googleapis|gmail|AdapterRegistry|GMAIL_/i, file);
    if (file !== "system-mail.service.ts" && file !== "http-system-mail.adapter.ts") {
      assert.doesNotMatch(text, /new HttpSystemMailAdapter/, file);
    }
  }
  const factory = readFileSync(join(src, "system-mail.service.ts"), "utf8");
  assert.match(factory, /nodeEnv === "production" \|\| loopbackMailUrl/);
});

test("after a secret rotation newly issued unsubscribe links still work", async () => {
  const { prisma, preferences } = build();
  const previous = await preferences.unsubscribeTokenFor("op-1");
  const rotated = new NotificationPreferenceService(prisma, config({ SESSION_SECRET: "changed-session-secret-for-testing" }));
  const current = await rotated.unsubscribeTokenFor("op-1");
  assert.notEqual(current, previous);
  assert.equal(await rotated.unsubscribeByToken(current), true);
  assert.equal(await rotated.allows("op-1", "product_updates"), false);
});
