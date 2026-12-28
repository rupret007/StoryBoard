import test from "node:test";
import { socialApprovalNotice, socialReceiptLabel } from "../../../packages/shared/src/social/receipt.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = readFileSync(join(root, "src/app/(app)/social/social-client.tsx"), "utf8");

test("Social composer starts a new drop, media first, before Connect", () => {
  assert.match(client, /defaultActiveSocialPost\(\)/);
  assert.doesNotMatch(client, /useState<SocialPost \| null>\(initial\?\.posts\[0\]/);
  const composerAt = client.indexOf('data-testid="social-composer"');
  const dropzoneAt = client.indexOf('data-testid="social-file-dropzone"');
  const noteAt = client.indexOf('placeholder="Live at Example Hall on Friday"');
  const connectAt = client.indexOf('data-testid="social-connect-accounts"');
  assert.ok(composerAt > 0 && dropzoneAt > composerAt);
  assert.ok(noteAt > dropzoneAt, "Official upload-first flows put the file ahead of the caption note");
  assert.ok(connectAt > composerAt, "Connect accounts stay below the posting composer");
});

test("Approve & post is sticky on a phone and stays off after a recorded send", () => {
  assert.match(client, /sticky bottom-3/);
  assert.match(client, /data-testid="social-already-posted"/);
  assert.match(client, /disabled=\{!approveEnabled\}/);
  assert.match(client, /data-testid="social-recorded-show"/);
});

test("post-approval TikTok inbox notice only applies to enabled draft-only targets", () => {
  assert.match(client, /setNotice\(socialApprovalNotice\(posted\.targets\)\)/);
  const draft = { platform: "tiktok", enabled: true, status: "processing", isDraftOnly: true, externalPostId: "draft-id" };
  for (const status of ["processing", "draft_only"]) {
    assert.match(socialApprovalNotice([{ ...draft, status }]), /If a draft appears in your TikTok inbox/);
  }
  for (const patch of [{ enabled: false }, { isDraftOnly: false }, { status: "failed" }, { status: "unknown" },
    { externalPostId: null }, { externalPostId: " " }, { platform: "youtube" }, { platform: "youtube", status: "private_upload" }]) {
    assert.doesNotMatch(socialApprovalNotice([{ ...draft, ...patch }]), /TikTok|published/);
  }
  const simulated = { ...draft, status: "simulated" };
  assert.equal(socialApprovalNotice([simulated, { ...draft, enabled: false }]), "Simulation only. Nothing was published.");
  assert.match(socialApprovalNotice([simulated, draft]), /Check each platform result.*TikTok/);
  assert.doesNotMatch(socialApprovalNotice([simulated, { ...draft, status: "posted", platform: "facebook" }]),
    /Simulation only|published|TikTok/);
});

test("an export-only approval explains why nothing was posted", () => {
  const approved = { enabled: true, status: "approved_no_account", platform: "facebook",
    isDraftOnly: false, externalPostId: null };
  const notice = socialApprovalNotice([approved]);
  assert.match(notice, /Captions approved.*No social account is connected for this drop.*Nothing was posted.*Download CSV/);
  assert.equal(socialReceiptLabel(approved), "Caption approved for export");
  const other = { ...approved, platform: "instagram", status: "unknown" };
  assert.equal(socialApprovalNotice([approved, { ...other, enabled: false }]), notice);
  assert.match(socialApprovalNotice([approved, other]), /Check each platform result/);
});
