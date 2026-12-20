import { test } from "node:test";
import assert from "node:assert/strict";
import { routes, publicOrPlatform } from "./artist-routes.mjs";

test("every controller route resolves membership or has an explicit public/platform exemption", (t) => {
  const inventory = new Set(routes.map(({ key }) => key));
  assert.equal(inventory.size, routes.length, "duplicate route");
  assert.deepEqual([...publicOrPlatform].filter((key) => !inventory.has(key)), [], "stale exemptions");
  for (const key of ["DELETE /integrations/connections/:provider", "POST /integrations/connections/health"]) {
    const route = routes.find((candidate) => candidate.key === key);
    assert.ok(route?.scoped && !route.exempt, `${key} must resolve membership`);
  }
  const missing = routes.filter((route) => !route.scoped && !route.exempt);
  t.diagnostic(`${routes.length} routes, ${publicOrPlatform.size} public/platform, ${missing.length} unscoped`);
  for (const route of routes) t.diagnostic(`${route.key} — ${route.exempt ? "public/platform" : route.scoped ? "membership" : "MISSING"}`);
  assert.deepEqual(missing.map(({ key }) => key), []);
});

test("weekly decisions require band membership and system mail routes have exact platform exemptions", () => {
  const inventory = new Map(routes.map((route) => [route.key, route]));
  for (const key of ["GET /manager/weekly-plan", "POST /approvals/batch-approve"]) {
    assert.equal(inventory.get(key)?.scoped, true, key);
    assert.equal(inventory.get(key)?.exempt, false, key);
  }
  for (const key of ["GET /notification-preferences", "PATCH /notification-preferences", "GET /public/unsubscribe", "POST /public/unsubscribe"]) {
    assert.equal(inventory.get(key)?.exempt, true, key);
  }
});
