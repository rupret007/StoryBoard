import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

const { formatOpenTasksCopyText } = loadWebModule("../src/lib/task-tools.ts");

const NOW = new Date("2026-12-12T15:00:00.000Z");

function assertPlain(text) {
  assert.equal(typeof text, "string");
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code === 0x0a) continue;
    assert.equal(code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f) || code === 0x2028 || code === 0x2029, false, `control ${code}`);
  }
  assert.equal(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(text), false);
  assert.equal(/[\u200B-\u200D\uFEFF\u2060]/.test(text), false);
  assert.equal(text.includes("mailto:"), false);
  assert.equal(text.includes("sms:"), false);
}

test("open task copy text strips hidden characters, redacts contact details, and labels status and due", () => {
  const text = formatOpenTasksCopyText([
    {
      id: "task-secret-cuid",
      title: "Email pat\u200B@example.com\u202e about\u0000the plot",
      status: "blocked",
      dueAt: "2026-12-10T12:00:00.000Z",
      blockedReason: "Call 555\u200B-010-0199",
      email: "pat@example.test",
      phone: "555-010-0199"
    },
    {
      id: "task-today",
      title: "Print the setlist",
      status: "in_progress",
      dueAt: "2026-12-12T12:00:00.000Z"
    },
    {
      id: "task-later",
      title: "Open https://files.example/a?token=secret",
      status: "todo",
      dueAt: "2026-12-15T12:00:00.000Z",
      blockedReason: "sk-abcdefghijklmnop"
    },
    {
      id: "task-done",
      title: "Finished secret task",
      status: "done",
      dueAt: "2026-12-01T12:00:00.000Z"
    }
  ], NOW);
  assertPlain(text);
  assert.equal(text, [
    "Open tasks",
    "• blocked — Email [redacted] about the plot — overdue — Call [redacted]",
    "• in progress — Print the setlist — today",
    "• todo — Open [redacted] — Tue, Dec 15 — [redacted]"
  ].join("\n"));
  assert.equal(text.includes("pat@example.com"), false);
  assert.equal(text.includes("pat@example.test"), false);
  assert.equal(text.includes("555"), false);
  assert.equal(text.includes("sk-abcdefghijklmnop"), false);
  assert.equal(text.includes("token=secret"), false);
  assert.equal(text.includes("task-secret-cuid"), false);
  assert.equal(text.includes("Finished secret"), false);
  assert.equal(text.includes("@"), false);

  assert.equal(formatOpenTasksCopyText([], NOW), "No open tasks.");
  assert.equal(formatOpenTasksCopyText(null, NOW), "No open tasks.");
  assert.equal(formatOpenTasksCopyText([{ title: "Done", status: "done" }], NOW), "No open tasks.");
  const undated = formatOpenTasksCopyText([{ title: "Confirm doors", status: "todo", dueAt: null }], NOW);
  assert.equal(undated, "Open tasks\n• todo — Confirm doors");
  assert.equal(undated.includes("overdue"), false);
  assert.equal(undated.includes("today"), false);

  const hidden = formatOpenTasksCopyText([
    { title: "Email bob@exa\u00ADmple.com about the plot", status: "todo", blockedReason: "Call 214\u00AD555\u00AD1234" },
    { title: "Email bob@exa\u202Emple.com", status: "blocked", blockedReason: "214\u00AD555\u00AD1234" }
  ], NOW);
  assertPlain(hidden);
  assert.equal(hidden.includes("bob@"), false);
  assert.equal(hidden.includes("example.com"), false);
  assert.equal(hidden.includes("214"), false);
  assert.equal(hidden.includes("@"), false);
  assert.match(hidden, /Email \[redacted\] about the plot — Call \[redacted\]/);
  assert.match(hidden, /Email \[redacted\] — \[redacted\]/);
});

function createHooks() {
  const state = [];
  const refs = [];
  const effects = [];
  let cursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
  let rendering = false;
  let rerender = false;
  return {
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
      return [state[index], (value) => {
        const next = typeof value === "function" ? value(state[index]) : value;
        if (!Object.is(state[index], next)) {
          state[index] = next;
          if (rendering) rerender = true;
        }
      }];
    },
    useRef(initial) {
      const index = refCursor++;
      if (!(index in refs)) refs[index] = { current: initial };
      return refs[index];
    },
    useEffect(fn, deps) {
      const index = effectCursor++;
      const prev = effects[index];
      const dirty = !prev || !sameDeps(prev.deps, deps);
      effects[index] = { fn, deps, cleanup: prev?.cleanup, dirty, ran: prev?.ran === true };
    },
    render(Component, props) {
      rendering = true;
      try {
        for (let attempt = 0; attempt < 25; attempt += 1) {
          cursor = 0;
          refCursor = 0;
          effectCursor = 0;
          rerender = false;
          const tree = Component(props);
          if (!rerender) return tree;
        }
        throw new Error("My tasks did not settle");
      } finally {
        rendering = false;
      }
    },
    flush() {
      for (const effect of effects) {
        if (!effect || (effect.ran && !effect.dirty)) continue;
        effect.cleanup?.();
        const cleanup = effect.fn();
        effect.cleanup = typeof cleanup === "function" ? cleanup : undefined;
        effect.dirty = false;
        effect.ran = true;
      }
    },
    dispose() {
      for (const effect of effects) effect?.cleanup?.();
    }
  };
}

