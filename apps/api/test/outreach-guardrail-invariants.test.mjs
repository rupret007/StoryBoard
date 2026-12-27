import { URL } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import guardrails from "../dist/outreach-guardrails/outreach-guardrail.service.js";
import { guardrailStore } from "./guardrail-store.mjs";

test("missing writes, missing reads and failed evidence never yield a pass", async () => {
  const guard = new guardrails.OutreachGuardrailService();
  const row = { id: "a", artistId: "band", actionType: "outbound_email_batch",
    payload: { drafts: [{ message: { to: "buyer@example.test", subject: "Booking", body: "Hello" } }] } };
  const db = guardrailStore();
  const saved = await guard.evaluate(db, row);
  assert.equal(saved.verdict, "pass");
  assert.equal(await db.outreachGuardrailReport.findFirstOrThrow({ where: saved }), saved);
  db.contact.findMany = async () => { throw new Error("unavailable"); };
  assert.equal((await guard.evaluate(db, row)).verdict, "block");
  for (const method of ["createMany", "findFirstOrThrow"]) {
    const broken = guardrailStore();
    broken.outreachGuardrailReport[method] = async () => undefined;
    await assert.rejects(guard.evaluate(broken, row), e => e.getResponse().code === "guardrail_blocked");
  }
});

test("production sources cannot manufacture passing reports", () => {
  for (const root of ["../src", "../../web/src", "../../../packages/shared/src"]) {
    const dir = fileURLToPath(new URL(root, import.meta.url));
    for (const file of readdirSync(dir, { recursive: true })) {
      if (!/\.[jt]sx?$/.test(file) || file.startsWith("generated/") ||
          ["outreach-guardrails/index.ts", "outreach-guardrails/outreach-guardrail.service.ts"].includes(file)) continue;
      assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), /["']?\bverdict\b["']?\s*[:=]\s*["'`]pass["'`]/, file);
    }
  }
});

test("an old outreach approval with the placeholder recipient cannot pass review or execution", async () => {
  const guard = new guardrails.OutreachGuardrailService();
  const row = { id: "old", artistId: "band", actionType: "outbound_email_batch",
    payload: { proposedInCommand: true, drafts: ["buyer@hall.test", "booking@venue.mock"].map(to => ({
      message: { to, subject: "Show inquiry", body: "Are you booking for June?" }
    })) } };
  const db = guardrailStore();
  await assert.rejects(guard.enforce(db, row), error =>
    error.getResponse().findings.some(f => f.code === "placeholder_recipient" && f.severity === "block"));
});
