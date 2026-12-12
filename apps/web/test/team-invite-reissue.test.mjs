import test from "node:test";
import assert from "node:assert/strict";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const invite = {
  id: "invite-1",
  email: "player@example.test",
  role: "member",
  expiresAt: "2030-06-01T00:00:00.000Z",
  createdAt: "2030-05-01T00:00:00.000Z",
  deliveredAt: null,
  deliveryChannel: "none",
  deliveryLastError: null
};

function text(nodes) {
  return nodes.flatMap((node) => [node.props?.children].flat()).filter((child) => typeof child === "string").join(" ");
}

test("pending invites can request a new link without sending email", async () => {
  let component;
  let posted;
  const { TeamClient } = loadWebModule("../src/app/(app)/team/team-client.tsx", {
    imports: {
      react: { useState: (initial) => component.useState(initial) },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/api": {
        apiFetch: async (path, options) => {
          posted = { path, options };
          return {
            inviteId: "invite-1",
            acceptUrl: "https://web.example.test/onboarding?invite=rotated-token",
            expiresAt: "2030-07-01T00:00:00.000Z"
          };
        }
      },
      "@storyboard/ui": { EmptyState: "p" }
    }
  });
  component = mountComponent(TeamClient);
  const props = {
    artistId: "band-a",
    isOwner: true,
    initialMembers: [],
    initialInvites: [invite],
    currentOperatorId: "op-1"
  };
  const closed = elements(component.render(props));
  assert.match(text(closed), /Invite a bandmate/);
  const button = closed.find((node) => node.props?.["aria-label"] === "New invite link for player@example.test");
  assert.equal(button.props.children, "New invite link");
  assert.match(button.props.className, /min-h-11/);
  button.props.onClick();
  for (let i = 0; i < 5; i += 1) await new Promise(setImmediate);
  assert.equal(posted.path, "/memberships/invites/invite-1/reissue");
  assert.equal(posted.options.method, "POST");
  assert.equal(JSON.stringify(posted.options.json), JSON.stringify({ artistId: "band-a" }));
  const open = elements(component.render(props));
  const field = open.find((node) => node.props?.["aria-label"] === "Refreshed invitation link for player@example.test");
  assert.equal(field.props.value, "https://web.example.test/onboarding?invite=rotated-token");
  assert.match(field.props.className, /min-h-11/);
  assert.match(text(open), /No email was sent/);
  assert.match(text(open), /previous link no longer works/);
  assert.match(text(open), /Invite a bandmate/);
});

test("a non-owner does not see the new invite link action", () => {
  let component;
  const { TeamClient } = loadWebModule("../src/app/(app)/team/team-client.tsx", {
    imports: {
      react: { useState: (initial) => component.useState(initial) },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/api": { apiFetch: async () => { throw new Error("unused"); } },
      "@storyboard/ui": { EmptyState: "p" }
    }
  });
  component = mountComponent(TeamClient);
  const tree = elements(component.render({
    artistId: "band-a",
    isOwner: false,
    initialMembers: [],
    initialInvites: [invite],
    currentOperatorId: "op-1"
  }));
  assert.equal(tree.some((node) => String(node.props?.["aria-label"] ?? "").startsWith("New invite link")), false);
});
