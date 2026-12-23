import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { presentApprovalResponse } = require("../dist/approvals/approval-response.js");

test("presentApprovalResponse preserves processing vs published state consistently for Facebook photo and video results", () => {
  const source = {
    id: "approval",
    actionType: "social_post_batch",
    payload: {
      executionResult: {
        at: "2026-01-01T00:00:00.000Z",
        socialMode: "real",
        results: [
          {
            platform: "facebook",
            deliveryState: "processing",
            isDraftOnly: false,
            externalPostId: "photo-only"
          },
          {
            platform: "facebook",
            deliveryState: "processing",
            isDraftOnly: false,
            externalPostId: "page-1_77"
          }
        ]
      }
    }
  };
  const projected = presentApprovalResponse(source);
  const results = projected.payload.executionResult.results;
  assert.equal(results[0].deliveryState, "processing");
  assert.equal(results[0].posted, false);
  assert.equal(results[0].isDraftOnly, false);
  assert.equal(results[1].deliveryState, "processing");
  assert.equal(results[1].posted, false);
  assert.equal(results[1].isDraftOnly, false);
});

test("presentApprovalResponse preserves externalPostUrl for a provider-confirmed public video", () => {
  const source = {
    id: "approval",
    actionType: "social_post_batch",
    payload: {
      executionResult: {
        at: "2026-01-01T00:00:00.000Z",
        socialMode: "real",
        results: [
          {
            platform: "youtube",
            deliveryState: "published",
            youtubeState: "public",
            isDraftOnly: false,
            externalPostId: "yt_vid_1",
            externalPostUrl: "https://www.youtube.com/watch?v=yt_vid_1"
          }
        ]
      }
    }
  };
  const projected = presentApprovalResponse(source);
  const row = projected.payload.executionResult.results[0];
  assert.equal(row.posted, true);
  assert.equal(row.externalPostId, "yt_vid_1");
  assert.equal(row.externalPostUrl, "https://www.youtube.com/watch?v=yt_vid_1");
});

test("neither link nor ID leaves a private, unlisted, scheduled, stale, simulated or unverified video approval", () => {
  for (const [deliveryState, youtubeState, youtubeApprovalMismatch = false, socialMode = "real"] of [
    ["private_upload", undefined], ["private_upload", "private"], ["private_upload", "unlisted"],
    ["private_upload", "scheduled"], ["processing", "processing"], ["unknown", "public"],
    ["published", undefined], ["published", "unlisted"], ["published", "public", true],
    ["published", "public", false, "mock"]
  ]) {
    const row = { platform: "youtube", deliveryState, isDraftOnly: deliveryState === "private_upload",
      ...(youtubeState ? { youtubeState } : {}), youtubeApprovalMismatch,
      externalPostId: "fixture_only", externalPostUrl: "https://www.youtube.com/watch?v=fixture_only" };
    const response = presentApprovalResponse({ id: "approval", actionType: "social_post_batch",
      payload: { executionResult: { socialMode, results: [row] } } });
    const result = response.payload.executionResult.results[0];
    assert.equal(result.posted, false);
    assert.equal("externalPostId" in result, false);
    assert.equal("externalPostUrl" in result, false);
    assert.doesNotMatch(JSON.stringify(response), /fixture_only/);
  }
});
