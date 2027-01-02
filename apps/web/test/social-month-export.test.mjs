import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

test("a member with no connected accounts can download the selected band's approval month", () => {
  const { SocialClient } = loadWebModule("../src/app/(app)/social/social-client.tsx", {
    imports: {
      "@/lib/api": { scopedApiFetch: () => assert.fail, publicApiBaseUrl: () => "https://api.example.test" },
      "@storyboard/ui": { EmptyState: () => null, SurfaceCard: "section" }
    }
  });
  const page = renderToStaticMarkup(createElement(SocialClient, {
    artistId: "band-a", canManage: true, isOwner: false, showAccounts: false,
    initial: {
      artist: { id: "band-a", name: "North Wind" }, adapterMode: "mock",
      accounts: [], connections: [], events: [], posts: []
    }
  }));
  const form = page.match(/<form[^>]*action="https:\/\/api\.example\.test\/social\/export\.csv"[^>]*>.*?<\/form>/s)?.[0];
  assert.ok(form, "Social has a CSV download form");
  assert.match(form, /method="get"/);
  assert.match(form, /<input[^>]*name="artistId"[^>]*value="band-a"/);
  assert.match(form, /Approval month/);
  assert.match(form, /<input(?=[^>]*type="month")(?=[^>]*required)[^>]*name="month"/);
  assert.match(form, /<button[^>]*type="submit"[^>]*>Download CSV<\/button>/);
});

test("Approve for export replaces the button with the no-account receipt for that drop", async () => {
  const target = { id: "facebook", platform: "facebook", enabled: true, status: "pending",
    caption: "Doors at seven", tags: [], externalPostId: null };
  const post = { id: "drop", note: "Friday show", reviewFingerprint: "review", status: "pending_approval",
    approvalRequestId: "approval-1", approval: { status: "pending" }, targets: [target], sendLogs: [] };
  const other = { ...post, id: "other", note: "Saturday show", approvalRequestId: "approval-2" };
  const props = { artistId: "band-a", canManage: true, isOwner: true, showAccounts: false,
    initial: { artist: { id: "band-a", name: "North Wind" }, adapterMode: "mock",
      accounts: [], connections: [], events: [], posts: [post, other] } };
  let component;
  const calls = [];
  const { SocialClient } = loadWebModule("../src/app/(app)/social/social-client.tsx", {
    imports: {
      react: { useState: value => component.useState(value), useRef: value => component.useRef(value), useEffect() {} },
      "@storyboard/ui": { EmptyState: "div", SurfaceCard: "section" },
      "@/lib/api": { publicApiBaseUrl: () => "https://api.example.test", scopedApiFetch: () => async (path, init) => {
        calls.push([path, init.json.postId]);
        return { ...post, status: "approved", approval: { status: "executed" },
          targets: [{ ...target, status: "approved_no_account" }] };
      } }
    }
  });
  component = mountComponent(SocialClient);
  const render = () => elements(component.render(props));
  const select = note => render().find(node => node.type === "button" && node.props.children === note).props.onClick();
  const approve = nodes => nodes.find(node => node.props["data-testid"] === "social-approve-and-post");
  const receipt = nodes => nodes.find(node => node.props.role === "status")?.props.children;
  select(post.note);
  const copy = nodes => nodes.flatMap(node => node.props.children).filter(value => typeof value === "string").join(" ");
  const member = elements(component.render({ ...props, isOwner: false }));
  assert.equal(approve(member).props.disabled, true);
  assert.match(copy(member), /Only an owner can approve for export/);
  assert.doesNotMatch(copy(member), /approve and post/i);
  const pending = render();
  const button = approve(pending);
  assert.equal(button.props.disabled, false);
  assert.match(copy(pending), /Approve for export/);
  assert.doesNotMatch(copy(pending), /Approve & post/);
  button.props.onClick();
  await setImmediate();
  const approved = render();
  assert.deepEqual(calls, [["/social/approve-and-post", post.id]]);
  assert.match(receipt(approved), /Captions approved.*No social account is connected.*Nothing was posted.*Download CSV/);
  assert.equal(approve(approved), undefined);
  assert.ok(approved.some(node => node.type === "button" && node.props.children === "Download CSV"));
  select(other.note);
  assert.equal(receipt(render()), undefined);
  assert.equal(approve(render()).props.disabled, false);
  select(post.note);
  assert.equal(receipt(render()), receipt(approved));
  assert.doesNotMatch(copy(pending), /approval-1|pending_approval|Approving records a simulated post/);
  assert.match(copy(pending), /No social account is connected.*Download CSV/);
  const result = approved.find(node => node.type === "li" && elements(node).some(child => child.props.children === post.note));
  assert.match(copy(elements(result)), /Approved for export.*Download CSV/);
  assert.doesNotMatch(copy(elements(result)), /platform IDs/);
});
