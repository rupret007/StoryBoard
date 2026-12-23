import assert from "node:assert/strict";
import test from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const initial = {
  hasSentPitch: true, syncEnabled: false, deploymentEnabled: true, scopeReady: true, reconnectRequired: false
};
const button = (tree) => elements(tree).find(({ type }) => type === "button");
const text = (node) => {
  if (Array.isArray(node)) return node.map(text).join(" ");
  if (typeof node === "string") return node;
  return node?.props ? text(node.props.children) : "";
};
const settle = () => new Promise(setImmediate);

function loadComponent(requests, respond = async () => ({ ...initial, syncEnabled: true })) {
  let component;
  const { ReplyCheckOptIn } = loadWebModule("../src/app/(app)/approvals/reply-check-opt-in.tsx", {
    imports: {
      "@/lib/api": {
        publicApiBaseUrl: () => "https://api.example.test",
        scopedApiFetch: (artistId) => async (path, options) => {
          requests.push({ artistId, path, ...options });
          return respond();
        }
      },
      react: { useState: (value) => component.useState(value) }
    }
  });
  component = mountComponent(ReplyCheckOptIn);
  return (settings = initial) => component.render({ artistId: "test-band", settings });
}

async function renderPage(route, access, settings, searchParams = {}) {
  const reads = [];
  const ReplyCheckOptIn = () => null;
  const api = {
    serverBandAccess: async () => access,
    serverApiFetch: async (path, options) => {
      reads.push([path, options.artistId, options.cache]);
      if (path === "/approvals/work-queue") return {};
      if (settings instanceof Error) throw settings;
      return settings;
    }
  };
  const replyChecks = loadWebModule("../src/app/(app)/approvals/approval-reply-checks.tsx", {
    imports: {
      "@/lib/api-server": api,
      "./reply-check-opt-in": { ReplyCheckOptIn }
    }
  });
  const Queue = () => null;
  const { default: Page } = loadWebModule(`../src/app/(app)/approvals/${route}`, {
    imports: {
      "@/lib/api-server": api,
      "@storyboard/ui": { PageHeader: "header" },
      "next/link": { default: "a" },
      "./approvals-client": { ApprovalsClient: Queue, ViewerAccessNote: () => null },
      "../approvals-client": { ApprovalsClient: Queue, ViewerAccessNote: () => null },
      "./quick-queue": { QuickQueue: Queue },
      "./approval-reply-checks": replyChecks,
      "../approval-reply-checks": replyChecks
    }
  });
  const tree = await Page({ searchParams: Promise.resolve(searchParams) });
  if (tree.props.role === "alert") return { reads, alert: text(tree) };
  const slot = elements(tree).find(({ type }) => type === Queue).props.replyChecks;
  const prompt = slot ? await slot.type(slot.props) : null;
  return { reads, prompt, optIn: prompt?.type === ReplyCheckOptIn ? prompt : null };
}

test("both approval routes share one owner prompt once this band's first pitch is sent", async () => {
  const owner = { artistId: "test-band", isOwner: true };
  const queueRead = ["/approvals/work-queue", "test-band", "no-store"];
  for (const route of ["page.tsx", "quick/page.tsx"]) {
    const before = await renderPage(route, owner, { ...initial, hasSentPitch: false });
    assert.equal(before.prompt, null);
    const after = await renderPage(route, owner, initial);
    assert.deepEqual(after.reads, [
      queueRead, ["/booking-replies/settings?includeSendStatus=1", "test-band", "no-store"]
    ]);
    assert.equal(after.optIn.props.artistId, "test-band");
    assert.equal((await renderPage(route, owner, { ...initial, syncEnabled: true })).prompt, null);
    const member = await renderPage(route, { artistId: "test-band", isOwner: false }, initial);
    assert.deepEqual(member.reads, [queueRead]);
    assert.equal(member.prompt, null);
    const failed = await renderPage(route, owner, new Error("Settings unavailable"));
    assert.equal(failed.prompt.props.role, "alert");
    assert.match(text(failed.prompt), /Reply settings could not load/);
  }
});

