import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const mod = await import(pathToFileURL(join(dir, "../dist/auth/operator-oauth-state.js")).href);
const { operatorReturnPath } = mod.default ?? mod;

const WEB = "https://bandduder.com";

test("operatorReturnPath rejects double-slash open redirect", () => {
  assert.equal(operatorReturnPath("//evil.com", WEB), null);
});

test("operatorReturnPath rejects absolute URL with scheme", () => {
  assert.equal(operatorReturnPath("https://evil.com", WEB), null);
});

test("operatorReturnPath rejects backslash redirect", () => {
  assert.equal(operatorReturnPath("/\\evil", WEB), null);
});

test("operatorReturnPath rejects control characters", () => {
  assert.equal(operatorReturnPath("/foo\x00bar", WEB), null);
  assert.equal(operatorReturnPath("/foo\x0abar", WEB), null);
  assert.equal(operatorReturnPath("/foo\x7fbar", WEB), null);
});

test("operatorReturnPath rejects paths longer than 512 chars", () => {
  assert.equal(operatorReturnPath("/" + "a".repeat(512), WEB), null);
});

test("operatorReturnPath accepts valid path with query string", () => {
  assert.equal(operatorReturnPath("/booking?x=1", WEB), "/booking?x=1");
});

test("operatorReturnPath accepts /dashboard", () => {
  assert.equal(operatorReturnPath("/dashboard", WEB), "/dashboard");
});

test("operatorReturnPath accepts root /", () => {
  assert.equal(operatorReturnPath("/", WEB), "/");
});

test("operatorReturnPath rejects empty string", () => {
  assert.equal(operatorReturnPath("", WEB), null);
});

test("operatorReturnPath rejects null", () => {
  assert.equal(operatorReturnPath(null, WEB), null);
});

test("operatorReturnPath rejects undefined", () => {
  assert.equal(operatorReturnPath(undefined, WEB), null);
});

test("operatorReturnPath rejects path with colon (scheme attempt)", () => {
  assert.equal(operatorReturnPath("/foo:bar", WEB), null);
});

test("operatorReturnPath accepts path with hash", () => {
  assert.equal(operatorReturnPath("/booking#section", WEB), "/booking#section");
});

test("operatorReturnPath rejects non-string types", () => {
  assert.equal(operatorReturnPath(42, WEB), null);
  assert.equal(operatorReturnPath(true, WEB), null);
  assert.equal(operatorReturnPath({}, WEB), null);
});
