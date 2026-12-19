import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const base = "../src/app/(app)/activity/";
const ui = { EmptyState: () => null, PageHeader: () => null, SurfaceCard: "div" };
const imports = { "@storyboard/ui": ui, "@/lib/api": { publicApiBaseUrl: () => "https://example.com" } };

async function renderActivity(role) {
  const reads = [];
  const { default: Page } = loadWebModule(base + "page.tsx", { imports: {
    ...imports,
    "./timeline": loadWebModule(base + "timeline.tsx", { imports }),
    "./audit-export": loadWebModule(base + "audit-export.tsx", { imports }),
    "@/lib/api-server": {
      serverBandAccess: async () => {
        if (role === "unavailable") throw new Error("Unavailable");
        return { artistId: "test-band", isOwner: role === "owner" };
      },
      serverApiFetch: async (path, { artistId }) => { reads.push([path, artistId]); return []; }
    }
  } });
  return { html: renderToStaticMarkup(await Page()), reads };
}

test("Activity shows the export form and masking copy only for the verified band's owner", async () => {
  const owner = await renderActivity("owner");
  assert.match(owner.html, /Export activity/);
  assert.match(owner.html, /Emails and phone numbers are masked\. Only this band&#x27;s events are included\./);
  assert.match(owner.html, /<option value="csv" selected="">CSV<\/option><option value="json">JSON<\/option>/);
  assert.match(owner.html, /From date \(UTC\)<input type="date"[^>]*name="from"/);
  assert.match(owner.html, /To date \(UTC\)<input type="date"[^>]*name="to"/);
  assert.deepEqual(owner.reads, [["/audit-events?take=80", "test-band"]]);
  for (const role of ["member", "viewer", "unavailable"]) {
    const { html, reads } = await renderActivity(role);
    assert.doesNotMatch(html, /Export activity|Emails and phone numbers are masked/);
    assert.deepEqual(reads, role === "unavailable" ? [] : owner.reads);
  }
});

test("download uses the displayed band, selected format and dates and reports truncation", async () => {
  let harness;
  const link = { click: () => assert.equal(link.href, "blob:example") };
  const response = new Blob(['{"events":[],"truncated":true}']);
  const revoked = [];
  const { AuditExport } = loadWebModule(base + "audit-export.tsx", {
    imports: { ...imports, react: { useState: (...args) => harness.useState(...args) } },
    globals: {
      FormData: class { constructor(fields) { this.fields = fields; } get(key) { return this.fields[key]; } },
      URLSearchParams, URL: { createObjectURL: (data) => {
        assert.equal(data, response);
        return "blob:example";
      }, revokeObjectURL: (url) => revoked.push(url) },
      document: { createElement: () => link },
      setTimeout: (fn) => fn(),
      fetch: async (url, options) => {
        assert.equal(url, "https://example.com/audit-events/export?format=json&from=2030-06-01&to=2030-06-02");
        assert.equal(options.headers["x-artist-id"], "test-band");
        assert.equal(options.credentials, "include");
        return { ok: true, blob: async () => response, headers: new Headers({ "x-audit-truncated": "true" }) };
      }
    }
  });
  harness = mountComponent(AuditExport);
  const props = { artistId: "test-band" };
  const form = elements(harness.render(props)).find(({ type }) => type === "form");
  await form.props.onSubmit({ preventDefault() {}, currentTarget: { format: "json", from: "2030-06-01", to: "2030-06-02" } });
  assert.equal(link.download, "audit-log.json");
  assert.deepEqual(revoked, ["blob:example"]);
  assert.match(renderToStaticMarkup(harness.render(props)), /newest 10,000 events/);
});
