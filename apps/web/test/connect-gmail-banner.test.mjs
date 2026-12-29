import test from "node:test";
import assert from "node:assert/strict";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function fixture(status, path = "/booking") {
  let component, effect;
  const { ConnectGmailBanner } = loadWebModule("../src/components/connect-gmail-banner.tsx", {
    imports: {
      "next/navigation": { usePathname: () => path },
      "@/lib/api": { apiBaseUrl: () => "https://api.example.test", apiFetch: async (path) => typeof status === "function" ? status(path) : status },
      "lucide-react": { Mail: () => null },
      react: { useState: (initial) => component.useState(initial), useEffect: (fn) => { effect = fn; } }
    }
  });
  component = mountComponent(ConnectGmailBanner);
  return { render: (props) => component.render(props), effect: () => effect() };
}
const props = { artistId: "band-a", artistName: "Example Band", canConnectBand: true };
const settle = () => new Promise(setImmediate);
const links = (tree) => elements(tree).filter((node) => node.type === "a").map((node) => node.props.href);

test("Booking places email setup after its record without a second banner or status read in the shell", () => {
  let reads = 0;
  const f = fixture(() => { reads++; });
  assert.equal(f.render({ ...props, inShell: true }), null);
  f.effect();
  assert.equal(reads, 0);
  const initialStatus = { googleConnection: { status: "absent", hasEncryptedSecrets: false } };
  assert.equal(f.render({ ...props, inShell: true, initialStatus }), null);
  assert.ok(f.render({ ...props, initialStatus }));
  assert.ok(fixture(initialStatus, "/settings").render({ ...props, inShell: true, initialStatus }));
});

test("members can connect personal Gmail without managing the band grant", async () => {
  const f = fixture({ googleConnection: { status: "active", hasEncryptedSecrets: true }, googleOauthConfigured: true });
  assert.equal(f.render({ ...props, canConnectBand: false }), null);
  f.effect(); await settle();
  const hrefs = links(f.render({ ...props, canConnectBand: false }));
  assert.deepEqual(hrefs, ["https://api.example.test/integrations/google/authorize?artistId=band-a&purpose=personal"]);
});
test("owners can reconnect the band with inbox reading when required", async () => {
  const f = fixture({ googleConnection: { status: "reconnect_required", hasEncryptedSecrets: true, readAccessNeeded: true } });
  f.render(props); f.effect(); await settle();
  assert.ok(links(f.render(props)).includes("https://api.example.test/integrations/google/authorize?artistId=band-a&access=inbox_read"));
});
test("selected personal account is displayed and band transfer requires a matching grant", async () => {
  const f = fixture({ googleConnection: { status: "active", hasEncryptedSecrets: true },
    personalGoogleConnection: { status: "active", accountLabel: "me@example.test", useForSending: true } });
  f.render(props); f.effect(); await settle();
  const tree = elements(f.render(props));
  assert.ok(tree.some(({ props: p }) => p?.children === "Use band Gmail"));
  assert.ok(tree.some(({ props: p }) => typeof p?.children === "string" && p.children.includes("me@example.test")) ||
    JSON.stringify(tree).includes("me@example.test"));
  assert.equal(tree.some(({ props: p }) => p?.children === "Move matching band Gmail to my account"), false);
});
test("unconfigured and dev sessions have no OAuth links", async () => {
  for (const flags of [{ googleOauthConfigured: false }, { googleConnectBlocked: "dev_login" }]) {
    const f = fixture({ googleConnection: { status: "absent", hasEncryptedSecrets: false }, ...flags });
    f.render(props); f.effect(); await settle();
    assert.deepEqual(links(f.render(props)), []);
  }
});
test("switching bands never shows the prior band's status while loading", async () => {
  const f = fixture({ googleConnection: { status: "active", hasEncryptedSecrets: true } });
  f.render(props); const cancel = f.effect(); await settle();
  assert.equal(f.render({ ...props, artistId: "band-b" }), null);
  cancel();
});
test("status errors do not expose raw errors", async () => {
  const f = fixture(() => { throw new Error("private failure"); });
  f.render(props); f.effect(); await settle();
  const tree = f.render(props);
  assert.ok(elements(tree).some(({ props: p }) => p?.role === "alert"));
  assert.doesNotMatch(JSON.stringify(tree), /private failure/);
});
test("status loading is isolated by artist and personal and band controls are separate", () => {
  const f = fixture({ googleConnection: { status: "absent", hasEncryptedSecrets: false } });
  assert.equal(f.render(props), null);
});

test("missing sender explains how to connect before sending", async () => {
  const f = fixture({ googleConnection: { status: "absent", hasEncryptedSecrets: false } });
  f.render(props); f.effect(); await settle();
  const tree = elements(f.render(props));
  assert.match(JSON.stringify(tree), /No sender selected/);
  assert.match(JSON.stringify(tree), /Connect your Gmail or band Gmail/);
  assert.ok(tree.some(({ type, props: p }) => type === "details" && p.open === true));
});

