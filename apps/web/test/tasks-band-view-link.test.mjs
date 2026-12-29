import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const { TasksClient } = loadWebModule("../src/app/(app)/tasks/tasks-client.tsx", {
  imports: {
    "@storyboard/ui": { Badge: "span", SurfaceCard: "section", EmptyState: "div" },
    "next/navigation": { useRouter: () => ({}) },
    "@/lib/api": {},
    "./my-tasks": { MyTasks: () => "No open tasks are assigned to you." }
  }
});

const render = (props) => renderToStaticMarkup(createElement(TasksClient, {
  artistId: "band", currentOperatorId: "op", canManage: true, opportunities: [],
  members: [{ id: "a", name: "Alex", active: true, linkedOperatorId: "op" }],
  initialTasks: [{ id: "j", title: "Confirm van parking", status: "todo", dueAt: null, prerequisites: [] }],
  ...props
}));

test("the link from a show opens the whole band's tasks, where a job with no owner is listed", () => {
  const html = render({ showAll: true });
  assert.doesNotMatch(html, /No open tasks are assigned to you/);
  assert.match(html, /<div>(?:(?!<div hidden).)*<div id="band-task-list".*Confirm van parking/s);
  assert.doesNotMatch(html, /<div hidden/);
});

test("opening Tasks on its own still starts with my tasks", () => {
  const html = render({});
  assert.match(html, /No open tasks are assigned to you/);
  assert.match(html, /<div hidden/);
});

test("on a phone a task is a card with named fields, not a table wider than the screen", () => {
  const html = render({ showAll: true });
  assert.match(html, /<table class="[^"]*max-md:block md:min-w-\[1420px\]"/);
  assert.doesNotMatch(html, /class="(?:[^"]* )?min-w-(?:\[1420px\]|36|40|56|64)[ "]/, "no fixed width may apply on a phone");
  for (const label of ["Status", "Owner", "Due", "Waiting on", "Finish first"]) {
    assert.match(html, new RegExp(`<span aria-hidden="true" class="sb-label mb-1 md:hidden">${label}</span>`));
  }
});
