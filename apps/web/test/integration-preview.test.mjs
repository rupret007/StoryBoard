import test from "node:test";
import assert from "node:assert/strict";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function text(nodes) {
  return nodes.flatMap((node) => [node.props?.children].flat()).filter((child) => typeof child === "string").join(" ");
}

const workspace = {
  artist: { id: "band-a", name: "North Wind" },
  voiceLabel: "Band",
  adapterMode: "mock",
  connect: { meta: false, youtube_publish: true, tiktok: false },
  accounts: [],
  connections: [],
  events: [],
  posts: []
};

test("unconfigured social connect controls are preview badges and stay disabled", () => {
  let component;
  const { SocialClient } = loadWebModule("../src/app/(app)/social/social-client.tsx", {
    imports: {
      react: {
        useState: (initial) => component.useState(initial),
        useEffect: () => {},
        useRef: (initial) => ({ current: initial })
      },
      "@/lib/api": {
        scopedApiFetch: () => async () => { throw new Error("unused"); },
        publicApiBaseUrl: () => "https://api.example.test"
      },
      "lucide-react": { Link2: () => null, Megaphone: () => null, ShieldCheck: () => null, Upload: () => null },
      "@storyboard/ui": { Badge: "span", EmptyState: "p", SurfaceCard: "section" }
    }
  });
  component = mountComponent(SocialClient);
  const tree = elements(component.render({
    artistId: "band-a",
    canManage: true,
    isOwner: true,
    initial: workspace
  }));
  assert.match(text(tree), /Connect accounts/);
  assert.match(text(tree), /Credentials are not configured on this server yet/);
  const previews = tree.filter((node) => node.props?.children === "Preview");
  assert.equal(previews.length, 1);
  const disabled = tree.filter((node) => node.type === "button" && node.props?.children === "Connect" && node.props.disabled);
  assert.equal(disabled.length, 1);
  assert.ok(disabled.every((node) => /min-h-11/.test(node.props.className) && node.props.href === undefined));
  const live = tree.find((node) => node.type === "a" && node.props?.children === "Connect");
  assert.match(live.props.href, /\/social\/connect\/youtube_publish\/start\?artistId=band-a$/);
  assert.equal(tree.some((node) => String(node.props?.href ?? "").startsWith("javascript:")), false);
});

test("unconfigured booking-agent mailbox connect is a disabled preview", () => {
  let component;
  const { AgentControls } = loadWebModule("../src/app/(app)/booking-agent/console-client.tsx", {
    imports: {
      react: { useState: (initial) => component.useState(initial), useRef: (initial) => ({ current: initial }) },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/api": { scopedApiFetch: () => async () => { throw new Error("unused"); } },
      "@storyboard/ui": { SurfaceCard: "section" }
    }
  });
  component = mountComponent(AgentControls);
  const status = {
    settings: { enabled: false, killSwitchEngaged: true, autonomyLevel: "draft_only", timeZone: "UTC", dailySendCap: 5 },
    realSendingEnabled: false,
    schedulerEnabled: false,
    openEscalations: 0,
    dueFollowUps: 0,
    today: { pitched: 0, drafted: 0, approval_requested: 0, sent: 0, blocked: 0 }
  };
  const props = { artistId: "band-a", isOwner: true, canManage: true, overview: true, status };
  const hidden = elements(component.render(props));
  assert.equal(hidden.some((node) => node.props?.children === "Preview"), false);
  assert.doesNotMatch(text(hidden), /Credentials are not configured on this server yet/);

  const shown = elements(component.render({ ...props, status: { ...status, mailboxOauthConfigured: false } }));
  const preview = shown.find((node) => node.props?.children === "Preview");
  assert.equal(preview.type, "span");
  const button = shown.find((node) => node.type === "button" && node.props?.children === "Connect Gmail");
  assert.equal(button.props.disabled, true);
  assert.match(button.props.className, /min-h-11/);
  assert.equal(button.props.href, undefined);
  assert.match(text(shown), /Credentials are not configured on this server yet/);
  assert.equal(shown.some((node) => node.type === "a" && /authorize/.test(String(node.props?.href ?? ""))), false);
});

