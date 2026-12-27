import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const members = [
  {
    id: "mem-owner",
    operatorId: "op-owner",
    artistId: "band-a",
    role: "owner",
    operator: { id: "op-owner", email: "owner@example.test", name: "Alex Owner" }
  },
  {
    id: "mem-manager",
    operatorId: "op-manager",
    artistId: "band-a",
    role: "member",
    operator: { id: "op-manager", email: "manager@example.test", name: "Riley Manager" }
  },
  {
    id: "mem-bandmate",
    operatorId: "op-bandmate",
    artistId: "band-a",
    role: "viewer",
    operator: { id: "op-bandmate", email: "bandmate@example.test", name: "Sam Bandmate" }
  }
];

function text(nodes) {
  return nodes.flatMap((node) => [node.props?.children].flat(8)).filter((child) => typeof child === "string" || typeof child === "number").join(" ");
}

function loadTeam(apiFetch = async () => { throw new Error("unused"); }) {
  let component;
  const { TeamClient } = loadWebModule("../src/app/(app)/team/team-client.tsx", {
    imports: {
      react: { useState: (initial) => component.useState(initial) },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/api": { apiFetch },
      "@storyboard/ui": { EmptyState: "p" }
    }
  });
  component = mountComponent(TeamClient);
  return component;
}

const ownerProps = {
  artistId: "band-a",
  selectedBandName: "Night Shift",
  isOwner: true,
  initialMembers: members,
  initialInvites: [],
  currentOperatorId: "op-owner"
};

test("tapping a member role shows who can send, approve or only view for the selected band and person", () => {
  const component = loadTeam();
  const closed = elements(component.render(ownerProps));
  const roleButton = closed.find((node) => node.props?.["aria-label"] === "Role for manager@example.test");
  assert.ok(roleButton, "each member role is a tap target");
  assert.match(roleButton.props.className, /min-h-11/);
  roleButton.props.onClick();
  const open = elements(component.render(ownerProps));
  const body = text(open);
  assert.match(body, /Night Shift/);
  assert.match(body, /manager@example.test/);
  assert.match(body, /Riley Manager/);
  assert.match(body, /Manager/);
  assert.match(body, /Can approve/);
  assert.match(body, /Can send approved email. Only an Admin can publish social posts/);
  assert.match(body, /Cannot change band settings/);
  const bandmate = open.find((node) => node.props?.["aria-label"] === "Role for bandmate@example.test");
  bandmate.props.onClick();
  const viewer = text(elements(component.render(ownerProps)));
  assert.match(viewer, /Night Shift/);
  assert.match(viewer, /bandmate@example.test/);
  assert.match(viewer, /Bandmate/);
  assert.match(viewer, /Can only view/);
  assert.match(viewer, /Cannot approve/);
  assert.match(viewer, /Cannot send/);
});

test("Admin, Manager and Bandmate map to owner, member and viewer and keep owner-only settings", () => {
  const component = loadTeam();
  const tree = elements(component.render(ownerProps));
  const body = text(tree);
  assert.match(body, /Admin/);
  assert.match(body, /Manager/);
  assert.match(body, /Bandmate/);
  const ownerRole = tree.find((node) => node.props?.["aria-label"] === "Role for owner@example.test");
  ownerRole.props.onClick();
  const ownerView = text(elements(component.render(ownerProps)));
  assert.match(ownerView, /Admin/);
  assert.match(ownerView, /Can change band settings/);
  assert.match(ownerView, /Can approve/);
});

