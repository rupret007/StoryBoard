import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(root, "src", file), "utf8");

test("connect gmail banner links to the per-band authorize route and hides once connected", () => {
  const banner = read("components/connect-gmail-banner.tsx");
  assert.match(banner, /\/integrations\/google\/authorize\?artistId=\$\{encodeURIComponent\(artistId\)\}/);
  assert.match(banner, /if \(state === null \|\| state === "connected"\) return null;/);
  assert.match(banner, /min-h-11/, "tap target must be at least 44px on phones");
});

test("app layout shows the connect gmail banner to owners only, above page content", () => {
  const layout = read("app/(app)/layout.tsx");
  assert.match(layout, /\{showTeamLink \? <ConnectGmailBanner artistId=\{activeArtistId\}/);
  assert.ok(layout.indexOf("<ConnectGmailBanner") < layout.indexOf("{children}"));
});

test("an expired or revoked Google grant shows a Reconnect prompt", () => {
  const banner = read("components/connect-gmail-banner.tsx");
  assert.match(banner, /conn\.reconnectRequired \|\| conn\.status === "reconnect_required"\) return "reconnect"/);
  assert.match(banner, /Reconnect Gmail for \{artistName\}/);
  assert.match(banner, /Reconnect to send pitches again. Allow Gmail read access if you use reply checks/);
  assert.match(banner, /\{reconnect \? "Reconnect Gmail" : "Connect Gmail"\}/);
});

test("a failed Gmail status check tells the owner to refresh and never shows a raw error", async () => {
  let component;
  let check;
  const { ConnectGmailBanner } = loadWebModule("../src/components/connect-gmail-banner.tsx", {
    imports: {
      "@/lib/api": { apiFetch: async () => { throw new Error("503 STATUS_LOOKUP_FAILED"); } },
      "lucide-react": { Mail: () => null },
      react: { useState: (initial) => component.useState(initial), useEffect: (effect) => { check = effect; } }
    }
  });
  component = mountComponent(ConnectGmailBanner);
  const props = { artistId: "band-a", artistName: "Example Band" };
  assert.equal(component.render(props), null);
  check();
  await new Promise(setImmediate);
  const tree = component.render(props);
  const alerts = elements(tree).filter(({ props: nodeProps }) => nodeProps?.role === "alert");
  assert.equal(alerts.length, 1);
  const copy = alerts[0].props.children;
  assert.match(copy, /couldn’t check Gmail.*Refresh/);
  assert.doesNotMatch(copy, /503|STATUS_LOOKUP_FAILED/);
  assert.deepEqual(bookingCopyLintViolations(copy), []);
  assert.equal(elements(tree).some(({ type }) => type === "a"), false);
});

test("the footer directs owners to reconnect and gives members a next step without a connect link", async () => {
  let component;
  let check;
  const { IntegrationStatusStrip } = loadWebModule("../src/components/integration-status-strip.tsx", {
    imports: {
      "@/lib/api": {
        apiBaseUrl: () => "https://api.example.test",
        apiFetch: async () => ({
          providers: { gmail: "mock", calendar: "mock", drive: "mock" },
          googleConnection: { status: "reconnect_required", hasEncryptedSecrets: true, scopes: [] }
        })
      },
      "lucide-react": { Link2: () => null, Loader2: () => null },
      react: { useState: (initial) => component.useState(initial), useEffect: (effect) => { check = effect; } }
    }
  });
  component = mountComponent(IntegrationStatusStrip);
  const props = { artistId: "example-band", canConnectGoogle: true };
  component.render(props);
  check();
  await new Promise(setImmediate);
  const owner = elements(component.render(props)).find(({ type }) => type === "a");
  assert.equal(owner.props.children, "Reconnect Gmail");
  assert.match(owner.props.href, /\/authorize\?artistId=example-band$/);
  const member = elements(component.render({ ...props, canConnectGoogle: false }));
  assert.equal(member.some(({ type }) => type === "a"), false);
  const copy = member.flatMap(({ props: nodeProps }) => [nodeProps?.children].flat().filter((child) => typeof child === "string")).join(" ");
  assert.match(copy, /Ask a band owner to reconnect Gmail/);
  assert.doesNotMatch(copy, /reconnect_required|gmail:/);
  assert.deepEqual(bookingCopyLintViolations(copy), []);
});

