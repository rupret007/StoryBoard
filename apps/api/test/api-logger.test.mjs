import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("production Nest logs use plain text even when the terminal requests color", () => {
  const modulePath = fileURLToPath(new URL("../dist/config/api-logger.js", import.meta.url));
  const output = execFileSync(process.execPath, ["-e", `
    const { apiLogger } = require(process.argv[1]);
    const logger = apiLogger();
    logger.log("API is listening", "StoryBoard");
    logger.warn({ queue: "unavailable" }, "StoryBoard");
  `, modulePath], {
    encoding: "utf8",
    env: { NODE_ENV: "production", FORCE_COLOR: "1" }
  });

  assert.match(output, /LOG\s+\[StoryBoard\] API is listening/);
  assert.match(output, /WARN\s+\[StoryBoard\][\s\S]*queue: 'unavailable'/);
  assert.equal(output.includes(String.fromCharCode(27)), false);
});
