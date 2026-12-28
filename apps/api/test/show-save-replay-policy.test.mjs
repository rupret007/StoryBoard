import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

// Runs straight from source, so the replay policy is checked without a build.
const require = createRequire(import.meta.url);
const policy = require("../src/lib/aborted-serialization.ts");

const aborted = Object.assign(new Error("TransactionWriteConflict"), {
  name: "DriverAdapterError", cause: { originalCode: "40001", kind: "TransactionWriteConflict" }
});

test("a show save replays at most three attempts, and only after a proven abort", () => {
  assert.equal(policy.SHOW_SAVE_ATTEMPTS, 3);
  assert.equal(policy.isAbortedSerialization(aborted), true);
  assert.equal(policy.isAbortedSerialization({ code: "P2034" }), true);
  assert.equal(policy.isAbortedSerialization({ name: "DriverAdapterError", cause: { originalCode: "40P01", kind: "postgres" } }), true);
  for (const error of [new Error("connection closed"), { code: "P2002" }, { name: "DriverAdapterError", cause: { originalCode: "08006", kind: "TransactionWriteConflict" } }]) {
    assert.equal(policy.isAbortedSerialization(error), false);
  }
});

test("a raw query failure replays only a proven deadlock or serialization abort", () => {
  const raw = (originalCode, kind = "postgres") => ({
    code: "P2010", meta: { driverAdapterError: { name: "DriverAdapterError", cause: { kind, originalCode } } }
  });
  assert.equal(policy.isAbortedSerialization(raw("40P01")), true);
  assert.equal(policy.isAbortedSerialization(raw("40001", "TransactionWriteConflict")), true);
  assert.equal(policy.isAbortedSerialization(raw("40001", "Unknown")), false);
  assert.equal(policy.isAbortedSerialization(raw("08006", "TransactionWriteConflict")), false);
  assert.equal(policy.isAbortedSerialization(raw("08006")), false);
  assert.equal(policy.isAbortedSerialization({ code: "P2010", message: "40P01" }), false);
  assert.equal(policy.isAbortedSerialization({ ...raw("40P01"), code: "P2002" }), false);
});

test("a replay waits, and waits longer each time, so two saves stop colliding", async () => {
  assert.equal(typeof policy.replayPauseMs, "function");
  assert.equal(typeof policy.pauseBeforeReplay, "function");
  for (const attempt of [1, 2]) {
    for (let i = 0; i < 20; i++) {
      const pause = policy.replayPauseMs(attempt);
      assert.ok(pause >= 20 * attempt && pause < 20 * attempt + 30, `attempt ${attempt} pause ${pause}`);
    }
  }
  const started = Date.now();
  await policy.pauseBeforeReplay(1);
  assert.ok(Date.now() - started >= 19);
});
