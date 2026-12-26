import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as bandManagerView from "../src/lib/band-manager-view.ts";

/**
 * Home must write the same day on the server and on the phone. A member whose
 * phone is outside US Central used to hydrate a different weekday than the
 * server rendered, which React reports as error 418.
 */

const web = fileURLToPath(new URL("..", import.meta.url));

// Renders the real TodayCard in a process whose device zone is `TZ` and prints
// the command date it writes, the way the server and then the phone do.
const renderInZone = (TZ) => {
  const script = `
    import * as bandManagerView from ${JSON.stringify(new URL("../src/lib/band-manager-view.ts", import.meta.url).href)};
    import { elements, loadWebModule, mountComponent } from ${JSON.stringify(new URL("./component-harness.mjs", import.meta.url).href)};
    import { loadTodayMarks, todayReact } from ${JSON.stringify(new URL("./today-marks-harness.mjs", import.meta.url).href)};
    let component;
    const doubles = {
      "@/lib/api": { scopedApiFetch: () => async () => ({ message: "ok" }) },
      "@/components/mobile/UndoToastProvider": { showUndoToast() { return null; } }
    };
    const { TodayCard } = loadWebModule("../src/app/(app)/dashboard/today-card.tsx", {
      imports: {
        "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
        "lucide-react": { ArrowRight: "svg", ListChecks: "svg" },
        "next/link": { default: "a" },
        "next/navigation": { useRouter: () => ({ refresh() {} }) },
        "@/lib/band-manager-view": bandManagerView,
        "@/components/mobile/BottomSheet": { BottomSheet: "div" },
        ...doubles,
        "./today-marks": loadTodayMarks(doubles),
        react: todayReact(() => component)
      }
    });
    component = mountComponent(TodayCard);
    const tree = component.render({ today: { artistId: "test-band", canPrepare: true, items: [], hiddenCount: 0, limit: 7, generatedAt: "2026-12-26T22:49:00.000Z" }, loadError: false });
    const time = elements(tree).find(({ props }) => typeof props?.dateTime === "string");
    process.stdout.write(JSON.stringify({ dateTime: time.props.dateTime, text: [time.props.children].flat().join("") }));
  `;
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: web, encoding: "utf8", env: { ...process.env, TZ }
  }));
};

test("Home writes the same command date on a Central server and a Perth phone", () => {
  const server = renderInZone("UTC");
  const phone = renderInZone("Australia/Perth");
  assert.equal(phone.text, server.text, `server wrote "${server.text}" and the phone wrote "${phone.text}"`);
  assert.equal(phone.dateTime, server.dateTime);
  assert.match(server.dateTime, /^\d{4}-\d{2}-\d{2}$/);
});

test("the command date is the band's Central day whatever zone the reader is in", () => {
  const instant = new Date("2026-12-26T22:49:00.000Z");
  assert.equal(bandManagerView.commandDate(instant), "Sat, Dec 26");
  assert.equal(bandManagerView.commandDateValue(instant), "2026-12-26");
  const perth = new Date("2026-12-27T05:00:00.000Z");
  assert.equal(bandManagerView.commandDate(perth), "Sat, Dec 26");
  assert.equal(bandManagerView.commandDateValue(perth), "2026-12-26");
});
