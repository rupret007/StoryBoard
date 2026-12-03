import assert from "node:assert/strict";
import test from "node:test";
import { classifySendFailure, MAX_SEND_ATTEMPTS } from "../dist/index.js";

test("only definite transport or HTTP failures are safe to classify as not sent", () => {
  assert.equal(MAX_SEND_ATTEMPTS, 3);
  for (const [error, kind] of [
    [{ cause: { code: "ENOTFOUND" } }, "not_sent"],
    [{ code: "ECONNREFUSED" }, "not_sent"],
    [{ status: 503 }, "not_sent"],
    [{ response: { status: 429 } }, "not_sent"],
    [{ response: { status: 403, data: { reason: "userRateLimitExceeded" } } }, "not_sent"],
    [{ status: 401 }, "mailbox"],
    [{ response: { status: 403 } }, "mailbox"],
    [{ code: "ECONNRESET" }, "uncertain"],
    [{ cause: { code: "ETIMEDOUT" } }, "uncertain"],
    [new Error("Example failure"), "uncertain"]
  ]) assert.deepEqual(classifySendFailure(error), { kind });
});
