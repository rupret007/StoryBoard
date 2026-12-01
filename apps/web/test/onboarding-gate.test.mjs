import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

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

function onboarding() {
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
      return require(name);
    }
  });
  return {
    requests, navigation,
    succeed: response.resolve,
    form(button) {
      index = 0;
      const forms = findElements(exports.OnboardingGate({ showDevHint: false }), "form");
      return forms.find((form) => findElements(form, "button").some(({ props }) => props.children === button));
    }
  };
}

for (const { testName, button, input, path, json, navigation } of [
  {
    testName: "creating the first workspace navigates to setup",
    button: "Create workspace", input: "  Test Band  ",
    path: "/onboarding/artist", json: { name: "Test Band" },
    navigation: ["replace", "/setup"]
  },
  {
    testName: "accepting an invite refreshes the current route",
    button: "Accept invitation", input: "https://example.com/onboarding?invite=test-invite",
    path: "/memberships/invites/accept", json: { token: "test-invite" },
    navigation: ["refresh"]
  }
]) {
  test(testName, async () => {
    const gate = onboarding();
    findElements(gate.form(button), "input")[0].props.onChange({ target: { value: input } });
    gate.form(button).props.onSubmit({ preventDefault() {} });
    assert.deepEqual(gate.requests, [{ path, method: "POST", json }]);
    assert.deepEqual(gate.navigation, []);

    gate.succeed({});
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(gate.navigation, [navigation]);
  });
}
