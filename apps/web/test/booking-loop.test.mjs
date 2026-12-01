import assert from "node:assert/strict";
import test from "node:test";
import { buildBookingLoop } from "@storyboard/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

test("the loop renders setup for a new band and highlights the first actionable step", async () => {
  const artistId = "test-band";
  let replyCount = 0;
  const { default: BookingLoopPage } = loadWebModule("../src/app/(app)/booking-loop/page.tsx", {
    imports: {
      "@storyboard/ui": { PageHeader: () => null, SurfaceCard: "section", Badge: "span" },
      "next/link": { default: "a" },
      "@/lib/api-server": {
        serverBandAccess: async () => ({ artistId, canManage: false }),
        serverApiFetch: async (path, init) => {
          assert.equal(path, "/booking-loop");
          assert.equal(init.artistId, artistId);
          return buildBookingLoop({
            artistId, replyCount, campaignFollowUpCount: 0, pipelineFollowUpCount: 0,
            targets: [], hasPitchTemplate: false, hasReadyProspect: false, pendingPitchCount: 0
          });
        }
      }
    }
  });
  const firstRun = renderToStaticMarkup(await BookingLoopPage());
  assert.match(firstRun, /href="\/setup"/);
  assert.doesNotMatch(firstRun, /aria-current="step"/);
  replyCount = 2;
  const active = renderToStaticMarkup(await BookingLoopPage());
  assert.match(active, /aria-current="step"[^]*?Replies to handle<\/h2><span[^>]*>2<\/span>/);
  assert.doesNotMatch(active, /href="\/setup"/);
});
