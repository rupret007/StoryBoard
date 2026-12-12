import { loadWebModule } from "./component-harness.mjs";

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
