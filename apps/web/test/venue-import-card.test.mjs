import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { parseCsv } from "../src/app/(app)/venues/parse-csv.ts";

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../src/app/(app)/venues/venue-import-card.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
}).outputText;

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  return node?.props ? [node, ...elements(node.props.children)] : [];
}

function text(node) {
  if (Array.isArray(node)) return node.map(text).join("");
  if (node?.props) return text(node.props.children);
  return typeof node === "string" || typeof node === "number" ? String(node) : "";
}

test("only the preview's band can apply the reviewed rows and resolved contacts", async () => {
  const state = [];
  let cursor = 0;
  const requests = [];
  const result = {
    planHash: "0".repeat(64),
    createCount: 1,
    contactCount: 1,
    rows: [
      { status: "create", contact: { fullName: "Example Hall booking", contactKind: "venue_staff", email: "booking@example.com" } },
      { status: "skip_duplicate", reason: "Already in this band’s venues" }
    ]
  };
  const exports = {};
  const modules = {
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value) => { state[index] = value; }];
      },
      useMemo: (fn) => fn()
    },
    "next/navigation": { useRouter: () => ({ refresh() {} }) },
    "@/lib/api": { scopedApiFetch: (artistId) => async (path, { json }) => {
      requests.push({ artistId, path, json });
      return result;
    } },
    "@storyboard/ui": { SurfaceCard: "section" },
    "./parse-csv": { parseCsv }
  };
  runInNewContext(compiled, { exports, TextEncoder, require: (name) => modules[name] ?? require(name) });
  function render(artistId) {
    cursor = 0;
    return elements(exports.VenueImportCard({ artistId }));
  }
  const button = (nodes, label) => nodes.find((node) => node.type === "button" && text(node) === label);

  const csv = "name,city,bookingEmail\nExample Hall,Sample City,booking@example.com\nExample Loft,Sample City,";
  render("test-band").find((node) => node.type === "textarea").props.onChange({ target: { value: csv } });
  button(render("test-band"), "Preview import").props.onClick();
  await setImmediate();

  const reviewed = render("test-band");
  const confirmation = "Import 1 venue and 1 linked contact";
  assert.ok(button(reviewed, confirmation));
  assert.ok(reviewed.some((node) => node.type === "td" && text(node) === "Example Hall bookingVenue staffbooking@example.com"));
  assert.equal(button(render("example-band"), confirmation), undefined);
  assert.equal(requests.length, 1);

  button(render("test-band"), confirmation).props.onClick();
  await setImmediate();
  assert.equal(requests[1].artistId, "test-band");
  assert.equal(requests[1].json.dryRun, false);
  assert.equal(requests[1].json.expectedPlanHash, result.planHash);
  assert.deepEqual(requests[1].json.rows, requests[0].json.rows);
  assert.equal(requests[1].json.rows.length, 2);
});
