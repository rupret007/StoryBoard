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