test("the gmail strip and banner disable connect when oauth is not configured", async () => {
  let strip;
  let stripEffect;
  const stripModule = loadWebModule("../src/components/integration-status-strip.tsx", {
    imports: {
      react: { useState: (initial) => strip.useState(initial), useEffect: (effect) => { stripEffect = effect; } },
      "@/lib/api": {
        apiBaseUrl: () => "https://api.example.test",
        apiFetch: async () => ({
          providers: { gmail: "mock" },
          googleOauthConfigured: false,
          googleConnection: { status: "absent", hasEncryptedSecrets: false }
        })
      },
      "lucide-react": { Link2: () => null, Loader2: () => null }
    }
  });
  strip = mountComponent(stripModule.IntegrationStatusStrip);
  const props = { artistId: "band-a", canConnectGoogle: true };
  strip.render(props);
  stripEffect();
  await new Promise(setImmediate);
  const stripTree = elements(strip.render(props));
  assert.equal(stripTree.some((node) => node.type === "a"), false);
  const stripButton = stripTree.find((node) => node.type === "button" && node.props?.children === "Connect Gmail");
  assert.equal(stripButton.props.disabled, true);
  assert.match(stripButton.props.className, /min-h-11/);
  assert.match(text(stripTree), /Preview/);
  assert.match(text(stripTree), /Credentials are not configured on this server yet/);

  // An email screen: other screens do not show Gmail setup.
  let banner;
  let bannerEffect;
  const bannerModule = loadWebModule("../src/components/connect-gmail-banner.tsx", {
    imports: {
      "next/navigation": { usePathname: () => "/booking" },
      react: { useState: (initial) => banner.useState(initial), useEffect: (effect) => { bannerEffect = effect; } },
      "@/lib/api": {
        apiBaseUrl: () => "https://api.example.test",
        apiFetch: async () => ({
          googleOauthConfigured: false,
          googleConnection: { status: "absent", hasEncryptedSecrets: false }
        })
      },
      "lucide-react": { Mail: () => null }
    }
  });
  banner = mountComponent(bannerModule.ConnectGmailBanner);
  const bannerProps = { artistId: "band-a", artistName: "North Wind" };
  assert.equal(banner.render(bannerProps), null);
  bannerEffect();
  await new Promise(setImmediate);
  const bannerTree = elements(banner.render(bannerProps));
  assert.equal(bannerTree.some((node) => node.type === "a"), false);
  assert.match(text(bannerTree), /Google connections are unavailable in this session/);
  assert.equal(bannerTree.some((node) => node.type === "button" && /Connect.*Gmail/.test(String(node.props?.children))), false);
});

test("the integration strip distinguishes compose and inbox permissions", async () => {
  const compose = "https://www.googleapis.com/auth/gmail.compose";
  for (const [connection, expectedText, expectedSuffix] of [
    [{ status: "active", hasEncryptedSecrets: true, scopes: [], reconnectRequired: true, readAccessNeeded: true }, "Band Gmail permission needed", ""],
    [{ status: "active", hasEncryptedSecrets: true, scopes: [compose], reconnectRequired: true, readAccessNeeded: true }, "Gmail inbox permission needed", "&access=inbox_read"],
    [{ status: "reconnect_required", hasEncryptedSecrets: true, scopes: [compose], readAccessNeeded: true }, "Google connection expired", "&access=inbox_read"],
    [{ status: "active", hasEncryptedSecrets: true, scopes: [compose], reconnectRequired: true }, "Google connection expired", ""]
  ]) {
    let component, effect;
    const { IntegrationStatusStrip } = loadWebModule("../src/components/integration-status-strip.tsx", {
      imports: {
        react: { useState: (initial) => component.useState(initial), useEffect: (fn) => { effect = fn; } },
        "@/lib/api": { apiBaseUrl: () => "https://api.example.test", apiFetch: async () => ({
          providers: {}, googleConnection: connection
        }) },
        "lucide-react": { Link2: () => null, Loader2: () => null }
      }
    });
    component = mountComponent(IntegrationStatusStrip);
    const props = { artistId: "band-a", canConnectGoogle: true };
    component.render(props); effect(); await new Promise(setImmediate);
    const tree = elements(component.render(props));
    assert.match(text(tree), new RegExp(expectedText));
    assert.equal(tree.find((node) => node.type === "a").props.href,
      "https://api.example.test/integrations/google/authorize?artistId=band-a" + expectedSuffix);
    const memberTree = elements(component.render({ ...props, canConnectGoogle: false }));
    assert.equal(memberTree.some((node) => node.type === "a"), false);
    assert.match(text(memberTree), /Ask a band owner/);
  }
});