function sameDeps(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
}

function FixedDate(...args) {
  if (args.length === 0) return new Date(NOW);
  return new Date(...args);
}
FixedDate.now = () => NOW.getTime();
FixedDate.parse = Date.parse;
FixedDate.UTC = Date.UTC;

const textOf = (node) => elements(node).flatMap(({ props }) => [props?.children].flat()).filter((child) => typeof child === "string").join("");

function task(patch = {}) {
  return {
    id: "task-1",
    title: "Print the setlist",
    status: "todo",
    dueAt: "2026-12-15T12:00:00.000Z",
    blockedReason: null,
    waitingOn: null,
    prerequisites: [],
    ...patch
  };
}

function mountTasks({ clipboard, pillTimers = [] }) {
  const hooks = createHooks();
  const calls = [];
  const { MyTasks } = loadWebModule("../src/app/(app)/tasks/my-tasks.tsx", {
    imports: {
      react: hooks,
      "@storyboard/ui": { Badge: "span", SurfaceCard: "section" },
      "@/lib/api": {
        apiFetch: async (path, options) => {
          calls.push({ path, artistId: options?.artistId, json: options?.json });
          return {};
        }
      }
    },
    globals: {
      Date: FixedDate,
      navigator: { clipboard },
      setTimeout(fn, ms) {
        const entry = { fn, ms, cleared: false };
        pillTimers.push(entry);
        return entry;
      },
      clearTimeout(entry) {
        if (entry) entry.cleared = true;
      }
    }
  });
  return {
    hooks,
    calls,
    pillTimers,
    render(props) {
      return elements(hooks.render(MyTasks, props));
    },
    root(props) {
      return hooks.render(MyTasks, props);
    }
  };
}

function expand(node) {
  if (Array.isArray(node)) return node.flatMap(expand);
  if (!node || typeof node !== "object") return [];
  if (typeof node.type === "function") {
    const child = createHooks();
    return expand(child.render(node.type, node.props));
  }
  return [node, ...expand(node.props?.children)];
}

function locate(node, pred, ancestors = []) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = locate(child, pred, ancestors);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== "object") return null;
  if (pred(node)) return { node, ancestors };
  const children = node.props?.children;
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    const found = locate(child, pred, [...ancestors, node]);
    if (found) return found;
  }
  return null;
}

test("My Tasks keeps 44px actions and the existing start and done gates", () => {
  const waiting = task({
    prerequisites: [{ id: "dep-1", prerequisiteTaskId: "task-0", prerequisiteTask: { id: "task-0", title: "Load the van", status: "todo" } }]
  });
  const blocked = task({ id: "task-2", title: "Fix the plot", status: "blocked", blockedReason: "Rider" });
  const ready = task({ id: "task-ready", title: "Load in", status: "todo" });
  const view = mountTasks({ clipboard: { writeText: async () => {} } });
  const tree = expand(view.root({ artistId: "band-a", tasks: [waiting, blocked, ready, task({ id: "task-3", status: "done", title: "Done already" })], canManage: true, onSaved() {} }));
  const start = tree.find((node) => node.type === "button" && textOf(node) === "Start task");
  const done = tree.filter((node) => node.type === "button" && textOf(node) === "Mark done");
  assert.equal(start.props.type, "button");
  assert.equal(start.props.disabled, true);
  assert.match(start.props.className, /min-h-11/);
  assert.equal(done.length, 3);
  for (const button of done) {
    assert.equal(button.props.type, "button");
    assert.match(button.props.className, /min-h-11/);
  }
  assert.equal(done.some((button) => button.props.disabled === true), true);
  assert.equal(done.some((button) => button.props.disabled === false), true);
  const actions = tree.find((node) => typeof node.props?.className === "string" && node.props.className.includes("flex-wrap") && node.props.className.includes("gap-2"));
  assert.match(actions.props.className, /flex-wrap/);
  assert.match(actions.props.className, /min-w-0/);
  const copy = tree.find((node) => node.props?.["data-testid"] === "copy-open-tasks");
  assert.equal(copy.props.type, "button");
  assert.match(copy.props.className, /min-h-11/);
  assert.equal(textOf(tree.filter((node) => node.type === "h2")), "Print the setlistFix the plotLoad in");
  assert.equal(textOf(tree).includes("Done already"), false);

  const viewer = mountTasks({ clipboard: { writeText: async () => {} } });
  const readOnly = viewer.render({ artistId: "band-a", tasks: [task()], canManage: false, onSaved() {} });
  assert.equal(readOnly.some((node) => textOf(node) === "Start task"), false);
  assert.equal(readOnly.some((node) => textOf(node) === "Mark done"), false);
  assert.equal(readOnly.some((node) => node.props?.["data-testid"] === "copy-open-tasks"), true);

  const empty = mountTasks({ clipboard: { writeText: async () => {} } });
  const none = empty.render({ artistId: "band-a", tasks: [], canManage: true, onSaved() {} });
  assert.equal(none.some((node) => node.props?.["data-testid"] === "copy-open-tasks"), false);
  assert.match(textOf(none), /No open tasks are assigned to you/);
});

