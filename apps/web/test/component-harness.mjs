import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);

export function loadWebModule(path, { imports = {}, globals = {} } = {}) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
  });
  const exports = {};
  runInNewContext(outputText, {
    exports,
    require: (name) => imports[name] ?? require(name),
    ...globals
  }, { filename: path });
  return exports;
}

// Render the actual handlers with state per mounted component and no DOM.
export function mountComponent(Component) {
  const state = [];
  let cursor = 0;
  return {
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => { state[index] = value; }];
    },
    render(props) {
      cursor = 0;
      return Component(props);
    }
  };
}

export function elements(tree) {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...elements(tree.props?.children)];
}
