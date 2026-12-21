import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const webSrc = fileURLToPath(new URL("../src/", import.meta.url));

function existingSource(base) {
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function aliasFile(name) {
  if (!name.startsWith("@/")) return null;
  return existingSource(join(webSrc, name.slice(2)));
}

function relativeSource(name, sourceUrl) {
  if (!name.startsWith(".")) return null;
  return existingSource(fileURLToPath(new URL(name, sourceUrl)));
}

const telemetryStub = {
  captureBandEvent() {
    return { sent: false, properties: {} };
  },
  bindBandEventTransport() {},
  bandTelemetryEnabled() {
    return false;
  },
  bandEventProperties() {
    return {};
  }
};

function defaultImport(name) {
  if (name === "@/lib/observability/band-events" || name === "./band-events" || name.endsWith("/observability/band-events")) {
    return telemetryStub;
  }
  return undefined;
}

export function loadWebModule(path, { imports = {}, globals = {} } = {}) {
  const sourceUrl = new URL(path, import.meta.url);
  const source = readFileSync(sourceUrl, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
  });
  const exports = {};
  runInNewContext(outputText, {
    exports,
    crypto: globalThis.crypto,
    require: (name) => {
      const provided = imports[name];
      if (provided) return provided;
      const fallback = defaultImport(name);
      if (fallback) return fallback;
      const aliased = aliasFile(name) ?? relativeSource(name, sourceUrl);
      if (aliased) return loadWebModule(aliased);
      return require(name);
    },
    ...globals
  }, { filename: path });
  return exports;
}

// Render the actual handlers with state per mounted component and no DOM.
export function mountComponent(Component) {
  const state = [];
  const refs = [];
  let cursor = 0;
  let refCursor = 0;
  let rendering = false;
  let rerender = false;
  return {
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => {
        const next = typeof value === "function" ? value(state[index]) : value;
        if (!Object.is(state[index], next)) {
          state[index] = next;
          if (rendering) rerender = true;
        }
      }];
    },
    // Refs persist across renders; dependency arrays are not tracked, so the effect body must be idempotent.
    useRef(initial) {
      const index = refCursor++;
      if (!(index in refs)) refs[index] = { current: initial };
      return refs[index];
    },
    useEffect(fn) {
      fn();
    },
    render(props) {
      rendering = true;
      try {
        for (let attempt = 0; attempt < 25; attempt++) {
          cursor = 0;
          refCursor = 0;
          rerender = false;
          const tree = Component(props);
          if (!rerender) return tree;
        }
        throw new Error("Component did not settle after render-phase state updates");
      } finally {
        rendering = false;
      }
    }
  };
}

export function elements(tree) {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...elements(tree.props?.children)];
}
