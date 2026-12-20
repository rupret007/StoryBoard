import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadWebModule } from "./component-harness.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

class ApiHttpError extends Error {
  constructor(status) { super("private provider details"); this.status = status; }
}

async function render(result) {
  const { default: Page } = loadWebModule("../src/app/(app)/admin/bands/page.tsx", {
    imports: {
      "@storyboard/ui": { PageHeader: "header" },
      "@/lib/api-server": {
        ApiHttpError,
        serverApiFetch: async (path, init) => {
          assert.equal(path, "/admin/bands");
          assert.equal(init.cache, "no-store");
          if (result instanceof Error) throw result;
          return result;
        }
      },
      "./bands-admin-client": {
        BandsAdminClient: ({ initial }) => ({ type: "bands", initial })
      }
    }
  });
  return JSON.stringify(await Page());
}

test("admin band console renders operational metadata and fails closed on denied access", async () => {
  const markup = await render({
    bands: [{
      id: "band-1", slug: "example-band", name: "Example Band", plan: "pilot",
      usage: { aiCalls: 2, inputTokens: 1, outputTokens: 1 },
      failedJobsCount: 0,
      connectionHealth: { status: "healthy", connections: 1, unhealthy: 0 },
      aiDisabled: false, jobsPaused: false, integrationsPaused: false,
      killSwitchReason: null, killSwitchUpdatedAt: null,
      email: "secret@example.test", pitches: ["private pitch"]
    }]
  });
  assert.match(markup, /Example Band/);
  assert.doesNotMatch(markup, /secret@example\.test|private pitch/);
  for (const status of [401, 403]) {
    const denied = await render(new ApiHttpError(status));
    assert.match(denied, /Platform admin access required/);
    assert.doesNotMatch(denied, /private|Example Band/);
  }
});

test("admin band console source never asks for band content fields", () => {
  const page = readFileSync(join(root, "src/app/(app)/admin/bands/page.tsx"), "utf8");
  const client = readFileSync(join(root, "src/app/(app)/admin/bands/bands-admin-client.tsx"), "utf8");
  for (const source of [page, client]) {
    assert.doesNotMatch(source, /\b(email|pitches|venue contacts|songs)\b/i);
  }
});
