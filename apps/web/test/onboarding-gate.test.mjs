import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { loadWebModule } from "./component-harness.mjs";

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../src/components/onboarding-gate.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
}).outputText;

function findElements(node, type) {
  if (Array.isArray(node)) return node.flatMap((child) => findElements(child, type));
  if (node?.type === type) return [node];
  return node?.props ? findElements(node.props.children, type) : [];
}

function onboarding(canCreateFirstWorkspace, requiresCohortCode = false) {
  const exports = {};
  const state = [];
  const requests = [];
  const navigation = [];
  const response = Promise.withResolvers();
  let index = 0;
  runInNewContext(compiled, {
    exports,
    window: { location: { replace: (path) => navigation.push(["replace", path]) } },
    require(name) {
      if (name === "react") return {
        useState(initial) {
          const slot = index++;
          if (!(slot in state)) state[slot] = initial;
          return [state[slot], (value) => { state[slot] = value; }];
        }
      };
      if (name === "next/navigation") return {
        useRouter: () => ({ refresh: () => navigation.push(["refresh"]) })
      };
      if (name === "@/lib/api") return {
        apiFetch(path, options) {
          requests.push({ path, ...structuredClone(options) });
          return response.promise;
        }
      };
      if (name === "@/components/brand/BandDuderLogo") return { BandDuderLogo: () => null };
      if (name === "@/components/brand/DuderAvatar") return { DuderAvatar: () => null };
      if (name === "@/components/report-problem") return { ReportProblem };
      return require(name);
    }
  });
  function render() {
    index = 0;
    return exports.OnboardingGate({ canCreateFirstWorkspace, requiresCohortCode, version: VERSION });
  }
  return {
    requests, navigation,
    succeed: response.resolve,
    render,
    form(button) {
      const forms = findElements(render(), "form");
      return forms.find((form) => findElements(form, "button").some(({ props }) => props.children === button));
    }
  };
}

const inviteOnlyNote = "BandDuder is invite-only. Ask a band owner for an invitation link, then paste it below.";

// The gate renders instead of the app shell, so it carries "Report a problem" itself.
const VERSION = "web@test-build";
function ReportProblem() {
  return null;
}

test("the gate offers Report a problem with the app version it was given", () => {
  for (const [canCreateFirstWorkspace, requiresCohortCode] of [[true, false], [false, false], [false, true]]) {
    const [control] = findElements(onboarding(canCreateFirstWorkspace, requiresCohortCode).render(), ReportProblem);
    assert.ok(control, "the gate must render Report a problem");
    assert.equal(control.props.version, VERSION);
  }
});

test("eligible operators see the new band and accept-invite forms", () => {
  const gate = onboarding(true);
  assert.ok(gate.form("Create workspace"));
  assert.ok(gate.form("Accept invitation"));
  assert.ok(!findElements(gate.render(), "p").some(({ props }) => props.children === inviteOnlyNote));
  for (const label of ["Create workspace", "Accept invitation"]) {
    assert.match(findElements(gate.form(label), "button")[0].props.className, /\bmin-h-11\b/);
  }
  for (const input of findElements(gate.render(), "input")) {
    assert.match(input.props.className, /\bmin-h-11\b/);
  }
});

test("ineligible operators see the invite-only note and can still accept an invite", () => {
  const gate = onboarding(false);
  assert.equal(gate.form("Create workspace"), undefined);
  assert.ok(gate.form("Accept invitation"));
  assert.ok(findElements(gate.render(), "p").some(({ props }) => props.children === inviteOnlyNote));
});

for (const { testName, canCreateFirstWorkspace, button, input, path, json, navigation } of [
  {
    testName: "creating the first workspace navigates to setup",
    canCreateFirstWorkspace: true,
    button: "Create workspace", input: "  Test Band  ",
    path: "/onboarding/artist", json: { name: "Test Band" },
    navigation: ["replace", "/setup"]
  },
  {
    testName: "accepting an invite refreshes the current route",
    canCreateFirstWorkspace: false,
    button: "Accept invitation", input: "https://example.com/onboarding?invite=test-invite",
    path: "/memberships/invites/accept", json: { token: "test-invite" },
    navigation: ["refresh"]
  }
]) {
  test(testName, async () => {
    const gate = onboarding(canCreateFirstWorkspace);
    findElements(gate.form(button), "input")[0].props.onChange({ target: { value: input } });
    gate.form(button).props.onSubmit({ preventDefault() {} });
    assert.deepEqual(gate.requests, [{ path, method: "POST", json }]);
    assert.deepEqual(gate.navigation, []);

    gate.succeed({});
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(gate.navigation, [navigation]);
  });
}

test("allowlist sends the required code only to new workspace creation", () => {
  const gate = onboarding(false, true);
  const [code, name] = findElements(gate.form("Create workspace"), "input");
  assert.equal(code.props.required, true);
  assert.equal(code.props.autoComplete, "off");
  code.props.onChange({ target: { value: "  code-value  " } });
  name.props.onChange({ target: { value: "Example band" } });
  gate.form("Create workspace").props.onSubmit({ preventDefault() {} });
  assert.deepEqual(gate.requests, [{
    path: "/onboarding/artist", method: "POST", json: { name: "Example band", cohortCode: "code-value" }
  }]);
  const join = onboarding(false, true);
  findElements(join.form("Accept invitation"), "input")[0].props.onChange({ target: { value: "band-token" } });
  join.form("Accept invitation").props.onSubmit({ preventDefault() {} });
  assert.deepEqual(join.requests[0].json, { token: "band-token" });
});

test("the create-band screen shows no developer seed tip, even with Dev login on", async () => {
  for (const [signupMode, canCreateFirstWorkspace] of [["open", true], ["allowlist", false], ["invite_only", false]]) {
    const { default: AppLayout } = loadWebModule("../src/app/(app)/layout.tsx", {
      imports: {
        "@/components/offline-session": { OfflineSession: () => null },
        "@/components/onboarding-gate": loadWebModule("../src/components/onboarding-gate.tsx", {
          imports: { "next/navigation": { useRouter: () => ({ refresh() {} }) } }
        }),
        "@/components/analytics-identity": {},
        "@/components/api-unreachable-card": {},
        "@/components/app-shell": {},
        "@/components/connect-gmail-banner": {},
        "@/components/google-connect-notice": {},
        "@/components/sign-in-gate": {},
        "@/lib/api-server": {
          serverSession: async () => ({ operator: { id: "new-person", email: "new@example.com" }, memberships: [], currentArtistId: null }),
          serverApiFetch: async () => ({ canCreateFirstWorkspace, signupMode })
        }
      },
      globals: { process: { env: { AUTH_DEV_BYPASS: "true" } } }
    });
    const page = renderToStaticMarkup(await AppLayout({ children: null }));
    assert.match(page, /Welcome to BandDuder/, signupMode);
    assert.match(page, /Accept invitation/, signupMode);
    assert.equal(/Create workspace/.test(page), signupMode !== "invite_only", signupMode);
    assert.doesNotMatch(page, /db:seed|pnpm|dev tip/i, signupMode);
  }
});