test("copy open tasks writes the clipboard text and clears the Copied pill", async () => {
  let copied = "";
  const pillTimers = [];
  const view = mountTasks({
    clipboard: { writeText: async (value) => { copied = value; } },
    pillTimers
  });
  const props = { artistId: "band-a", tasks: [task({ title: "Print the setlist", blockedReason: "pat@example.test" })], canManage: true, onSaved() {} };
  view.render(props);
  view.hooks.flush();
  view.render(props).find((node) => node.props?.["data-testid"] === "copy-open-tasks").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  const copiedView = view.render(props);
  assert.match(copied, /Print the setlist/);
  assert.match(copied, /Tue, Dec 15/);
  assert.equal(copied.includes("pat@example.test"), false);
  assert.equal(copied.includes("task-1"), false);
  assert.equal(textOf(copiedView.find((node) => node.props?.["data-testid"] === "copy-open-tasks-status")), "Copied");
  assert.equal(copiedView.some((node) => node.props?.["data-testid"] === "copy-open-tasks-fallback"), false);
  assert.equal(pillTimers.length, 1);
  assert.equal(pillTimers[0].ms, 2500);
  assert.equal(view.calls.length, 0);

  copiedView.find((node) => node.props?.["data-testid"] === "copy-open-tasks").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pillTimers[0].cleared, true);
  pillTimers[1].fn();
  assert.equal(view.render(props).some((node) => node.props?.["data-testid"] === "copy-open-tasks-status"), false);

  view.render(props).find((node) => node.props?.["data-testid"] === "copy-open-tasks").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  const armed = pillTimers.at(-1);
  assert.equal(armed.cleared, false);
  view.hooks.dispose();
  assert.equal(armed.cleared, true);
});

test("a rejected clipboard shows a dismissible task textarea and a band switch clears it", async () => {
  const view = mountTasks({ clipboard: { writeText: async () => { throw new Error("clipboard unavailable"); } } });
  const props = { artistId: "band-a", tasks: [task()], canManage: true, onSaved() {} };
  view.render(props);
  view.hooks.flush();
  view.render(props).find((node) => node.props?.["data-testid"] === "copy-open-tasks").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  const tree = view.root(props);
  const box = locate(tree, (node) => node.props?.["data-testid"] === "copy-open-tasks-fallback");
  assert.equal(box.node.type, "textarea");
  assert.equal(box.node.props.readOnly, true);
  assert.match(box.node.props.className, /min-h-11/);
  assert.match(box.node.props.value, /Print the setlist/);
  assert.equal(box.node.props.value.includes("task-1"), false);
  assert.equal(box.ancestors.some((node) => node.type === "details" || node.type === "summary"), false);
  const dismiss = locate(tree, (node) => node.props?.["data-testid"] === "copy-open-tasks-dismiss");
  assert.equal(dismiss.node.type, "button");
  assert.equal(dismiss.node.props.type, "button");
  assert.equal(textOf(dismiss.node), "Dismiss");
  assert.match(dismiss.node.props.className, /min-h-11/);
  assert.equal(dismiss.ancestors.some((node) => node.type === "details" || node.type === "summary"), false);
  dismiss.node.props.onClick();
  assert.equal(locate(view.root(props), (node) => node.props?.["data-testid"] === "copy-open-tasks-fallback"), null);

  view.render(props).find((node) => node.props?.["data-testid"] === "copy-open-tasks").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(locate(view.root(props), (node) => node.props?.["data-testid"] === "copy-open-tasks-fallback"));
  view.render({ ...props, artistId: "band-b" });
  view.hooks.flush();
  assert.equal(locate(view.root({ ...props, artistId: "band-b" }), (node) => node.props?.["data-testid"] === "copy-open-tasks-fallback"), null);
});
