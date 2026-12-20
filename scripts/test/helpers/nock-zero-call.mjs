import assert from "node:assert/strict";
import nock from "nock";

// Nock changes process-wide HTTP hooks. Run serially in an isolated test file.
export async function assertZeroProviderCalls(action) {
  assert.deepEqual(nock.activeMocks(), [], "zero-call checks require an empty interceptor registry");
  const active = nock.isActive();
  if (!active) nock.activate();
  let attempts = 0;
  const record = () => attempts++;
  nock.emitter.on("no match", record);
  nock.disableNetConnect();
  try {
    return await action();
  } finally {
    nock.emitter.off("no match", record);
    nock.enableNetConnect();
    if (!active) nock.restore();
    assert.equal(attempts, 0, "Expected zero outbound HTTP calls");
  }
}
