import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function load(requests, respond) {
  let component;
  const loaded = loadWebModule("../src/app/(app)/digest/weekly-report-email.tsx", {
    imports: {
      "@storyboard/shared": { operatorActionErrorMessage: (cause, fallback) => cause?.message ?? fallback },
      "next/link": { default: "a" },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(loaded.WeeklyReportEmail);
  return { component, module: loaded };
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const flush = () => new Promise(setImmediate);

test("the owner button posts a draft-only email approval and never a send", async () => {
  const requests = [];
  const { component } = load(requests, async () => ({
    approvalId: "appr-1", created: true, href: "/approvals", actionType: "outbound_email_batch",
    message: "Prepared an email draft in Approvals. Review it there; nothing was sent."
  }));
  const tree = component.render({ artistId: "band-a" });
  assert.match(text(tree), /Email me this report \(draft\)/);
  assert.doesNotMatch(text(tree), /Email the combined report \(draft\)/);
  assert.match(text(tree), /nothing is sent/);
  const buttons = elements(tree).filter(({ type }) => type === "button");
  buttons[0].props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init?.method, init?.json]))), [
    ["band-a", "/manager/today/digest/email-draft", "POST", { scope: "band" }]
  ]);
  assert.match(text(component.render({ artistId: "band-a" })), /Open Approvals/);
});

test("a send-batch result is refused in the UI", async () => {
  const { component } = load([], async () => ({
    approvalId: "appr-1", created: true, href: "/approvals", actionType: "outbound_email_send_batch", message: "sent"
  }));
  elements(component.render({ artistId: "band-a" })).find(({ type }) => type === "button").props.onClick();
  await flush();
  assert.match(text(component.render({ artistId: "band-a" })), /was not created as an email draft/);
});

test("the digest page still only reads; the email control lives in its own file", async () => {
  const page = readFileSync(new URL("../src/app/(app)/digest/page.tsx", import.meta.url), "utf8");
  const email = readFileSync(new URL("../src/app/(app)/digest/weekly-report-email.tsx", import.meta.url), "utf8");
  assert.match(page, /WeeklyReport/);
  assert.equal(/method:|scopedApiFetch|sendMessage|mailto:/.test(page), false);
  assert.match(email, /outbound_email_batch/);
  assert.doesNotMatch(email, /sendMessage/);
  assert.doesNotMatch(email, /outbound_email_send_batch/);
});

test("the weekly show list names missing details in plain language when empty", () => {
  const { WeeklyReport } = loadWebModule("../src/app/(app)/digest/weekly-report.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "div" },
      "next/link": { default: "a" },
      "./weekly-report-email": { WeeklyReportEmail: "button" }
    }
  });
  const upcomingAdvance = [];
  const tree = WeeklyReport({ report: { counts: { replies: {} }, lists: { upcomingAdvance }, needsYou: [], stopDoing: [] } });
  const list = elements(tree).find(({ props }) => props.rows === upcomingAdvance);
  const section = list.type(list.props);
  assert.deepEqual(elements(section).filter(({ type }) => type === "h3" || type === "p").map(text), [
    "Upcoming shows with missing details",
    "No upcoming shows need more details."
  ]);
});
