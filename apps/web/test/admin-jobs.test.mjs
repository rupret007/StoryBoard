import assert from "node:assert/strict";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

class ApiHttpError extends Error {
  constructor(status) { super("private provider details"); this.status = status; }
}

async function render(result) {
  const { default: Page } = loadWebModule("../src/app/(app)/admin/jobs/page.tsx", {
    imports: {
      "@storyboard/ui": { PageHeader: "header", SurfaceCard: "section" },
      "@/lib/api-server": {
        ApiHttpError,
        serverApiFetch: async (path, init) => {
          assert.equal(path, "/admin/jobs");
          assert.equal(init.cache, "no-store");
          if (result instanceof Error) throw result;
          return result;
        }
      }
    }
  });
  return JSON.stringify(await Page());
}

test("admin job history renders only the safe summary and fails closed on denied access", async () => {
  const markup = await render([{
    band: "Example Band", job: "approval.notify", attempts: 1, failedAt: null,
    payload: { token: "private-token" }, failedReason: "private-error"
  }]);
  assert.match(markup, /Example Band/);
  assert.match(markup, /approval.notify/);
  assert.doesNotMatch(markup, /private|token|payload/);
  for (const status of [401, 403]) {
    const denied = await render(new ApiHttpError(status));
    assert.match(denied, /Platform admin access required/);
    assert.doesNotMatch(denied, /private|Example Band|approval.notify/);
  }
  assert.match(await render([]), /No failed jobs/);
  assert.match(await render(new ApiHttpError(503)), /Could not load failed jobs/);
});