test("a role change waits for confirmation and focuses the confirmation heading", async () => {
  let posted;
  const component = loadTeam(async (path, options) => {
    posted = { path, options };
    return { ok: true };
  });
  const closed = elements(component.render(ownerProps));
  closed.find((node) => node.props?.["aria-label"] === "Role for manager@example.test").props.onClick();
  const inspecting = elements(component.render(ownerProps));
  const choose = inspecting.find((node) => node.props?.["aria-label"] === "Change manager@example.test to Bandmate");
  assert.ok(choose);
  assert.match(choose.props.className, /min-h-11/);
  choose.props.onClick();
  const confirming = elements(component.render(ownerProps));
  const heading = confirming.find((node) => node.props?.id === "team-role-confirm-heading");
  assert.equal(heading.props.tabIndex, -1);
  assert.match(text(confirming), /Confirm role change/);
  assert.match(text(confirming), /Night Shift/);
  assert.match(text(confirming), /manager@example.test/);
  assert.equal(posted, undefined);
  confirming.find((node) => node.props?.["aria-label"] === "Cancel role change").props.onClick();
  assert.equal(posted, undefined);
  const afterCancel = elements(component.render(ownerProps));
  afterCancel.find((node) => node.props?.["aria-label"] === "Role for manager@example.test").props.onClick();
  elements(component.render(ownerProps)).find((node) => node.props?.["aria-label"] === "Change manager@example.test to Bandmate").props.onClick();
  const ready = elements(component.render(ownerProps));
  ready.find((node) => node.props?.["aria-label"] === "Confirm role change").props.onClick();
  for (let i = 0; i < 5; i += 1) await new Promise(setImmediate);
  assert.equal(posted.path, "/memberships");
  assert.equal(posted.options.method, "PATCH");
  assert.equal(JSON.stringify(posted.options.json), JSON.stringify({
    artistId: "band-a",
    operatorId: "op-manager",
    role: "viewer",
    expectedRole: "member"
  }));
});

test("a long member list paginates without widening the phone layout", () => {
  const longList = Array.from({ length: 9 }, (_, index) => ({
    id: `mem-${index}`,
    operatorId: `op-${index}`,
    artistId: "band-a",
    role: index === 0 ? "owner" : "viewer",
    operator: { id: `op-${index}`, email: `player${index}@example.test`, name: `Player ${index}` }
  }));
  const component = loadTeam();
  const props = { ...ownerProps, initialMembers: longList, currentOperatorId: "op-0" };
  const first = text(elements(component.render(props)));
  assert.match(first, /player0@example.test/);
  assert.match(first, /player7@example.test/);
  assert.equal(first.includes("player8@example.test"), false);
  const next = elements(component.render(props)).find((node) => node.props?.["aria-label"] === "Next members");
  assert.match(next.props.className, /min-h-11/);
  next.props.onClick();
  const second = text(elements(component.render(props)));
  assert.match(second, /player8@example.test/);
  assert.equal(second.includes("player0@example.test"), false);
});

test("a non-owner still cannot open Team role controls", () => {
  const component = loadTeam();
  const tree = elements(component.render({ ...ownerProps, isOwner: false }));
  assert.equal(tree.some((node) => String(node.props?.["aria-label"] ?? "").startsWith("Role for ")), false);
});

test("Free Admin sees the reinvite route before a promotion and can still lower a role", async () => {
  const { default: TeamPage } = loadWebModule("../src/app/(app)/team/page.tsx", {
    imports: {
      "@/app/(app)/team/team-client": { TeamClient: "team" },
      "@storyboard/ui": {},
      "@/lib/api-server": {
        async serverApiFetch(path, options) {
          if (path === "/auth/me") return {
            operator: members[0].operator,
            currentArtistId: "band-a",
            memberships: [{ artistId: "band-a", artistName: "Night Shift", role: "owner" }]
          };
          assert.equal(options.artistId, "band-a");
          if (path === "/plan") return { artistId: "band-a", tier: "FREE", features: [] };
          if (path.startsWith("/memberships?")) return members;
          return [];
        }
      }
    }
  });
  const { props } = await TeamPage();
  const component = loadTeam();
  const render = () => elements(component.render(props));
  const button = (name) => render().find((node) => node.props?.["aria-label"] === name);
  button("Role for bandmate@example.test").props.onClick();
  assert.match(text(render()), /higher role requires BandDuder Pro.*On Free, remove them and invite them again with the right role/i);
  assert.equal(button("Change bandmate@example.test to Manager"), undefined);
  assert.equal(button("Change bandmate@example.test to Admin"), undefined);
  assert.equal(button("Remove bandmate@example.test").props.disabled, false);
  button("Role for manager@example.test").props.onClick();
  assert.equal(button("Change manager@example.test to Admin"), undefined);
  button("Change manager@example.test to Bandmate").props.onClick();
  assert.ok(button("Confirm role change"));
});
