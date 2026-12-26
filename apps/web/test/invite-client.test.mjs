import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const token = "test-invite-token";
const email = "bandmate@example.com";
const expiresAt = "2099-06-15T12:00:00.000Z";

function text(node) {
  if (Array.isArray(node)) return node.map(text).join("");
  if (typeof node === "string") return node;
  return node?.props ? text(node.props.children) : "";
}

function invitation(inviteToken) {
  const requests = [];
  const navigation = [];
  const preview = Promise.withResolvers();
  const searchParams = new URLSearchParams(inviteToken ? { invite: inviteToken } : {});
  let mountEffect;
  let mounted = false;
  const component = mountComponent((props) => InviteClient(props));
  const { InviteClient } = loadWebModule("../src/app/(standalone)/onboarding/invite-client.tsx", {
    globals: { URL },
    imports: {
      react: {
        useState: component.useState,
        useEffect(effect) {
          if (!mounted) mountEffect = effect;
        }
      },
      "next/navigation": {
        useRouter: () => ({
          push: (path) => navigation.push(path),
          refresh: () => navigation.push("refresh")
        }),
        useSearchParams: () => searchParams
      },
      "@/lib/api": {
        apiFetch(path, options) {
          requests.push({ path, ...structuredClone(options) });
          return path.endsWith("/preview") ? preview.promise : Promise.resolve({});
        }
      },
      "@/app/(app)/dashboard/today-marks": {
        clearStoredTodayMarks() {}
      }
    }
  });
  return {
    requests,
    navigation,
    preview,
    render() {
      const tree = component.render({ email });
      if (!mounted) {
        mounted = true;
        mountEffect();
      }
      return elements(tree);
    }
  };
}

test("a link token is previewed on mount with a POST JSON body and keeps the loading copy", () => {
  const screen = invitation(token);
  const tree = screen.render();
  assert.deepEqual(screen.requests, [{
    path: "/memberships/invites/preview",
    method: "POST",
    json: { token }
  }]);
  assert.equal(text(tree.find(({ type }) => type === "h1")), "Accept invitation");
  assert.equal(text(tree.find(({ props }) => props.type === "submit")), "Join band");
  assert.equal(tree.find(({ type }) => type === "input").props.type, "hidden");
  assert.equal(tree.find(({ type }) => type === "input").props.value, token);
});

for (const [role, label, hint] of [
  ["owner", "Admin", "Full control of this band workspace."],
  ["member", "Manager", "Changes shows, tasks, and booking records."],
  ["viewer", "Bandmate", "Sees the records; cannot change them."]
]) {
  test(`preview renders Test Band, the ${label} description and expiration`, async () => {
    const screen = invitation(token);
    screen.render();
    screen.preview.resolve({ artistName: "Test Band", role, expiresAt });
    await screen.preview.promise;
    const tree = screen.render();
    const date = new Date(expiresAt).toLocaleDateString(undefined, { dateStyle: "long" });
    assert.equal(text(tree.find(({ type }) => type === "h1")), "Join Test Band");
    assert.equal(text(tree.find(({ type }) => type === "p")),
      `Signed in as ${email}. You'll join as ${label} - ${hint} This link expires ${date}.`);
    assert.equal(text(tree.find(({ props }) => props.type === "submit")), "Join Test Band");
  });
}

test("preview failure announces a generic alert and leaves both actions available", async () => {
  const screen = invitation(token);
  screen.render();
  screen.preview.reject(new Error("Preview unavailable"));
  await screen.preview.promise.catch(() => {});
  const tree = screen.render();
  const alert = tree.find(({ props }) => props.role === "alert");
  assert.equal(alert.type, "p");
  assert.equal(text(alert), "This invitation link is not valid for this account.");
  const changeAccount = tree.find((node) => node.type === "button" && text(node) === "Use another account");
  assert.equal(changeAccount.props.disabled, false);
  const join = tree.find(({ props }) => props.type === "submit");
  assert.equal(text(join), "Join band");
  assert.equal(join.props.disabled, false);

  tree.find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  assert.deepEqual(screen.requests.at(-1), {
    path: "/memberships/invites/accept",
    method: "POST",
    json: { token }
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(screen.navigation, ["/dashboard", "refresh"]);
});

test("the manual entry screen opens without a preview request", () => {
  const screen = invitation();
  const tree = screen.render();
  assert.deepEqual(screen.requests, []);
  assert.equal(tree.find(({ type }) => type === "input").props.required, true);
});