test("a reminder link checks the original band before reading the queue or the owner prompt", async () => {
  const owner = { artistId: "test-band", isOwner: true };
  const matched = await renderPage("page.tsx", owner, initial, { reviewBand: owner.artistId });
  assert.equal(matched.optIn.props.artistId, owner.artistId);
  assert.deepEqual(matched.reads, [
    ["/approvals/work-queue", owner.artistId, "no-store"],
    ["/booking-replies/settings?includeSendStatus=1", owner.artistId, "no-store"]
  ]);
  for (const reviewBand of ["other-band", "", [owner.artistId, "other-band"]]) {
    const refused = await renderPage("page.tsx", owner, initial, { reviewBand });
    assert.match(refused.alert, /Choose the original band/);
    assert.deepEqual(refused.reads, []);
  }
  const unavailable = await renderPage("page.tsx", null, initial, { reviewBand: owner.artistId });
  assert.match(unavailable.alert, /Choose the original band/);
  assert.deepEqual(unavailable.reads, []);
});

test("turning on reply checks names the threads it reads and changes only this band's reply setting", async () => {
  const requests = [];
  const render = loadComponent(requests);
  const tree = render();
  assert.equal(text(button(tree)), "Turn on reply checks");
  assert.match(text(tree), /Gmail threads BandDuder started for this band's pitches/);
  assert.deepEqual(requests, []);
  assert.deepEqual(bookingCopyLintViolations(text(tree)), []);
  button(tree).props.onClick();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [{
    artistId: "test-band", path: "/booking-replies/settings", method: "PATCH", json: { syncEnabled: true }
  }]);
  assert.match(text(render()), /Reply checks are on for this band/);
  assert.equal(button(render()), undefined);
});

test("the owner gets a clear next step when Gmail needs read access or replies are unavailable", () => {
  const requests = [];
  const render = loadComponent(requests);
  const stale = render({ ...initial, scopeReady: false, reconnectRequired: true });
  assert.equal(button(stale), undefined);
  const link = elements(stale).find(({ type }) => type === "a");
  assert.match(text(link), /Reconnect Gmail/);
  assert.equal(link.props.href, "https://api.example.test/integrations/google/authorize?artistId=test-band&access=inbox_read");
  const disabled = render({ ...initial, deploymentEnabled: false });
  assert.equal(button(disabled), undefined);
  assert.match(text(disabled), /Check Gmail for replies for now/);
  assert.deepEqual(requests, []);
});

test("an unconfirmed settings write tells the owner to check before trying again", async () => {
  let attempts = 0;
  const requests = [];
  const render = loadComponent(requests, async () => {
    if (++attempts === 1) throw new Error("Temporary failure");
    return { ...initial, syncEnabled: true };
  });
  button(render()).props.onClick();
  await settle();
  const after = render();
  assert.match(text(after), /couldn’t confirm whether reply checks turned on.*Refresh Approvals/);
  button(after).props.onClick();
  await settle();
  assert.equal(requests.length, 2);
  assert.match(text(render()), /Reply checks are on for this band/);
});

test("Gmail read permission lost after loading gives the owner a reconnect action", async () => {
  const requests = [];
  const render = loadComponent(requests, async () => {
    throw Object.assign(new Error("400 GMAIL_SCOPE_MISSING"), { status: 400 });
  });
  button(render()).props.onClick();
  await settle();
  const tree = render();
  const link = elements(tree).find(({ type }) => type === "a");
  assert.equal(text(link), "Reconnect Gmail");
  assert.match(link.props.href, /authorize\?artistId=test-band&access=inbox_read$/);
  assert.equal(button(tree), undefined);
  const copy = text(tree);
  assert.match(copy, /Give BandDuder permission to read Gmail, then return to Approvals/);
  assert.doesNotMatch(copy, /400|GMAIL_SCOPE_MISSING/);
  assert.deepEqual(bookingCopyLintViolations(copy), []);
  assert.equal(requests.length, 1);
});

test("a rejected reply-settings write tells the owner what to do next", async () => {
  for (const [status, nextStep] of [
    [401, /Refresh Approvals to sign in again/],
    [403, /Ask an owner of this band/],
    [503, /Refresh Approvals to check whether reply checks are available/]
  ]) {
    const requests = [];
    const render = loadComponent(requests, async () => {
      throw Object.assign(new Error("REPLY_SETTINGS_WRITE_FAILED"), { status });
    });
    button(render()).props.onClick();
    await settle();
    const alert = elements(render()).find(({ props }) => props?.role === "alert");
    const copy = text(alert);
    assert.match(copy, nextStep);
    assert.doesNotMatch(copy, /REPLY_SETTINGS_WRITE_FAILED/);
    assert.deepEqual(bookingCopyLintViolations(copy), []);
    assert.equal(requests.length, 1);
  }
});
