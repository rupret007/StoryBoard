import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

test("setup CSV import previews the selected band and does not apply before review", async () => {
  let mounted;
  const requests = [];
  const { SetupCsvImport } = loadWebModule("../src/app/(app)/setup/setup-csv-import.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      react: {
        useState: (value) => mounted.useState(value)
      },
      "@/lib/api": {
        scopedApiFetch: (artistId) => async (path, request) => {
          requests.push([artistId, path, JSON.parse(JSON.stringify(request.json))]);
          return { planHash: "a".repeat(64), createCount: 1, rows: [{ status: "create" }] };
        }
      }
    }
  });
  mounted = mountComponent(SetupCsvImport);
  const view = () => mounted.render({ artistId: "test-band" });
  const paste = elements(view()).find(({ type }) => type === "textarea");
  paste.props.onChange({ target: { value: "name,city\nExample Hall,Sample City\n" } });
  elements(view()).find(({ props }) => props?.children === "Preview import").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(requests, [["test-band", "/venues/import", { dryRun: true, csv: "name,city\nExample Hall,Sample City\n" }]]);
  assert.match(renderToStaticMarkup(view()), /Import 1 row/);
});
