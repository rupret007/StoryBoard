import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const page = readFileSync(join(root, "src/app/(app)/duder/routines/page.tsx"), "utf8");
const previewSource = readFileSync(join(root, "src/app/(app)/duder/routines/routine-preview.tsx"), "utf8");
const duder = readFileSync(join(root, "src/app/(app)/duder/page.tsx"), "utf8");
const spec = readFileSync(join(root, "e2e/band-routines.spec.ts"), "utf8");

const hash = "ab".repeat(32);
const sentence = "Every Monday at 9 check OKC replies and draft follow-ups.";

class ApiHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function preview(overrides = {}) {
  return {
    id: "rtnpreview1",
    version: 1,
    status: "preview",
    evidenceHash: hash,
    sourceText: sentence,
    campaign: { id: "campokc01", name: "OKC spring rooms" },
    timeZone: "America/Chicago",
    nextOccurrence: "Monday, December 28, 2026 at 9:00 AM",
    nextOccurrenceAt: new Date(Date.now() + 86400000).toISOString(),
    neverSendsOnItsOwn: true,
    neverSendsLabel: "Never sends on its own",
    activationAvailable: false,
    dailyCap: 10,
    stopConditions: ["Drafts only", "Never sends on its own"],
    ...overrides
  };
}

function trial(overrides = {}) {
  return {
    qualifiedCount: 0,
    skippedCount: 1,
    scannedCount: 1,
    truncated: false,
    summary: "0 records qualified. 1 was skipped.",
    skipped: [{ reason: "The venue declined" }],
    announcement: "Trial finished. 0 records qualified. 1 was skipped.",
    activationAvailable: false,
    neverSendsOnItsOwn: true,
    ...overrides
  };
}

const sharedStub = {
  isBandRoutineEvidenceHash: (value) => /^[0-9a-f]{64}$/.test(value),
  describeRoutineTrialCoverage: (truncated, scannedCount) => truncated
    ? `Checked the first ${scannedCount} records. More records were not checked.`
    : scannedCount === 1 ? "Checked 1 record." : `Checked ${scannedCount} records.`,
  bandRoutinePreviewSchema: {
    safeParse(value) {
      if (!value || value.status !== "preview" || value.activationAvailable !== false) return { success: false };
      if (!/^[0-9a-f]{64}$/.test(value.evidenceHash ?? "")) return { success: false };
      return { success: true, data: value };
    }
  },
  bandRoutineTrialResultSchema: {
    safeParse(value) {
      if (!value || typeof value.truncated !== "boolean" || !Number.isInteger(value.scannedCount)) return { success: false };
      return { success: true, data: value };
    }
  }
};

function textOf(tree) {
  return elements(tree).flatMap((node) => [node.props?.children].flat(8))
    .filter((child) => typeof child === "string" || typeof child === "number").join(" ");
}

async function mountPreview({ artistId = "band-a", canManage = true, handler } = {}) {
  const calls = [];
  let currentArtist = artistId;
  const api = async (path, init = {}) => {
    calls.push({ artistId: currentArtist, path, method: init.method ?? "GET", json: init.json });
    return handler ? handler(path, init, calls) : [];
  };
  let mounted = false;
  const hooks = mountComponent((props) => RoutinePreview(props));
  const { RoutinePreview } = loadWebModule("../src/app/(app)/duder/routines/routine-preview.tsx", {
    imports: {
      react: {
        useState: (initial) => hooks.useState(initial),
        useRef: (initial) => hooks.useRef(initial),
        useEffect(fn) { if (!mounted) { mounted = true; fn(); } }
      },
      "@storyboard/shared": sharedStub,
      "@storyboard/ui": { EmptyState: "empty", SurfaceCard: "section" },
      "@/lib/api": {
        ApiHttpError,
        scopedApiFetch: (id) => {
          currentArtist = id;
          return api;
        }
      }
    }
  });
  const props = () => ({ artistId: currentArtist, canManage });
  const render = () => hooks.render(props());
  render();
  await new Promise((resolve) => setImmediate(resolve));
  render();
  return {
    calls,
    render,
    tree: () => elements(render()),
    text: () => textOf(render()),
    async setArtist(next) {
      currentArtist = next;
      mounted = false;
      render();
      await new Promise((resolve) => setImmediate(resolve));
      render();
    },
    button(label) {
      return this.tree().find((node) => node.type === "button" && textOf(node) === label)?.props;
    },
    textarea() {
      return this.tree().find((node) => node.type === "textarea")?.props;
    }
  };
}

