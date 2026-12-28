import * as bandManagerView from "../src/lib/band-manager-view.ts";
import { loadWebModule, mountComponent } from "./component-harness.mjs";

/** The Today mark store, loaded with the same API and Undo toast doubles as the card that reads it. */
export function loadTodayMarks(imports, globals = {}) {
  return loadWebModule("../src/app/(app)/dashboard/today-marks.ts", {
    imports: {
      "@/lib/api": imports["@/lib/api"],
      "@/components/mobile/UndoToastProvider": imports["@/components/mobile/UndoToastProvider"]
    },
    globals
  });
}

/**
 * React doubles for TodayCard. State lives on the mounted component, the mark
 * store is read directly, and effects wait in `effects` until a test runs them.
 */
export function todayReact(mounted, effects = []) {
  return {
    useState: (initial) => mounted().useState(initial),
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    useEffect: (effect, deps) => { effects.push({ effect, deps }); }
  };
}

/** A Map-backed stand-in for window.sessionStorage. */
export function memoryStorage(seed = {}) {
  const values = new Map(Object.entries(seed));
  return {
    values,
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: (key) => { values.delete(key); }
  };
}

export function loadTodayCard(requests, refreshes, respond = async () => ({ message: "3 follow-ups waiting in Approvals. Nothing was sent." })) {
  let component;
  const doubles = {
    "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(); } },
    "@/components/mobile/UndoToastProvider": { showUndoToast() { return null; } }
  };
  const { TodayCard } = loadWebModule("../src/app/(app)/dashboard/today-card.tsx", {
    globals: { Date },
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
      "lucide-react": { ArrowRight: "svg", ListChecks: "svg" },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      "@/lib/band-manager-view": bandManagerView,
      "@/components/mobile/BottomSheet": { BottomSheet: "div" },
      ...doubles,
      "./today-marks": loadTodayMarks(doubles),
      react: todayReact(() => component)
    }
  });
  component = mountComponent(TodayCard);
  return component;
}