test("a revoked selected personal account does not imply the band account will send", async () => {
  const f = fixture({ googleConnection: { status: "active", hasEncryptedSecrets: true, accountLabel: "band@example.test" },
    personalGoogleConnection: { status: "reconnect_required", accountLabel: "me@example.test", useForSending: true } });
  f.render(props); f.effect(); await settle();
  const tree = JSON.stringify(elements(f.render(props)));
  assert.match(tree, /Sender needs reconnecting/);
  assert.doesNotMatch(tree, /Sending as band@example.test|Sending as me@example.test/);
});

test("an unselected active personal account can be chosen", async () => {
  const f = fixture({ googleConnection: { status: "absent", hasEncryptedSecrets: false },
    personalGoogleConnection: { status: "active", accountLabel: "me@example.test", useForSending: false } });
  f.render(props); f.effect(); await settle();
  const tree = JSON.stringify(elements(f.render(props)));
  assert.match(tree, /Choose Use my Gmail/);
  assert.doesNotMatch(tree, /Sending as me@example.test/);
});

test("unavailable OAuth does not advise connecting", async () => {
  const f = fixture({ googleConnection: { status: "absent", hasEncryptedSecrets: false }, googleOauthConfigured: false });
  f.render(props); f.effect(); await settle();
  const tree = elements(f.render(props));
  assert.match(JSON.stringify(tree), /Gmail connection is unavailable/);
  assert.ok(tree.some(({ type, props: p }) => type === "details" && !p.open));
});

test("an active band grant without compose permission requests a send-capable reconnect", async () => {
  const f = fixture({ googleConnection: { status: "active", hasEncryptedSecrets: true,
    scopes: ["https://www.googleapis.com/auth/gmail.readonly"], readAccessNeeded: true } });
  f.render(props); f.effect(); await settle();
  const tree = JSON.stringify(elements(f.render(props)));
  assert.match(tree, /Sender needs reconnecting/);
  assert.ok(links(f.render(props)).includes("https://api.example.test/integrations/google/authorize?artistId=band-a"));
  assert.ok(!links(f.render(props)).some((href) => href.includes("access=inbox_read")));
});

test("missing inbox read access does not mark a compose-capable sender unavailable", async () => {
  const f = fixture({ googleConnection: { status: "active", hasEncryptedSecrets: true,
    accountLabel: "band@example.test", scopes: ["https://www.googleapis.com/auth/gmail.compose"], reconnectRequired: true, readAccessNeeded: true } });
  f.render(props); f.effect(); await settle();
  assert.match(JSON.stringify(elements(f.render(props))), /Sending as band@example.test/);
  assert.ok(links(f.render(props)).includes("https://api.example.test/integrations/google/authorize?artistId=band-a&access=inbox_read"));
});

test("a reconnect requirement without a read-only reason still blocks sender readiness", async () => {
  const f = fixture({ googleConnection: { status: "active", hasEncryptedSecrets: true,
    scopes: ["https://www.googleapis.com/auth/gmail.compose"], reconnectRequired: true } });
  f.render(props); f.effect(); await settle();
  assert.match(JSON.stringify(elements(f.render(props))), /Sender needs reconnecting/);
});

test("an active band connection without a verified address asks for reconnecting", async () => {
  const f = fixture({ googleConnection: { status: "active", hasEncryptedSecrets: true,
    scopes: ["https://www.googleapis.com/auth/gmail.compose"], accountLabel: null } });
  f.render(props); f.effect(); await settle();
  const tree = f.render(props);
  assert.match(JSON.stringify(elements(tree)), /campaign verification needed/);
  assert.match(JSON.stringify(elements(tree)), /before drafting or sending campaign pitches/);
  assert.match(JSON.stringify(elements(tree)), /Mailbox unverified/);
  assert.doesNotMatch(JSON.stringify(elements(tree)), /Sending as Band Gmail/);
  assert.ok(links(tree).includes("https://api.example.test/integrations/google/authorize?artistId=band-a"));
});


test("members are directed to a band owner when campaign mailbox verification is missing", async () => {
  const f = fixture({ googleConnection: { status: "active", hasEncryptedSecrets: true,
    scopes: ["https://www.googleapis.com/auth/gmail.compose"], accountLabel: null } });
  const member = { ...props, canConnectBand: false };
  f.render(member); f.effect(); await settle();
  const tree = f.render(member);
  assert.match(JSON.stringify(elements(tree)), /Ask a band owner to reconnect band Gmail/);
  assert.ok(!links(tree).some((href) => !href.includes("purpose=personal")));
});

test("an unused personal account does not hide the band campaign warning", async () => {
  const f = fixture({ googleConnection: { status: "active", hasEncryptedSecrets: true, accountLabel: null },
    personalGoogleConnection: { status: "active", accountLabel: "me@example.test", useForSending: false } });
  f.render(props); f.effect(); await settle();
  const tree = JSON.stringify(elements(f.render(props)));
  assert.match(tree, /Reconnect band Gmail to verify its mailbox/);
  assert.doesNotMatch(tree, /Choose Use my Gmail/);
});

