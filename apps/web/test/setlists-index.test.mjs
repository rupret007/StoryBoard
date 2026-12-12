import assert from "node:assert/strict";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

test("/setlists redirects to the music tab where setlists live", () => {
  let target = "";
  const page = loadWebModule("../src/app/(app)/setlists/page.tsx", {
    imports: {
      "next/navigation": {
        redirect(href) {
          target = href;
          throw new Error("NEXT_REDIRECT");
        }
      }
    }
  }).default;
  assert.throws(() => page(), /NEXT_REDIRECT/);
  assert.equal(target, "/operations?tab=music");
});
