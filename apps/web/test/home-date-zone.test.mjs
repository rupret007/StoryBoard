import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// The command date only needs Intl. Keep this regression runnable in a clean
// checkout, before the shared package used by unrelated views has been built.
const hooks = registerHooks({
  resolve(name, context, nextResolve) {
    if (name !== "@storyboard/shared") return nextResolve(name, context);
    return {
      shortCircuit: true,
      url: `data:text/javascript,
        export let showDayEffectiveEndMs, describeInstantDay, describeTaskDueDate,
          sanitizeMailtoHref, sanitizeOperatorHref, sanitizeTelHref;`
    };
  }
});
const { commandDate, commandDateValue } = await import("../src/lib/band-manager-view.ts");
hooks.deregister();

for (const zone of ["UTC", "Australia/Perth"]) {
  test(`Home's command date stays on the Central day in ${zone}`, (t) => {
    const previous = process.env.TZ;
    t.after(() => {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    });
    process.env.TZ = zone;
    // At the first instant it's Sunday in Perth. At the second it's Sunday in UTC too.
    for (const iso of ["2026-12-26T22:49:00.000Z", "2026-12-27T05:00:00.000Z"]) {
      const instant = new Date(iso);
      assert.equal(commandDate(instant), "Sat, Dec 26", iso);
      assert.equal(commandDateValue(instant), "2026-12-26", iso);
    }
  });
}
