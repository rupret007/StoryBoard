import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const src = (path) => readFileSync(join(dir, "..", "src", path), "utf8");

test("the weekly report draft is an approval email draft and never a send", () => {
  const digest = src("manager-today/manager-digest.service.ts");
  const controller = src("manager-today/manager-today.controller.ts");
  assert.match(digest, /actionType: "outbound_email_batch"/);
  assert.equal(digest.includes("outbound_email_send_batch"), true, "historical follow-up sends are counted, not created");
  assert.match(digest, /prepareEmailDraft/);
  assert.doesNotMatch(digest, /sendMessage\(/);
  assert.doesNotMatch(digest, /BOOKING_AGENT_REAL_SEND_ENABLED/);
  assert.match(controller, /assertOwner/);
  assert.match(controller, /digest\/email-draft/);
  assert.match(controller, /parsed\.data\.scope \?\? "band"/);
  const createBlock = digest.slice(digest.indexOf("async prepareEmailDraft"), digest.indexOf("private async combinedForOwner"));
  assert.match(createBlock, /outbound_email_batch/);
  assert.doesNotMatch(createBlock, /outbound_email_send_batch/);
  assert.doesNotMatch(createBlock, /sendMessage/);
  assert.doesNotMatch(createBlock, /draftMessage/);
});
