import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaModule from "../../dist/lib/prisma.js";
import preferencesModule from "../../dist/system-mail/notification-preference.service.js";
import controllerModule from "../../dist/system-mail/notification-preferences.controller.js";
import mailModule from "../../dist/system-mail/system-mail.service.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();

test("a provider can submit the advertised one-click form and suppress only the addressed operator", async (t) => {
  const client = prismaModule.createPrismaClient();
  const ids = [randomUUID(), randomUUID()];
  t.after(async () => {
    await client.operator.deleteMany({ where: { id: { in: ids } } });
    await client.$disconnect();
  });
  await client.operator.createMany({ data: ids.map((id) => ({ id, email: `${id}@example.test` })) });
  const received = [];
  const provider = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    received.push(JSON.parse(body));
    response.writeHead(202).end();
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => provider.close());
  const settings = {
    NODE_ENV: "test", SESSION_SECRET: randomUUID(), API_URL: "https://api.example.test",
    SYSTEM_MAIL_HTTP_URL: `http://127.0.0.1:${provider.address().port}/mail`,
    SYSTEM_MAIL_HTTP_TOKEN: randomUUID(), SYSTEM_MAIL_FROM: "system@example.test"
  };
  const config = { get: (key) => settings[key], getOrThrow: (key) => settings[key] };
  const { NotificationPreferenceService } = preferencesModule;
  const preferences = new NotificationPreferenceService({ client }, config);
  const mail = new mailModule.SystemMailService(config, preferences);
  class UnsubscribeTestModule {}
  Module({
    controllers: [controllerModule.PublicUnsubscribeController],
    providers: [{ provide: NotificationPreferenceService, useValue: preferences }]
  })(UnsubscribeTestModule);
  const app = await NestFactory.create(UnsubscribeTestModule, new FastifyAdapter(), { logger: false, abortOnError: false });
  t.after(() => app.close());
  await app.init();

  const send = (operatorId) => mail.send({
    operatorId, to: `${operatorId}@example.test`, category: "weekly_digest", subject: "Weekly plan", text: "Review your drafts"
  });
  assert.equal((await send(ids[0])).status, "sent");
  const headers = received[0].headers;
  const link = new URL(/^<([^>]+)>/.exec(headers["List-Unsubscribe"])[1]);
  for (let i = 0; i < 2; i++) {
    const result = await app.inject({
      method: "POST", url: link.pathname + link.search,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: headers["List-Unsubscribe-Post"]
    });
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.json(), { ok: true });
  }
  assert.equal((await send(ids[0])).status, "suppressed");
  assert.equal((await send(ids[1])).status, "sent");
  assert.equal(received.length, 2);
  assert.equal(await client.notificationPreference.count({ where: { operatorId: { in: ids } } }), 2);
});