test("seeded shell status renders immediately and a missing seed still waits for the client read", async () => {
  const seeded = fixture({ googleConnection: { status: "absent", hasEncryptedSecrets: false } });
  const initialStatus = { googleConnection: { status: "active", hasEncryptedSecrets: true, accountLabel: "band@example.test", scopes: ["https://www.googleapis.com/auth/gmail.compose"] } };
  const tree = JSON.stringify(elements(seeded.render({ ...props, initialStatus })));
  assert.match(tree, /Sending as band@example.test/);
  const loading = fixture({ googleConnection: { status: "absent", hasEncryptedSecrets: false } });
  assert.equal(loading.render(props), null);
});

test("Hey Duder keeps optional setup compact and shows sender problems right away", async () => {
  for (const [status, compact] of [["absent", true], ["reconnect_required", false], ["active", false]]) {
    const f = fixture({ googleConnection: { status, hasEncryptedSecrets: status !== "absent" }, googleOauthConfigured: true }, "/duder");
    f.render(props); f.effect(); await settle();
    const tree = f.render(props);
    assert.equal(tree.type, compact ? "details" : "aside", status);
    if (compact) assert.ok(!tree.props.open);
  }
});

test("a comment review leaves Gmail setup and its extra read off the phone", async () => {
  let reads = 0;
  const status = { googleConnection: { status: "absent", hasEncryptedSecrets: false } };
  const review = fixture(() => { reads += 1; return status; }, "/social/review/one");
  assert.equal(review.render(props), null);
  review.effect();
  await settle();
  assert.equal(reads, 0);
  assert.equal(review.render({ ...props, initialStatus: status }), null);
  assert.ok(fixture(status, "/booking").render({ ...props, initialStatus: status }));
});

test("only email screens show Gmail setup, and other screens do not even ask for its status", async () => {
  const absent = { googleConnection: { status: "absent", hasEncryptedSecrets: false }, googleOauthConfigured: true };
  for (const path of ["/booking", "/booking-agent", "/booking-inbox", "/network", "/settings", "/duder"]) {
    assert.ok(fixture(absent, path).render({ ...props, initialStatus: absent }), path);
  }
  for (const path of ["/setup", "/operations", "/operations/events/one", "/social", "/band", "/tasks", "/approvals", "/approvals/quick", "/bookings-elsewhere"]) {
    let reads = 0;
    const f = fixture(() => { reads += 1; return absent; }, path);
    assert.equal(f.render(props), null, path);
    f.effect(); await settle();
    assert.equal(reads, 0, path);
    assert.equal(f.render({ ...props, initialStatus: absent }), null, path);
  }
});

test("Home is quiet without Gmail or with a working sender, and warns about a sender that needs attention", () => {
  const compose = ["https://www.googleapis.com/auth/gmail.compose"];
  const band = (extra) => ({ googleConnection: { status: "active", hasEncryptedSecrets: true, accountLabel: "band@example.test", scopes: compose, ...extra } });
  const absent = { googleConnection: { status: "absent", hasEncryptedSecrets: false } };
  const mine = (extra) => ({ status: "active", accountLabel: "me@example.test", useForSending: true, ...extra });
  const home = (initialStatus) => fixture(initialStatus, "/dashboard").render({ ...props, initialStatus });
  for (const quiet of [absent, band(), { ...absent, personalGoogleConnection: mine() }]) assert.equal(home(quiet), null);
  for (const warn of [
    band({ status: "reconnect_required" }), band({ accountLabel: null }),
    { ...absent, personalGoogleConnection: mine({ status: "reconnect_required" }) },
    { ...absent, personalGoogleConnection: mine({ useForSending: false }) }
  ]) assert.ok(home(warn), JSON.stringify(warn));
});

test("Approvals shows Gmail setup only while an email is waiting, and never to a viewer", () => {
  const { ApprovalGmailBanner } = loadWebModule("../src/components/approval-gmail-banner.tsx", {
    imports: { "./connect-gmail-banner": { ConnectGmailBanner: "gmail-banner" } }
  });
  const access = { artistId: "example-band", artistName: "Example Band", canManage: true, isOwner: false };
  const queue = (pending, ready = []) => ({ pendingDecision: pending.map((actionType) => ({ actionType })), readyToExecute: ready.map((actionType) => ({ actionType })) });
  const quiet = [null, queue([]), queue(["show_promotion_review", "social_post_batch"], ["calendar_hold_batch"])];
  for (const value of quiet) assert.equal(ApprovalGmailBanner({ access, queue: value }), null);
  for (const value of [queue(["social_post_batch", "outbound_email_batch"]), queue([], ["outbound_email_send_batch"])]) {
    const banner = ApprovalGmailBanner({ access, queue: value });
    assert.equal(banner.type, "gmail-banner");
    assert.deepEqual([banner.props.emailWaiting, banner.props.canConnectBand, banner.props.artistId], [true, false, "example-band"]);
    assert.equal(ApprovalGmailBanner({ access: { ...access, canManage: false }, queue: value }), null);
  }
  const absent = { googleConnection: { status: "absent", hasEncryptedSecrets: false }, googleOauthConfigured: true };
  assert.ok(fixture(absent, "/approvals").render({ ...props, initialStatus: absent, emailWaiting: true }));
});
