import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import digestModule from "../dist/manager-today/manager-digest.service.js";

const dir = dirname(fileURLToPath(import.meta.url));
const src = (path) => readFileSync(join(dir, "..", "src", path), "utf8");

test("a combined report cannot enter a single band's shared Approvals queue", async () => {
  const approvals = { create: async () => assert.fail("The shared approval must never be written") };
  const service = new digestModule.ManagerDigestService({ client: {} }, {}, approvals);
  await assert.rejects(
    service.prepareEmailDraft("example-band", { operatorId: "example-owner", email: "owner@example.test" }, "combined"),
    (error) => error.getStatus?.() === 400 && /combined report/i.test(error.message)
  );
});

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

test("the optional weekly report model receives counts without free-form band records", () => {
  const digest = src("manager-today/manager-digest.service.ts");
  const request = digest.slice(digest.indexOf("input: JSON.stringify({"), digest.indexOf("const text = response.output_text"));
  assert.match(request, /counts: report.counts/);
  assert.match(request, /needsYou: report.needsYou.length/);
  assert.doesNotMatch(request, /artistName|venueName|\.title\b/);
});