test("routines page records the phone-check labels and keeps 44px controls", () => {
  assert.match(page, /Routines/);
  assert.match(previewSource, /Never sends on its own/);
  assert.match(previewSource, /Try it now/);
  assert.match(previewSource, /min-h-11/);
  assert.match(previewSource, /min-w-11/);
  assert.match(previewSource, /aria-live/);
  assert.match(previewSource, /Activation is not available/);
  assert.match(duder, /\/duder\/routines/);
  assert.doesNotMatch(previewSource, /#[0-9a-fA-F]{3,8}/);
  assert.doesNotMatch(previewSource, />Activate</);
});

test("failed loads say the list is unavailable and viewers cannot compile", () => {
  assert.match(previewSource, /Could not load routines/);
  assert.match(previewSource, /read-only|Viewers can read/);
  assert.match(previewSource, /trial.announcement/);
  assert.match(previewSource, /listError/);
  assert.doesNotMatch(previewSource, /setRoutines\(\[\]\)/);
});

test("browser coverage uses a real band compile and names phone screenshots routine-*.png", () => {
  assert.match(spec, /additional-artist/);
  assert.match(spec, /BookingCampaign/);
  assert.match(spec, /expectedEvidenceHash/);
  assert.match(spec, /routine-.*\.png|routine-\$\{/);
  assert.doesNotMatch(spec, /page\.route\("\*\*\/routines"/);
  assert.doesNotMatch(spec, /band-routines-/);
});

test("compile then trial binds version and evidence hash and shows an honest zero", async () => {
  const ui = await mountPreview({
    handler: async (path, init) => {
      if (path === "/routines") return [];
      if (path === "/routines/compile") return preview();
      if (path === "/routines/rtnpreview1/trial") return trial();
      throw new Error(path);
    }
  });
  ui.textarea().onChange({ target: { value: sentence } });
  ui.render();
  await ui.tree().find((node) => node.type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  ui.render();
  assert.match(ui.text(), /OKC spring rooms/);
  assert.match(ui.text(), /America\/Chicago/);
  assert.match(ui.text(), /Never sends on its own/);
  assert.equal(ui.calls.find((call) => call.path === "/routines/compile").json.text, sentence);
  await ui.button("Try it now").onClick();
  await new Promise((resolve) => setImmediate(resolve));
  ui.render();
  const trialCall = ui.calls.find((call) => call.path.endsWith("/trial"));
  assert.deepEqual({ ...trialCall.json }, { expectedVersion: 1, expectedEvidenceHash: hash });
  assert.equal(ui.text().match(/0 (?:records )?qualified/g)?.length, 1);
  assert.match(ui.text(), /The venue declined/);
});

test("editing or a failed compile clears the previous preview and campaign choices", async () => {
  let compiles = 0;
  const ui = await mountPreview({
    handler: async (path) => {
      if (path === "/routines") return [];
      if (path === "/routines/compile") {
        compiles += 1;
        if (compiles === 1) {
          return {
            status: "needs_clarification",
            clarification: {
              kind: "campaign",
              question: "Which campaign should this routine check?",
              options: [
                { id: "campokc01", name: "OKC spring rooms" },
                { id: "campokc02", name: "Oklahoma City holds" }
              ]
            }
          };
        }
        throw new Error("unsupported");
      }
      throw new Error(path);
    }
  });
  ui.textarea().onChange({ target: { value: sentence } });
  ui.render();
  await ui.tree().find((node) => node.type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  ui.render();
  assert.match(ui.text(), /OKC spring rooms/);
  ui.textarea().onChange({ target: { value: "Every Monday at 9 check OKC replies and send follow-ups." } });
  ui.render();
  assert.doesNotMatch(ui.text(), /Which campaign should this routine check/);
  assert.equal(ui.button("Try it now"), undefined);
  await ui.tree().find((node) => node.type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  ui.render();
  assert.match(ui.text(), /Could not review that routine/);
  assert.equal(ui.button("Try it now"), undefined);
});

test("viewers can open a saved preview and cannot compile or trial", async () => {
  const ui = await mountPreview({
    canManage: false,
    handler: async (path) => {
      if (path === "/routines") return [preview()];
      throw new Error("viewer must not write " + path);
    }
  });
  assert.match(ui.text(), /Saved previews/);
  assert.match(ui.text(), /OKC spring rooms/);
  assert.equal(ui.button("Review routine"), undefined);
  await ui.button(sentence + " · OKC spring rooms").onClick();
  ui.render();
  assert.match(ui.text(), /Matched rule/);
  assert.equal(ui.button("Try it now"), undefined);
  assert.equal(ui.calls.some((call) => call.method === "POST"), false);
});

test("a failed list is not shown as an empty band", async () => {
  let calls = 0;
  const ui = await mountPreview({
    handler: async () => {
      if (++calls === 1) throw new Error("down");
      return [preview()];
    }
  });
  assert.match(ui.text(), /Could not load routines/);
  assert.doesNotMatch(ui.text(), /No routines yet/);
  ui.textarea().onChange({ target: { value: "edited" } });
  ui.textarea().onChange({ target: { value: "new edit" } });
  ui.render();
  ui.button("Retry").onClick();
  await new Promise(done => setImmediate(done));
  ui.render();
  assert.match(ui.text(), /OKC spring rooms/);
  assert.doesNotMatch(ui.text(), /Could not load routines/);
});

test("truncated and stale trial results stay visible and activation stays unavailable", async () => {
  const ui = await mountPreview({
    handler: async (path) => {
      if (path === "/routines") return [preview()];
      if (path.endsWith("/trial")) return trial({ truncated: true, scannedCount: 50, skippedCount: 50 });
      throw new Error(path);
    }
  });
  await ui.button(sentence + " · OKC spring rooms").onClick();
  ui.render();
  await ui.button("Try it now").onClick();
  await new Promise((resolve) => setImmediate(resolve));
  ui.render();
  assert.match(ui.text(), /truncated/);
  assert.match(ui.text(), /More records were not checked/);
  assert.doesNotMatch(ui.text(), /Activate/);
});

test("a stale trial conflict asks for a fresh review", async () => {
  const ui = await mountPreview({
    handler: async (path) => {
      if (path === "/routines") return [preview()];
      if (path.endsWith("/trial")) throw new ApiHttpError(409, "This routine changed.");
      throw new Error(path);
    }
  });
  await ui.button(sentence + " · OKC spring rooms").onClick();
  ui.render();
  await ui.button("Try it now").onClick();
  await new Promise((resolve) => setImmediate(resolve));
  ui.render();
  assert.match(ui.text(), /out of date/);
  assert.equal(ui.button("Try it now").disabled, true);
});

test("cancel drops campaign choices and a band switch ignores the previous list", async () => {
  let release;
  let listCalls = 0;
  const pending = new Promise((resolve) => { release = resolve; });
  const ui = await mountPreview({
    handler: async (path) => {
      if (path === "/routines") {
        listCalls += 1;
        if (listCalls === 1) {
          await pending;
          return [preview({ campaign: { id: "old", name: "Old band rooms" }, sourceText: "Old band sentence" })];
        }
        return [];
      }
      if (path === "/routines/compile") {
        return {
          status: "needs_clarification",
          clarification: {
            kind: "campaign",
            question: "Which campaign should this routine check?",
            options: [{ id: "campokc01", name: "OKC spring rooms" }, { id: "campokc02", name: "Oklahoma City holds" }]
          }
        };
      }
      throw new Error(path);
    }
  });
  ui.textarea().onChange({ target: { value: sentence } });
  ui.render();
  await ui.tree().find((node) => node.type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  ui.render();
  await ui.button("Cancel").onClick();
  ui.render();
  assert.doesNotMatch(ui.text(), /Which campaign should this routine check/);
  await ui.setArtist("band-b");
  release([]);
  await new Promise((resolve) => setImmediate(resolve));
  ui.render();
  assert.doesNotMatch(ui.text(), /Old band rooms/);
});

test("denied compile keeps the permission error and does not offer activation", async () => {
  const ui = await mountPreview({
    handler: async (path) => {
      if (path === "/routines") return [];
      if (path === "/routines/compile") throw new ApiHttpError(403, "Insufficient permissions for this artist");
      throw new Error(path);
    }
  });
  ui.textarea().onChange({ target: { value: sentence } });
  ui.render();
  await ui.tree().find((node) => node.type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  ui.render();
  assert.match(ui.text(), /permission/);
  assert.equal(ui.button("Try it now"), undefined);
});

test("late compile and trial responses cannot replace a new sentence or selected preview", async () => {
  let resolve;
  const ui = await mountPreview({
    handler: async path => path === "/routines" ? [preview(), preview({ id: "other", sourceText: "Other" })]
      : new Promise(done => { resolve = done; })
  });
  ui.textarea().onChange({ target: { value: sentence } });
  ui.render();
  const compile = ui.tree().find(node => node.type === "form").props.onSubmit({ preventDefault() {} });
  ui.render();
  ui.textarea().onChange({ target: { value: "new sentence" } });
  resolve(preview());
  await compile;
  await new Promise(done => setImmediate(done));
  ui.render();
  assert.equal(ui.button("Try it now"), undefined);
  ui.button(sentence + " \u00b7 OKC spring rooms").onClick();
  ui.render();
  const running = ui.button("Try it now").onClick();
  ui.render();
  ui.button("Other \u00b7 OKC spring rooms").onClick();
  resolve(trial());
  await running;
  await new Promise(done => setImmediate(done));
  ui.render();
  assert.doesNotMatch(ui.text(), /Trial result/);
});

test("a successful campaign choice closes its clarification", async () => {
  let step = 0;
  const ui = await mountPreview({
    handler: async path => path === "/routines" ? [] : step++ ? preview() : {
      status: "needs_clarification", clarification: {
        kind: "campaign", question: "Choose a campaign", options: [{ id: "campokc01", name: "OKC spring rooms" }]
      }
    }
  });
  ui.textarea().onChange({ target: { value: sentence } });
  ui.render();
  await ui.tree().find(node => node.type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(done => setImmediate(done));
  ui.render();
  await ui.button("OKC spring rooms").onClick();
  await new Promise(done => setImmediate(done));
  ui.render();
  assert.doesNotMatch(ui.text(), /Choose a campaign/);
  assert.ok(ui.button("Try it now"));
});

test("a failed retry hides previous trial evidence and puts the matched rule above history", async () => {
  let attempts = 0;
  const ui = await mountPreview({
    handler: async (path) => {
      if (path === "/routines") return [preview()];
      if (path.endsWith("/trial") && !attempts++) return trial();
      throw new ApiHttpError(403, "Insufficient permissions");
    }
  });
  await ui.button(sentence + " · OKC spring rooms").onClick();
  ui.render();
  for (let i = 0; i < 2; ++i) {
    await ui.button("Try it now").onClick();
    await new Promise(done => setImmediate(done));
    ui.render();
    if (i === 0) assert.match(ui.text(), /The venue declined/);
  }
  assert.match(ui.text(), /permission/);
  assert.doesNotMatch(ui.text(), /The venue declined|Trial finished/);
  assert.ok(ui.text().indexOf("Matched rule") < ui.text().indexOf("Saved previews"));
});

test("slow history retains a new preview once and a removed campaign cannot run", async () => {
  let finish;
  const ui = await mountPreview({ handler: async path => path === "/routines"
    ? new Promise(done => { finish = done; }) : preview() });
  ui.textarea().onChange({ target: { value: sentence } });
  ui.render();
  ui.tree().find(node => node.type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(done => setImmediate(done));
  finish([preview({ id: "removed", campaign: null })]);
  await new Promise(done => setImmediate(done));
  ui.render();
  const saved = ui.tree().filter(n => n.type === "button" && textOf(n).startsWith(sentence));
  assert.equal(saved.length, 2);
  assert.match(textOf(saved[0]), /OKC spring rooms/);
  saved[1].props.onClick();
  ui.render();
  assert.equal(ui.button("Try it now").disabled, true);
  assert.match(ui.text(), /campaign is no longer available/i);
});

test("history failure after successful compile retains the saved result with Retry", async () => {
  let fail;
  const ui = await mountPreview({ handler: async path => path === "/routines"
    ? new Promise((_, reject) => { fail = reject; }) : preview() });
  ui.textarea().onChange({ target: { value: sentence } });
  ui.render();
  ui.tree().find(node => node.type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(done => setImmediate(done));
  fail(new Error("unavailable"));
  await new Promise(done => setImmediate(done));
  ui.render();
  assert.ok(ui.button("Retry"));
  assert.equal(ui.tree().filter(n => n.type === "button" && textOf(n).startsWith(sentence)).length, 1);
});
