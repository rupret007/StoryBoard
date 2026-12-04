import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

const { mergeEvalSnapshot } = loadWebModule("../src/app/(app)/manager/eval-snapshot.ts");
const byRec = (item) => item.recommendationId;
const plain = (value) => JSON.parse(JSON.stringify(value));

test("a refresh snapshot taken before a promote does not erase the promoted example", () => {
  // Order seen in CI: dismiss -> router.refresh() starts -> promote-eval returns and
  // the badge renders -> the older refresh payload lands with no example for it.
  const promoted = { id: "e2", recommendationId: "r2", label: "not_useful", updatedAt: "2026-12-03T23:47:30.000Z" };
  const local = [{ id: "e1", recommendationId: "r1", label: "useful", updatedAt: "2026-12-03T23:47:00.000Z" }, promoted];
  const staleSnapshot = [{ id: "e1", recommendationId: "r1", label: "useful", updatedAt: "2026-12-03T23:47:00.000Z" }];
  const merged = plain(mergeEvalSnapshot(local, staleSnapshot, byRec));
  assert.deepEqual(merged.map(byRec).sort(), ["r1", "r2"]);
  assert.deepEqual(merged.find((item) => item.recommendationId === "r2"), promoted);
});

test("a newer server row still replaces the local one, and new server rows appear", () => {
  const local = [{ id: "e1", recommendationId: "r1", label: "useful", updatedAt: "2026-12-03T10:00:00.000Z" }];
  const snapshot = [
    { id: "e1", recommendationId: "r1", label: "needs_revision", updatedAt: "2026-12-03T11:00:00.000Z" },
    { id: "e3", recommendationId: "r3", label: "useful", updatedAt: "2026-12-03T11:00:00.000Z" }
  ];
  const merged = plain(mergeEvalSnapshot(local, snapshot, byRec));
  assert.equal(merged.find((item) => item.recommendationId === "r1").label, "needs_revision");
  assert.deepEqual(merged.map(byRec).sort(), ["r1", "r3"]);
});

test("response examples keep a newer local resolution over an older snapshot", () => {
  const byMessage = (item) => item.managerMessageId;
  const local = [{ id: "x", managerMessageId: "m1", label: "useful", resolvedAt: "2026-12-03T12:00:00.000Z", updatedAt: "2026-12-03T12:00:00.000Z" }];
  const snapshot = [{ id: "x", managerMessageId: "m1", label: "useful", resolvedAt: null, updatedAt: "2026-12-03T11:00:00.000Z" }];
  assert.equal(plain(mergeEvalSnapshot(local, snapshot, byMessage))[0].resolvedAt, "2026-12-03T12:00:00.000Z");
});

test("null snapshots and null local state keep their meaning", () => {
  const row = [{ id: "e1", recommendationId: "r1", label: "useful", updatedAt: "2026-12-03T10:00:00.000Z" }];
  assert.equal(mergeEvalSnapshot(row, null, byRec), null, "a viewer's null snapshot hides eval controls");
  assert.deepEqual(plain(mergeEvalSnapshot(null, row, byRec)), plain(row));
});

test("both eval effects merge the server snapshot instead of replacing local state", () => {
  const source = readFileSync(new URL("../src/app/(app)/manager/manager-client.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /setEvalExamples\(initialEvalExamples\)/);
  assert.doesNotMatch(source, /setResponseEvalExamples\(initialResponseEvalExamples\)/);
  assert.match(source, /setEvalExamples\(\(current\) => mergeEvalSnapshot\(current, initialEvalExamples, \(item\) => item\.recommendationId\)\)/);
  assert.match(source, /setResponseEvalExamples\(\(current\) => mergeEvalSnapshot\(current, initialResponseEvalExamples, \(item\) => item\.managerMessageId\)\)/);
});