for (const [name, modulePath] of [
  ["ConnectGmailBanner", "connect-gmail-banner"],
  ["IntegrationStatusStrip", "integration-status-strip"]
]) {
  test(`${name} hides the previous band's connection status while the new band's status loads`, async () => {
    let component;
    let check;
    const modules = loadWebModule(`../src/components/${modulePath}.tsx`, {
      imports: {
        "@/lib/api": {
          apiBaseUrl: () => "https://api.example.test",
          apiFetch: async (path) => ({
            providers: { gmail: "real" },
            googleConnection: {
              status: path.endsWith("band-a") ? "reconnect_required" : "active",
              hasEncryptedSecrets: true
            }
          })
        },
        "lucide-react": { Link2: () => null, Loader2: () => null, Mail: () => null },
        react: { useState: (initial) => component.useState(initial), useEffect: (effect) => { check = effect; } }
      }
    });
    const reconnectLinks = (tree) => elements(tree).filter(({ type, props }) => type === "a" && props.children === "Reconnect Gmail");
    component = mountComponent(modules[name]);
    const firstBand = { artistId: "band-a", artistName: "Example Band A", canConnectGoogle: true };
    const secondBand = { artistId: "band-b", artistName: "Example Band B", canConnectGoogle: true };
    component.render(firstBand);
    const cancel = check();
    await new Promise(setImmediate);
    assert.equal(reconnectLinks(component.render(firstBand)).length, 1);

    const switching = component.render(secondBand);
    assert.equal(reconnectLinks(switching).length, 0);
    cancel();
    check();
    await new Promise(setImmediate);
    const switched = component.render(secondBand);
    if (name === "ConnectGmailBanner") assert.equal(switched, null);
    else assert.ok(elements(switched).some(({ props }) => props.children === "Google account connected"));
  });
}

test("the connect result notice shows once after Google returns, then clears the query", () => {
  const notice = read("components/google-connect-notice.tsx");
  assert.match(notice, /googleConnectNotice\(\{\s*connected: url\.searchParams\.get\("googleConnected"\),\s*error: url\.searchParams\.get\("googleError"\),\s*inboxReading: url\.searchParams\.get\("inboxReading"\)\s*\}\)/);
  assert.match(notice, /url\.searchParams\.delete\("googleConnected"\);\s*url\.searchParams\.delete\("googleError"\);\s*url\.searchParams\.delete\("inboxReading"\);\s*window\.history\.replaceState/);
  assert.match(notice, /role=\{success \? "status" : "alert"\}/);
  assert.match(notice, /min-h-11 min-w-11/, "dismiss is a 44px tap target");
  const layout = read("app/(app)/layout.tsx");
  assert.ok(layout.indexOf("<GoogleConnectNoticeBanner />") < layout.indexOf("<ConnectGmailBanner"), "result shows above the connect prompt");
});

function renderAfterStatus(path, exportName, status, props) {
  let component;
  let check;
  const module = loadWebModule(path, {
    imports: {
      "@/lib/api": { apiBaseUrl: () => "https://api.example.test", apiFetch: async () => status },
      "lucide-react": { Mail: () => null, Link2: () => null, Loader2: () => null },
      react: { useState: (initial) => component.useState(initial), useEffect: (effect) => { check = effect; } }
    }
  });
  component = mountComponent(module[exportName]);
  component.render(props);
  check();
  return new Promise(setImmediate).then(() => component.render(props));
}

const surfaces = [
  ["../src/components/connect-gmail-banner.tsx", "ConnectGmailBanner", { artistId: "example-band", artistName: "Example Band" }],
  ["../src/components/integration-status-strip.tsx", "IntegrationStatusStrip", { artistId: "example-band", canConnectGoogle: true }]
];

for (const [path, name, props] of surfaces) {
  test(`${name} shows the Preview badge and no connect link for a Dev login session`, async () => {
    const tree = await renderAfterStatus(path, name, {
      providers: { gmail: "mock", calendar: "mock", drive: "mock" },
      googleConnection: { status: "absent", hasEncryptedSecrets: false, scopes: [] },
      googleOauthConfigured: true,
      googleConnectBlocked: "dev_login"
    }, props);
    const nodes = elements(tree);
    assert.equal(nodes.some(({ type }) => type === "a"), false, "no Google connect link");
    assert.ok(nodes.some(({ props: p }) => p?.children === "Preview"));
    const button = nodes.find(({ type }) => type === "button");
    assert.equal(button.props.disabled, true);
    assert.match(button.props.className, /min-h-11/);
    assert.ok(nodes.some(({ props: p }) => typeof p?.children === "string" && /Dev login is a shared preview.*Sign in with Google/.test(p.children)));
  });

  test(`${name} asks for Gmail read again when reconnecting a mailbox that needs it`, async () => {
    const tree = await renderAfterStatus(path, name, {
      providers: { gmail: "mock", calendar: "mock", drive: "mock" },
      googleConnection: { status: "reconnect_required", hasEncryptedSecrets: true, scopes: [], reconnectRequired: true, readAccessNeeded: true },
      googleOauthConfigured: true,
      googleConnectBlocked: null
    }, props);
    const link = elements(tree).find(({ type }) => type === "a");
    assert.equal(link.props.href, "https://api.example.test/integrations/google/authorize?artistId=example-band&access=inbox_read");
  });
}
