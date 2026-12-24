import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (file) => readFileSync(new URL(`../src/app/(app)/${file}`, import.meta.url), "utf8");

function assertWrappedLabels(file, fields) {
  const labels = [...source(file).matchAll(/<label\b[^>]*>([^]*?)<\/label>/g)];
  for (const [label, control] of fields) {
    assert.ok(labels.some(([, body]) => body.includes(label) && body.includes(`<${control}`)),
      `${file} should wrap the ${control} for ${label} in its label`);
  }
}

test("booking, campaign and task creation and pitch editing use programmatic labels", () => {
  assertWrappedLabels("booking/booking-client.tsx", [["Title", "input"], ["Venue", "select"], ["Target date", "input"]]);
  const prospects = "prospects/prospects-client.tsx";
  assert.match(source(prospects), /<FormInput[^>]*label="City"/);
  assertWrappedLabels(prospects, [["{label}", "input"], ["Lead type", "select"], ["Research notes", "textarea"]]);
  const campaigns = "booking-campaigns/booking-campaigns-client.tsx";
  assertWrappedLabels(campaigns, [["Campaign name", "input"], ["Start from template", "select"], ["Subject template", "input"], ["Email template", "textarea"], ["Home city", "input"], ["Genres (comma separated)", "input"], ["Venue capacity minimum", "input"], ["Venue capacity maximum", "input"], ["Short booking pitch", "textarea"]]);
  assert.match(source(campaigns), /<label[^>]*htmlFor="campaign-delivery">Delivery after approval<\/label>\s*<select id="campaign-delivery" aria-describedby="campaign-delivery-help"/);
  assert.match(source(campaigns), /<p id="campaign-delivery-help"/);
  assert.match(source(campaigns), /<textarea required aria-describedby="campaign-template-help"/);
  assertWrappedLabels("booking-campaigns/pitch-templates.tsx", [["Template name", "input"], ["Pitch subject", "input"], ["Pitch body", "textarea"]]);
  assertWrappedLabels("tasks/tasks-client.tsx", [["Title", "input"], ["Owner", "select"], ["Due date", "input"]]);
});

test("approval and settings controls have labels, including each notification channel", () => {
  const approvals = "approvals/approvals-client.tsx";
  assertWrappedLabels(approvals, [["What did you find?", "select"], ["Review note", "textarea"]]);
  assert.match(source(approvals), /<label[^>]*htmlFor=\{`provider-reference-\$\{approval\.id\}`\}>Provider reference/);
  assert.match(source(approvals), /<input\s+id=\{`provider-reference-\$\{approval\.id\}`\}\s+aria-describedby=\{`provider-reference-help-/);
  assertWrappedLabels("booking-agent/booking-agent-client.tsx", [["Autonomy", "select"], ["Time zone", "input"], ["Email or domain", "input"]]);
  const settings = source("notifications/notifications-client.tsx");
  for (const channel of ["In-app", "Email draft"]) {
    assert.ok(settings.includes(`aria-label={\`${channel} notifications for \${label}\`}`), `Name the ${channel} checkbox with its category`);
  }
});

test("task and notification tables provide captions and scoped headers", () => {
  for (const file of ["tasks/tasks-client.tsx", "notifications/notifications-client.tsx"]) {
    const table = source(file);
    assert.match(table, /<table[^>]*>\s*<caption\b/);
    assert.match(table, /<th scope="col"/);
    assert.match(table, /<th scope="row"/);
  }
});
